/** Admin API (`/api/*`): bearer-token (or trusted oauth2-proxy login) gated job/overview/agents/PR-explain routes. */
import { timingSafeEqual } from "node:crypto";
import { summarize, summarizeSkills } from "../insight/cost.ts";
import { KINDS, MergeDecisions, type MergeKind } from "../insight/decisions.ts";
import { explainPr } from "../insight/explain.ts";
import { MAX_PAUSE_HOURS, pauseStore } from "../insight/pause.ts";
import { repoHealth } from "../insight/repo-health.ts";
import { MAX_BOARD_PRS, openPrBoard } from "../insight/open-prs.ts";
import { fleetStatus } from "../agents/fleet.ts";
import type { Settings } from "../config/settings.ts";
import { MAX_WINDOW_HOURS, queueOverview } from "../queue/overview.ts";
import { getLogger } from "../utils/logger.ts";
import { err, intParam, json } from "./http.ts";
import type { DeliveryStore } from "./store.ts";
import type { AuthThrottle } from "./throttle.ts";

const log = getLogger("admin-api");
const JOB_STATUSES = new Set(["pending", "running", "succeeded", "failed", "blocked"]);

export type AdminDeps = { config: Settings; store: DeliveryStore; throttle: AuthThrottle; isWorkerAlive: () => boolean };

