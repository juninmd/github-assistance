/** Durable counters of merge decisions that skip a safety net (unreviewed or CI-less), shared by agent runs and /metrics. */
import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { getLogger } from "../utils/logger.ts";

const log = getLogger("merge-decisions");
/** Which PR a decision was about and why, so an alert can name it. */
export type DecisionContext = { prRef?: string; sha?: string; reason?: string };
export type DecisionRow = { ts: number; kind: MergeKind; pr_ref: string | null; sha: string | null; reason: string | null };
export type MergeKind = "merged" | "waived" | "billing_blocked";
export const KINDS: readonly MergeKind[] = ["merged", "waived", "billing_blocked"];
/** Waived merges per hour that trigger a Telegram alert. */
export const WAIVED_ALERT_THRESHOLD = 3;
const HOUR_MS = 3_600_000;

export function resolveDecisionsPath(): string {
  const webhookDb = process.env.WEBHOOK_DATABASE_PATH?.trim();
  return webhookDb && webhookDb !== ":memory:" ? join(dirname(webhookDb), "merge-decisions.db") : ":memory:";
}

function open(path: string): Database {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path, { create: true, strict: true });
  db.exec("PRAGMA busy_timeout=30000");
  if (path !== ":memory:") { try { db.exec("PRAGMA journal_mode=WAL"); } catch { /* memory FS */ } }
  db.exec("CREATE TABLE IF NOT EXISTS merge_decisions (ts REAL NOT NULL, kind TEXT NOT NULL); CREATE INDEX IF NOT EXISTS idx_merge_decisions ON merge_decisions(kind, ts)");
  // Additive migration: rows written before these columns existed keep NULLs.
  const have = new Set((db.query("PRAGMA table_info(merge_decisions)").all() as { name: string }[]).map((c) => c.name));
  for (const col of ["pr_ref", "sha", "reason"]) if (!have.has(col)) db.exec(`ALTER TABLE merge_decisions ADD COLUMN ${col} TEXT`);
  return db;
}

export class MergeDecisions {
  private db: Database | null = null;
  constructor(private path = resolveDecisionsPath()) {
    try { this.db = open(path); } catch (e) { log.warning("Merge decision counters unavailable", { error: String((e as Error)?.message ?? e) }); }
  }
  /** Records one decision and returns how many of the same kind happened in the last hour (including this one). */
  record(kind: MergeKind, ctx: DecisionContext = {}, now = Date.now()): number {
    if (!this.db) return 0;
    try {
      this.db.query("INSERT INTO merge_decisions (ts, kind, pr_ref, sha, reason) VALUES (?, ?, ?, ?, ?)").run(now, kind, ctx.prRef ?? null, ctx.sha ?? null, ctx.reason?.slice(0, 300) ?? null);
      this.db.query("DELETE FROM merge_decisions WHERE ts < ?").run(now - 30 * 24 * HOUR_MS);
      return this.countSince(kind, now - HOUR_MS);
    } catch (e) { log.warning("Could not record merge decision", { error: String((e as Error)?.message ?? e) }); return 0; }
  }
  countSince(kind: MergeKind, since: number): number {
    const r = this.db?.query("SELECT COUNT(*) AS n FROM merge_decisions WHERE kind = ? AND ts >= ?").get(kind, since) as { n: number } | undefined;
    return r?.n ?? 0;
  }
  /** Newest decisions first, optionally of one kind; `limit` is clamped to 1..200. */
  recent(limit = 50, kind?: MergeKind, sinceMs = 0): DecisionRow[] {
    const n = Math.min(200, Math.max(1, Math.trunc(limit) || 50));
    try {
      return (kind
        ? this.db?.query("SELECT ts, kind, pr_ref, sha, reason FROM merge_decisions WHERE kind = ? AND ts >= ? ORDER BY ts DESC LIMIT ?").all(kind, sinceMs, n)
        : this.db?.query("SELECT ts, kind, pr_ref, sha, reason FROM merge_decisions WHERE ts >= ? ORDER BY ts DESC LIMIT ?").all(sinceMs, n)) as DecisionRow[] ?? [];
    } catch (e) { log.warning("Could not read merge decisions", { error: String((e as Error)?.message ?? e) }); return []; }
  }
  counts(hours: number, now = Date.now()): Record<MergeKind, number> {
    return Object.fromEntries(KINDS.map((k) => [k, this.countSince(k, now - hours * HOUR_MS)])) as Record<MergeKind, number>;
  }
  close(): void { try { this.db?.close(); } catch { /* already closed */ } }
}
