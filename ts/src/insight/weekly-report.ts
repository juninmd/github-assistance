/** Periodic "what the bot did" balance for Telegram, built only from numbers the queue, merge counters and AI ledger already keep. */
import type { Database } from "bun:sqlite";
import { MergeDecisions } from "./decisions.ts";
import { summarize } from "./cost.ts";
import { queueOverview } from "../queue/overview.ts";
import { esc, SEP } from "../notifications/telegram-format.ts";
import { openSideDb, sideDbPath } from "../utils/side-db.ts";

export type ReportInput = { hours: number; queuePath: string; usageLog?: string; now?: number };
const compact = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} mi` : n >= 1e3 ? `${(n / 1e3).toFixed(1)} mil` : String(n));
const period = (hours: number) => (hours % 24 === 0 ? `${hours / 24} dia${hours === 24 ? "" : "s"}` : `${hours} h`);

export function buildReport(i: ReportInput, decisions?: MergeDecisions): string {
  const own = decisions === undefined, store = decisions ?? new MergeDecisions();
  try {
    const ov = queueOverview(i.queuePath, { hours: i.hours, now: i.now });
    const d = store.counts(i.hours, i.now ? i.now * 1000 : undefined);
    const w = ov.window, rate = w.success_rate === null ? "sem jobs concluídos" : `${Math.round(w.success_rate * 100)}% dos jobs concluídos sem bloqueio`;
    const lines = [`📊 <b>BALANÇO DOS ÚLTIMOS ${period(i.hours).toUpperCase()}</b>`, SEP,
      `✅ <b>${d.merged}</b> PRs mergeados`, `🧮 ${w.succeeded} jobs concluídos, ${w.blocked} bloqueados (${rate})`];
    if (d.waived) lines.push(`⚠️ ${d.waived} merges com revisão dispensada (modelos indisponíveis)`);
    if (d.billing_blocked) lines.push(`⚠️ ${d.billing_blocked} merges em repo com Actions bloqueado por billing`);
    if (ov.backlog.due) lines.push(`⏳ ${ov.backlog.due} jobs aguardando agora`);
    if (i.usageLog) {
      const rows = summarize(i.usageLog, i.hours), total = rows.reduce((a, r) => a + r.tokens, 0), saved = rows.reduce((a, r) => a + r.tokens_saved, 0);
      if (rows.length) lines.push(`🤖 IA: ~${compact(total)} tokens (maior: <code>${esc(rows[0].agent)}</code>)${saved ? `, ~${compact(saved)} economizados pelo cache` : ""}`);
    }
    return lines.join("\n");
  } finally { if (own) store.close(); }
}

const sentDb = () => openSideDb(sideDbPath("reports.db"), "CREATE TABLE IF NOT EXISTS report_sent (kind TEXT PRIMARY KEY, ts REAL NOT NULL)");
/** Close the connection we opened ourselves so periodic tick checks do not leak SQLite handles. */
function withSentDb<T>(db: Database | undefined, fn: (db: Database) => T): T {
  const own = db === undefined, d = db ?? sentDb();
  try { return fn(d); } finally { if (own) d.close(); }
}
/** Cron safety net: a second trigger inside the window (misfire, retry) must not send the same balance twice. */
export function recentlySent(kind: string, hours: number, now = Date.now(), db?: Database): boolean {
  return withSentDb(db, (d) => {
    const r = d.query("SELECT ts FROM report_sent WHERE kind = ?").get(kind) as { ts: number } | null;
    return !!r && now - r.ts < Math.max(hours - 1, 0) * 3_600_000;
  });
}
/** Recorded only after Telegram accepted the message, so a failed send is retried by the next trigger. */
export function markSent(kind: string, now = Date.now(), db?: Database): void {
  withSentDb(db, (d) => {
    d.query("INSERT INTO report_sent (kind, ts) VALUES (?, ?) ON CONFLICT(kind) DO UPDATE SET ts = excluded.ts").run(kind, now);
  });
}
