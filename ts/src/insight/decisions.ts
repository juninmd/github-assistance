/** Durable counters of merge decisions that skip a safety net (unreviewed or CI-less), shared by agent runs and /metrics. */
import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { getLogger } from "../utils/logger.ts";

const log = getLogger("merge-decisions");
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
  return db;
}

export class MergeDecisions {
  private db: Database | null = null;
  constructor(private path = resolveDecisionsPath()) {
    try { this.db = open(path); } catch (e) { log.warning("Merge decision counters unavailable", { error: String((e as Error)?.message ?? e) }); }
  }
  /** Records one decision and returns how many of the same kind happened in the last hour (including this one). */
  record(kind: MergeKind, now = Date.now()): number {
    if (!this.db) return 0;
    try {
      this.db.query("INSERT INTO merge_decisions (ts, kind) VALUES (?, ?)").run(now, kind);
      this.db.query("DELETE FROM merge_decisions WHERE ts < ?").run(now - 30 * 24 * HOUR_MS);
      return this.countSince(kind, now - HOUR_MS);
    } catch (e) { log.warning("Could not record merge decision", { error: String((e as Error)?.message ?? e) }); return 0; }
  }
  countSince(kind: MergeKind, since: number): number {
    const r = this.db?.query("SELECT COUNT(*) AS n FROM merge_decisions WHERE kind = ? AND ts >= ?").get(kind, since) as { n: number } | undefined;
    return r?.n ?? 0;
  }
  counts(hours: number, now = Date.now()): Record<MergeKind, number> {
    return Object.fromEntries(KINDS.map((k) => [k, this.countSince(k, now - hours * HOUR_MS)])) as Record<MergeKind, number>;
  }
  close(): void { try { this.db?.close(); } catch { /* already closed */ } }
}