export function createAdminHandler(deps: AdminDeps) {
  const { config, store, throttle } = deps;
async function admin(req: Request, url: URL, ip: string): Promise<Response> {  const base = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
  const fail = (s: number, d: string, h: Record<string, string> = {}) => err(s, d, { ...base, ...h });
  const token = config.adminApiToken;
  // Behind oauth2-proxy the dashboard host strips any client-supplied
  // X-Forwarded-User and injects the signed-in GitHub login.
  const proxyUser = (req.headers.get("x-forwarded-user") ?? "").trim().toLowerCase();
  const proxyOk = !!config.dashboardAuthUser && proxyUser === config.dashboardAuthUser;
  if (!token && !proxyOk) return fail(403, "admin API disabled");
  if (!proxyOk && token) {
    const wait = throttle.retryAfter(ip);
    if (wait) return fail(429, "too many failed attempts", { "Retry-After": String(wait) });
    const given = Buffer.from(req.headers.get("authorization") ?? ""), want = Buffer.from(`Bearer ${token}`);
    if (!given.length || given.length !== want.length || !timingSafeEqual(given, want)) {
      throttle.recordFailure(ip);
      log.warning("Admin auth failed", { client: ip });
      return fail(401, "invalid token", { "WWW-Authenticate": "Bearer" });
    }
    throttle.reset(ip);
  }
  const ok = (d: unknown, s = 200) => json(d, s, base);
  const path = url.pathname.replace(/^\/api/, "");
  const method = req.method;

  if (path === "/jobs" && method === "GET") {
    const status = url.searchParams.get("status") ?? undefined;
    if (status && !JOB_STATUSES.has(status)) return fail(422, "invalid status");
    const limit = intParam(url, "limit", 100, 1, 500), offset = intParam(url, "offset", 0, 0, 1e9);
    const repo = url.searchParams.get("repo") ?? undefined, q = url.searchParams.get("q") ?? undefined;
    if (limit === null || offset === null || (repo?.length ?? 0) > 200 || (q?.length ?? 0) > 200) return fail(422, "invalid query");
    const f = { status, repo, search: q };
    return ok({ jobs: store.jobs.list({ ...f, limit, offset }), total: store.jobs.count(f) });
  }
  if (path === "/jobs/reprocess-errored" && method === "POST") {
    const limit = intParam(url, "limit", 100, 1, 500);
    if (limit === null) return fail(422, "invalid limit");
    const jobs = store.jobs.list({ status: "blocked", errored: true, limit });
    const requeued = jobs.filter((j) => store.jobs.reprocess(j.kind, j.key)).length;
    log.info("Admin bulk reprocess", { found: jobs.length, requeued });
    return ok({ requeued, found: jobs.length });
  }
  const m = path.match(/^\/jobs\/([^/]+)(\/reprocess)?$/);
  if (m) {
    const job = store.jobs.get(m[1]);
    if (!job) return fail(404, "job not found");
    if (!m[2] && method === "GET") return ok(job);
    if (m[2] && method === "POST") {
      if (job.status === "running") return fail(409, "job is running");
      store.jobs.reprocess(job.kind, job.key);
      log.info("Admin reprocess", { job: job.id, kind: job.kind, key: job.key });
      return ok(store.jobs.get(job.id));
    }
  }
  if (path === "/overview" && method === "GET") {
    const hours = intParam(url, "hours", 24, 1, MAX_WINDOW_HOURS);
    if (hours === null) return fail(422, "invalid hours");
    return ok({
      ...queueOverview(store.path, { hours }), deliveries: store.eventCounts(hours),
      service: { mode: config.automationMode, simulation: config.simulationMode, worker_enabled: config.workerEnabled,
        worker_alive: deps.isWorkerAlive(), poll_interval_seconds: config.queuePollIntervalSeconds, paused_until: pauseStore().state().until },
    });
  }
  if (path === "/cost" && method === "GET") {
    const hours = intParam(url, "hours", 24, 1, MAX_WINDOW_HOURS);
    if (hours === null) return fail(422, "invalid hours");
    const log = process.env.AI_USAGE_LOG ?? "";
    return ok({ hours, enabled: !!log, agents: log ? summarize(log, hours) : [], skills: log ? summarizeSkills(log, hours) : [] });
  }
  if (path === "/pause" && method === "GET") return ok(pauseStore().state());
  if (path === "/pause" && method === "POST") {
    const hours = intParam(url, "hours", 1, 1, MAX_PAUSE_HOURS);
    if (hours === null) return fail(422, "invalid hours");
    const until = pauseStore().pause(hours);
    log.info("Admin pause", { hours, until: new Date(until).toISOString() });
    return ok({ paused: true, until });
  }
  if (path === "/pause/resume" && method === "POST") { pauseStore().resume(); log.info("Admin resume"); return ok({ paused: false, until: null }); }
  if (path === "/decisions" && method === "GET") {
    const limit = intParam(url, "limit", 50, 1, 200), hours = intParam(url, "hours", 168, 1, MAX_WINDOW_HOURS);
    const kind = url.searchParams.get("kind");
    if (limit === null || hours === null || (kind && !(KINDS as readonly string[]).includes(kind))) return fail(422, "invalid query");
    const store = new MergeDecisions();
    try { return ok({ decisions: store.recent(limit, (kind as MergeKind | null) ?? undefined, Date.now() - hours * 3_600_000) }); } finally { store.close(); }
  }
  if (path === "/agents" && method === "GET") return ok(fleetStatus(config));
  if (path === "/prs" && method === "GET") {
    const limit = intParam(url, "limit", 50, 1, MAX_BOARD_PRS);
    if (limit === null) return fail(422, "invalid limit");
    try { return ok({ prs: await openPrBoard(config, limit) }); }
    catch (e: any) { log.warning("PR board unavailable", { error: String(e?.message ?? e) }); return fail(502, "GitHub unavailable"); }
  }
  if (path === "/repos" && method === "GET") {
    try { return ok({ repos: await repoHealth(config) }); }
    catch (e: any) { log.warning("Repository health unavailable", { error: String(e?.message ?? e) }); return fail(502, "GitHub unavailable"); }
  }
  const ex = path.match(/^\/prs\/([^/]+)\/([^/]+)\/(\d+)\/explain$/);
  if (ex && method === "GET") return ok(await explainPr(config, `${ex[1]}/${ex[2]}#${ex[3]}`));
  return fail(404, "not found");
}

  return admin;
}
