/** HTTP entrypoint: GitHub webhooks, admin API (/api/*), dashboard, durable queue worker. */
import { KINDS, MergeDecisions } from "../insight/decisions.ts";
import { Priorities } from "../config/priorities.ts";
import { settingsFromEnv, type Settings } from "../config/settings.ts";
import { JobStore } from "../queue/store.ts";
import { collectPauseTaps } from "../notifications/telegram-pause.ts";
import { collectCeiling } from "../notifications/telegram-ceiling.ts";
import { collectCommands } from "../notifications/telegram-commands.ts";
import { isPaused } from "../insight/pause.ts";
import { QueueWorker } from "../queue/worker.ts";
import { runAgent } from "../run-agent.ts";
import { getLogger } from "../utils/logger.ts";
import { GitHubAppAuth, validSignature } from "./auth.ts";
import { extractPrRefs, makePrHandler } from "./dispatcher.ts";
import { startRetention } from "./retention.ts";
import { DeliveryStore } from "./store.ts";
import { AuthThrottle } from "./throttle.ts";
import { createAdminHandler } from "./admin.ts";
import { err, json } from "./http.ts";
import { serveStatic } from "./static-files.ts";
import { TelegramNotifier } from "../notifications/telegram.ts";
import { queueOverview } from "../queue/overview.ts";

const log = getLogger("webhook-server");
export const MAX_PAYLOAD_BYTES = 2 * 1024 * 1024;

/**
 * Lê o corpo com teto **durante** a leitura (#181): Content-Length acima do
 * limite é rejeitado sem ler; no streaming, aborta ao passar do limite em vez
 * de bufferizar o payload inteiro antes de checar. Retorna null se exceder.
 */
export async function readBodyCapped(req: Request, max: number): Promise<Uint8Array | null> {
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) return null;
  if (req.body) {
    const reader = req.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > max) { await reader.cancel(); return null; }
      chunks.push(value);
    }
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.length; }
    return out;
  }
  const buf = new Uint8Array(await req.arrayBuffer());
  return buf.length > max ? null : buf;
}
export const SUPPORTED_EVENTS = new Set(["check_suite", "issue_comment", "pull_request", "pull_request_review", "workflow_run"]);


export type App = { fetch: (req: Request, ip?: string) => Promise<Response>; store: DeliveryStore; start(): void; stop(): void };

