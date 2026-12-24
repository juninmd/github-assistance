#!/usr/bin/env bun
/** `queue` CLI: worker (--once/--observe), reprocess, list, stats. */
import { parseArgs } from "node:util";
import { parsePositiveInt, settingsFromEnv } from "../config/settings.ts";
import { formatTriage } from "../insight/triage-format.ts";
import { triageStore } from "../insight/triage.ts";
import { purgeJobs } from "../queue/retention.ts";
import { JobStore } from "../queue/store.ts";
import { QueueWorker, makeObserverHandler } from "../queue/worker.ts";
import { makePrHandler } from "../webhooks/dispatcher.ts";
import { runAgent } from "../run-agent.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    once: { type: "boolean" }, observe: { type: "boolean" }, pr: { type: "string" },
    status: { type: "string" }, limit: { type: "string", default: "100" }, json: { type: "boolean" },
    hours: { type: "string" },
    days: { type: "string" }, "dry-run": { type: "boolean" },
  },
});
let limit = 100;
try { limit = parsePositiveInt(values.limit, 100, "--limit"); }
catch (e: any) { console.error(`Invalid --limit: ${e?.message ?? "must be a positive integer"}`); process.exit(2); }
let hours: number | null = null;
if (values.hours !== undefined) {
  try { hours = parsePositiveInt(values.hours, 0, "--hours"); }
  catch (e: any) { console.error(`Invalid --hours: ${e?.message ?? "must be a positive integer"}`); process.exit(2); }
}
const settings = await settingsFromEnv();
const store = new JobStore(settings.webhookDatabasePath);
store.initialize();

switch (positionals[0]) {
  case "worker": {
    const worker = new QueueWorker(store, values.observe ? makeObserverHandler() : makePrHandler(settings, runAgent), {
      leaseSeconds: settings.queueLeaseSeconds, backoffSeconds: settings.queueBackoffSeconds, limit: settings.maxConcurrentWorkers,
    });
    if (values.once) { console.log(`processed=${await worker.runUntilEmpty()}`); break; }
    console.log(`worker started (poll=${settings.queuePollIntervalSeconds}s); Ctrl+C to stop`);
    process.on("SIGINT", () => { worker.stop(); console.log("\nworker stopped"); process.exit(0); });
    await worker.run(settings.queuePollIntervalSeconds);
    break;
  }
  case "reprocess": {
    if (!values.pr) { console.error("--pr owner/repo#number required"); process.exit(2); }
    console.log(`reprocess ${store.reprocess("pr", values.pr) ? "ok" : "no-op"} for ${values.pr}`);
    break;
  }
  case "list": {
    const jobs = store.list({ status: values.status, limit });
    if (values.json) { console.log(JSON.stringify({ jobs }, null, 2)); break; }
    for (const j of jobs) console.log(`${j.key.padEnd(40)} ${j.status.padEnd(9)} attempts=${j.attempts} decision=${j.decision || "-"}`);
    break;
  }
  case "stats": {
    const s = store.stats();
    if (values.json) { console.log(JSON.stringify(s, null, 2)); break; }
    for (const [k, v] of Object.entries(s).sort()) console.log(`${k.padEnd(10)} ${v}`);
    break;
  }
  case "triage": {
    const report = triageStore(settings.webhookDatabasePath, { hours });
    if (values.json) { console.log(JSON.stringify(report, null, 2)); break; }
    console.log(formatTriage(report));
    break;
  }
  case "prune": {
    let days = settings.queueRetentionDays;
    if (values.days !== undefined) {
      try { days = parsePositiveInt(values.days, settings.queueRetentionDays, "--days"); }
      catch (e: any) { console.error(`Invalid --days: ${e?.message ?? "must be a positive integer"}`); process.exit(2); }
    }
    const r = purgeJobs(settings.webhookDatabasePath, days, { dryRun: !!values["dry-run"] });
    if (values.json) { console.log(JSON.stringify(r, null, 2)); break; }
    const detail = Object.entries(r.by_status).sort().map(([k, v]) => `${k}=${v}`).join(", ") || "none";
    if (r.dry_run) console.log(`dry-run: ${r.candidates} terminal jobs older than ${days}d would be deleted (${detail})`);
    else console.log(`pruned ${r.deleted} of ${r.candidates} terminal jobs older than ${days}d (${detail})${r.vacuumed ? " [VACUUM]" : ""}; db=${r.size_bytes}B`);
    break;
  }
  default:
    console.error("usage: queue <worker|reprocess|list|stats|triage|prune>");
    process.exit(2);
}
