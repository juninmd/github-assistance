/** HTTP entrypoint: GitHub webhooks, admin API (/api/*), dashboard, durable queue worker. */
import { Priorities } from "../config/priorities.ts";
import { settingsFromEnv, type Settings } from "../config/settings.ts";
import { JobStore } from "../queue/store.ts";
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
import { flushTelegramDigest } from "../agents/core/reporting.ts";

const log = getLogger("webhook-server");
export const MAX_PAYLOAD_BYTES = 2 * 1024 * 1024;
export const SUPPORTED_EVENTS = new Set(["check_suite", "issue_comment", "pull_request", "pull_request_review", "workflow_run"]);


export type App = { fetch: (req: Request, ip?: string) => Promise<Response>; store: DeliveryStore; start(): void; stop(): void };

export function createApp(config: Settings): App {
  const store = new DeliveryStore(config.webhookDatabasePath);
  const priorities = new Priorities(config.prioritiesPath);
  const throttle = new AuthThrottle();
  const admin = createAdminHandler({ config, store, throttle, isWorkerAlive: () => workerAlive });
  let worker: QueueWorker | null = null;
  let workerAlive = false;
  let stopPurge: (() => void) | null = null;

  const configured = () => {
    const { githubAppId: a, githubInstallationId: i, githubAppPrivateKeyPath: k, githubWebhookSecret: s } = config;
    if (!a || !i || !k || !s) return false;
    try { new GitHubAppAuth(a, i, k).jwt(); return true; } catch { return false; }
  };

  async function webhook(req: Request): Promise<Response> {
    const delivery = req.headers.get("x-github-delivery"), event = req.headers.get("x-github-event");
    if (!delivery || !event) return err(400, "missing GitHub headers");
    const body = new Uint8Array(await req.arrayBuffer());
    if (body.length > MAX_PAYLOAD_BYTES) return err(413, "payload too large");
    if (!config.githubWebhookSecret || !validSignature(body, req.headers.get("x-hub-signature-256"), config.githubWebhookSecret)) return err(401, "invalid signature");
    let payload: any;
    try { payload = JSON.parse(new TextDecoder().decode(body)); } catch { return err(400, "invalid JSON"); }
    if (!SUPPORTED_EVENTS.has(event)) return json({ accepted: false, reason: "unsupported_event" });
    let prRefs = extractPrRefs(event, payload);
    if (event === "issue_comment" && payload.sender?.type === "Bot") prRefs = [];
    const [created] = store.recordAndEnqueue(delivery, event, payload, prRefs, {
      mode: config.automationMode, priority: Math.max(0, ...prRefs.map((r) => priorities.priorityFor(r))),
    });
    log.info("Webhook persisted", { delivery, event, duplicate: !created });
    return json({ accepted: true, duplicate: !created, mode: config.automationMode, pr_refs: prRefs });
  }

  async function handle(req: Request, ip = "unknown"): Promise<Response> {
    const url = new URL(req.url);
    const p = url.pathname;
    if (p === "/health/live") return json({ status: "ok" });
    if (p === "/health/ready") return configured() && store.ready() ? json({ status: "ready", mode: config.automationMode }) : err(503, "service not ready");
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
          leaseSeconds: config.queueLeaseSeconds, backoffSeconds: config.queueBackoffSeconds, limit: config.maxConcurrentWorkers,
        });
        workerAlive = true;
        void worker.run(config.queuePollIntervalSeconds).finally(() => { workerAlive = false; });
        log.info("Durable queue worker started", { db: config.webhookDatabasePath });
      }
      if (config.webhookPurgeEnabled) stopPurge = startRetention(config.webhookDatabasePath, config.webhookRetentionDays, config.webhookPurgeIntervalSeconds);
    },
    stop() { worker?.stop(); stopPurge?.(); void flushTelegramDigest(); },
  };
}

if (import.meta.main) {
  const config = await settingsFromEnv();
  const app = createApp(config);
  app.start();
  const server = Bun.serve({
    port: Number(process.env.PORT ?? 8080), hostname: "0.0.0.0",
    maxRequestBodySize: MAX_PAYLOAD_BYTES + 1024,
    fetch: (req, srv) => app.fetch(req, srv.requestIP(req)?.address ?? "unknown"),
  });
  log.info(`listening on :${server.port}`);
  for (const sig of ["SIGTERM", "SIGINT"] as const) process.on(sig, () => { app.stop(); server.stop(); process.exit(0); });
}