export function createApp(config: Settings): App {
  const store = new DeliveryStore(config.webhookDatabasePath);
  const priorities = new Priorities(config.prioritiesPath);
  const throttle = new AuthThrottle();
  const admin = createAdminHandler({ config, store, throttle, isWorkerAlive: () => workerAlive });
  let worker: QueueWorker | null = null;
  let workerAlive = false;
  let tapTimer: ReturnType<typeof setInterval> | null = null;
  let stopPurge: (() => void) | null = null;

  // Memoizado por 30s (#189): /health/ready é sondado com frequência e não
  // deve reler a chave RSA nem reassinar um JWT a cada probe.
  let configuredCache: { at: number; value: boolean } | null = null;
  let appAuth: GitHubAppAuth | null = null;
  const configured = () => {
    if (configuredCache && Date.now() - configuredCache.at < 30_000) return configuredCache.value;
    const { githubAppId: a, githubInstallationId: i, githubAppPrivateKeyPath: k, githubWebhookSecret: s } = config;
    let value = false;
    if (a && i && k && s) {
      try { (appAuth ??= new GitHubAppAuth(a, i, k)).jwt(); value = true; } catch { value = false; }
    }
    configuredCache = { at: Date.now(), value };
    return value;
  };

  async function webhook(req: Request): Promise<Response> {
    const delivery = req.headers.get("x-github-delivery"), event = req.headers.get("x-github-event");
    if (!delivery || !event) return err(400, "missing GitHub headers");
    const body = await readBodyCapped(req, MAX_PAYLOAD_BYTES);
    if (!body) return err(413, "payload too large");
    if (!config.githubWebhookSecret || !validSignature(body, req.headers.get("x-hub-signature-256"), config.githubWebhookSecret)) return err(401, "invalid signature");
    let payload: any;
    try { payload = JSON.parse(new TextDecoder().decode(body)); } catch { return err(400, "invalid JSON"); }
    if (!SUPPORTED_EVENTS.has(event)) return json({ accepted: false, reason: "unsupported_event" });
    let prRefs = extractPrRefs(event, payload);
    if (event === "issue_comment" && payload.sender?.type === "Bot") prRefs = [];
    const [created] = store.recordAndEnqueue(delivery, event, payload, prRefs, {
      mode: config.automationMode, maxAttempts: config.queueMaxAttempts, priority: Math.max(0, ...prRefs.map((r) => priorities.priorityFor(r))),
    });
    log.info("Webhook persisted", { delivery, event, duplicate: !created });
    return json({ accepted: true, duplicate: !created, mode: config.automationMode, pr_refs: prRefs });
  }

  function mergeCounts(): [string, number][] {
    const store = new MergeDecisions();
    try { const c = store.counts(24); return KINDS.map((k) => [`{kind="${k}"}`, c[k]] as [string, number]); } finally { store.close(); }
  }

  /** Prometheus text format for the cluster scraper (cluster-internal only; no ingress routes it). */
  function metrics(): Response {
    const ov = queueOverview(store.path);
    const totals = ov.totals as Record<string, number>;
    const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
    const gauge = (name: string, help: string, samples: [string, number][]) =>
      [`# HELP ${name} ${help}`, `# TYPE ${name} gauge`, ...samples.map(([labels, v]) => `${name}${labels} ${n(v)}`)].join("\n");
    const body = [
      gauge("github_assistance_jobs_total", "Jobs in the durable queue by status",
        (["pending", "running", "succeeded", "failed", "blocked"] as const).map((s) => [`{status="${s}"}`, totals[s] ?? 0] as [string, number])),
      gauge("github_assistance_worker_alive", "1 when the durable queue worker is running", [["", workerAlive ? 1 : 0]]),
      gauge("github_assistance_backlog_due", "Jobs due for execution now", [["", ov.backlog.due]]),
      gauge("github_assistance_backlog_oldest_due_age_seconds", "Age in seconds of the oldest due job (0 when none due)", [["", ov.backlog.oldest_due_age_seconds]]),
      gauge("github_assistance_merge_decisions_24h", "Merges in the last 24h by kind (waived = no model review, billing_blocked = no CI)", mergeCounts()),
      gauge("github_assistance_paused", "1 while the global pause switch is on", [["", isPaused() ? 1 : 0]]),
      gauge("github_assistance_success_rate_24h", "Succeeded / (succeeded + blocked) over the last 24h window, 0..1", [["", ov.window.success_rate ?? 1]]),
    ].join("\n") + "\n";
    return new Response(body, { headers: { "Content-Type": "text/plain; version=0.0.4; charset=utf-8", "Cache-Control": "no-store" } });
  }

  async function handle(req: Request, ip = "unknown"): Promise<Response> {
    const url = new URL(req.url);
    const p = url.pathname;
    if (p === "/health/live") return json({ status: "ok" });
    if (p === "/health/ready") return configured() && store.ready() ? json({ status: "ready", mode: config.automationMode }) : err(503, "service not ready");
    if (p === "/metrics" && req.method === "GET") return metrics();
    if (p.startsWith("/api/") && !p.includes("..")) return admin(req, url, ip);
    if (p === "/webhooks/github" && req.method === "POST") return webhook(req);
    if (config.dashboardEnabled) {
      if (p === "/") return Response.redirect(new URL("/dashboard/", url), 307);
      if (p === "/dashboard") return Response.redirect(new URL("/dashboard/", url), 307);
      if (p.startsWith("/dashboard/") && (req.method === "GET" || req.method === "HEAD")) return serveStatic(p);
    }
    return err(404, "Not Found");
  }

  return {
    fetch: handle, store,
    start() {
      store.initialize();
      if (config.workerEnabled) {
        worker = new QueueWorker(new JobStore(config.webhookDatabasePath), makePrHandler(config, runAgent), {
          leaseSeconds: config.queueLeaseSeconds, backoffSeconds: config.queueBackoffSeconds, limit: config.maxConcurrentWorkers, paused: isPaused,
        });
        workerAlive = true;
        // The worker stops claiming while paused, so the Telegram "pause/resume" taps are polled here too.
        const tapCreds = { token: config.telegramBotToken, chatId: config.telegramChatId, approverIds: (process.env.TELEGRAM_APPROVER_IDS ?? "").split(",").map((x) => x.trim()).filter(Boolean) };
        const tgLog = (m: string, l?: string) => (l === "WARNING" ? log.warning(m) : log.info(m));
        tapTimer = setInterval(() => { void collectPauseTaps(tapCreds, tgLog).then(() => collectCommands(tapCreds, { settings: config }, tgLog)).then(() => collectCeiling(tapCreds, tgLog)); }, 30_000);
        void worker.run(config.queuePollIntervalSeconds).finally(() => { workerAlive = false; });
        log.info("Durable queue worker started", { db: config.webhookDatabasePath });
      }
      if (config.webhookPurgeEnabled) stopPurge = startRetention(config.webhookDatabasePath, config.webhookRetentionDays, config.webhookPurgeIntervalSeconds);
    },
    stop() {
      worker?.stop(); stopPurge?.(); if (tapTimer) clearInterval(tapTimer);
      // Deliver digest items queued by short-lived CronJobs before exiting.
      const tg = new TelegramNotifier(config.telegramBotToken, config.telegramChatId);
      void tg.flushDigest().catch(() => undefined);
    },
  };
}

if (import.meta.main) {
  const config = await settingsFromEnv();
  const app = createApp(config);
  app.start();
  const server = Bun.serve({
    port: Number(process.env.PORT ?? 8080), hostname: process.env.HOST ?? "0.0.0.0",
    maxRequestBodySize: MAX_PAYLOAD_BYTES + 1024,
    fetch: (req, srv) => app.fetch(req, srv.requestIP(req)?.address ?? "unknown"),
  });
  log.info(`listening on :${server.port}`);
  for (const sig of ["SIGTERM", "SIGINT"] as const) process.on(sig, () => { app.stop(); server.stop(); process.exit(0); });
}
