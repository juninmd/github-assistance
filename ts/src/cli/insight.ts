#!/usr/bin/env bun
/** `pr-insight decisions|explain|history|cost|weekly` — queryable view over PR merge decisions and LLM cost, plus the Telegram balance. */
import { parseArgs } from "node:util";
import { readFileSync } from "node:fs";
import { parsePositiveInt, settingsFromEnv } from "../config/settings.ts";
import { repoHealth, type RepoHealth } from "../insight/repo-health.ts";
import { buildHealthReport, formatHealthReport, parseHealthSnapshot } from "../insight/repo-health-report.ts";
import { explainPr, jobHistory } from "../insight/explain.ts";
import { summarize, summarizeSkills } from "../insight/cost.ts";
import { KINDS, MergeDecisions, type MergeKind } from "../insight/decisions.ts";
import { DECISIONS_MAX_HOURS, DECISIONS_MAX_LIMIT, buildDecisionsReport, formatDecisionsReport } from "../insight/decisions-report.ts";
import { buildReport, markSent, recentlySent } from "../insight/weekly-report.ts";
import { TelegramNotifier } from "../notifications/telegram.ts";

const { values, positionals } = parseArgs({ allowPositionals: true, options: { pr: { type: "string" }, json: { type: "boolean" }, limit: { type: "string" }, hours: { type: "string" }, kind: { type: "string" }, send: { type: "boolean" }, input: { type: "string" }, strict: { type: "boolean" } } });
let limit = 50;
if (values.limit !== undefined) {
  try { limit = parsePositiveInt(values.limit, 50, "--limit"); }
  catch (e: any) { console.error(`Invalid --limit: ${e?.message ?? "must be a positive integer"}`); process.exit(2); }
}
const cmd = positionals[0];
const out = (o: unknown) => console.log(JSON.stringify(o, (_, v) => v, 2));
if (cmd === "cost") {
  const log = process.env.AI_USAGE_LOG ?? "", hours = values.hours === undefined ? undefined : Number(values.hours);
  if (hours !== undefined && !(Number.isFinite(hours) && hours > 0)) { console.error("--hours must be a positive number"); process.exit(2); }
  const rows = summarize(log, hours), skills = summarizeSkills(log, hours);
  if (values.json) out({ cost: rows, skills });
  else {
    for (const r of rows) console.log(`${r.agent.padEnd(28)} runs=${String(r.runs).padEnd(4)} calls=${String(r.calls).padEnd(5)} tokens~${String(r.tokens).padEnd(9)} saved~${r.tokens_saved} (cache hits ${r.cache_hits})`);
    for (const r of skills) console.log(`${r.harness.padEnd(22)} skill=${r.skill.padEnd(24)} runs=${r.runs}`);
  }
} else if (cmd === "weekly") {
  const hours = values.hours === undefined ? 168 : Number(values.hours);
  if (!(Number.isInteger(hours) && hours >= 1 && hours <= 720)) { console.error("--hours must be an integer from 1 to 720"); process.exit(2); }
  const s = await settingsFromEnv();
  const text = buildReport({ hours, queuePath: s.webhookDatabasePath, usageLog: process.env.AI_USAGE_LOG });
  if (!values.send) console.log(text);
  else if (recentlySent("weekly", hours)) console.log("Balanço já enviado nesta janela; nada a fazer.");
  else { const ok = await new TelegramNotifier(s.telegramBotToken, s.telegramChatId).sendMessage(text, "HTML", undefined, "attention"); if (ok) markSent("weekly"); console.log(ok ? "Balanço enviado." : "Telegram não configurado ou falhou."); if (!ok) process.exit(1); }
} else if (cmd === "decisions") {
  const hours = values.hours === undefined ? 168 : Number(values.hours);
  if (!(Number.isInteger(hours) && hours >= 1 && hours <= DECISIONS_MAX_HOURS)) { console.error(`--hours must be an integer from 1 to ${DECISIONS_MAX_HOURS}`); process.exit(2); }
  if (limit > DECISIONS_MAX_LIMIT) { console.error(`--limit must be at most ${DECISIONS_MAX_LIMIT}`); process.exit(2); }
  const kind = values.kind ?? null;
  if (kind !== null && !(KINDS as readonly string[]).includes(kind)) { console.error(`--kind must be one of: ${KINDS.join(", ")}`); process.exit(2); }
  const store = new MergeDecisions();
  try {
    const report = buildDecisionsReport(store, { hours, kind: kind as MergeKind | null, limit });
    if (values.json) out(report);
    else console.log(formatDecisionsReport(report));
  } finally { store.close(); }
} else if (cmd === "health") {
  let repos: RepoHealth[];
  if (values.input) {
    try { repos = parseHealthSnapshot(readFileSync(values.input, "utf8")); }
    catch (e: any) { console.error(`Invalid snapshot: ${e?.message ?? e}`); process.exit(2); }
  } else repos = await repoHealth(await settingsFromEnv());
  const report = buildHealthReport(repos);
  if (values.json) out(report); else console.log(formatHealthReport(report));
  if (values.strict && report.unhealthy > 0) process.exit(1);
} else if (cmd === "explain" || cmd === "history") {
  const s = await settingsFromEnv();
  if (cmd === "explain") {
    if (!values.pr) { console.error("--pr owner/repo#number required"); process.exit(2); }
    const r = await explainPr(s, values.pr);
    if (values.json) out(r);
    else { console.log(`PR: ${r.pr_ref}  state=${r.state} merged=${r.merged}`); console.log(`autonomy=${r.autonomy_mode} pipeline=${r.pipeline_state}`); console.log("reasons:"); for (const x of r.reasons ?? []) console.log(`  - ${x}`); }
  } else {
    const rows = jobHistory(s, values.pr, limit);
    if (values.json) out({ history: rows });
    else for (const r of rows as any[]) console.log(`${Math.round(r.created_at)} ${String(r.status).padEnd(9)} attempts=${r.attempts} decision=${r.decision || "-"} next=${r.next_action || "-"} ${r.key}`);
  }
} else { console.error("usage: pr-insight <decisions [--kind merged|waived|billing_blocked] | health [--input snapshot.json] [--strict] | explain --pr owner/repo#N | history [--pr ..] | cost [--hours N] | weekly [--hours N] [--send]> [--json]"); process.exit(2); }
