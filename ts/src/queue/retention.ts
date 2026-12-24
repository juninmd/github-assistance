/** Retention for terminal queue jobs: bounded batch delete, indexed cutoff, optional VACUUM. */
import { statSync } from "node:fs";
import { openConnection } from "./schema.ts";
import { getLogger } from "../utils/logger.ts";

const log = getLogger("queue-retention");
export const BATCH_ROWS = 500;
export const TERMINAL_STATUSES = ["succeeded", "blocked", "failed"] as const;
const VACUUM_MIN_FREE_RATIO = 0.25;
const STATUS_SQL = TERMINAL_STATUSES.map((s) => `'${s}'`).join(",");

export type PurgeJobsResult = {
  retention_days: number; cutoff: number; dry_run: boolean;
  candidates: number; deleted: number; by_status: Record<string, number>;
  vacuumed: boolean; size_bytes: number;
};

/** Delete terminal jobs whose last update is older than `retentionDays`. Pending/running jobs are never touched. */
export function purgeJobs(path: string, retentionDays: number, o: { now?: number; batch?: number; dryRun?: boolean } = {}): PurgeJobsResult {
  if (!Number.isInteger(retentionDays) || retentionDays < 1) throw new Error("retentionDays must be a positive integer");
  const at = o.now ?? Date.now() / 1000, batch = Math.max(1, o.batch ?? BATCH_ROWS);
  const cutoff = at - retentionDays * 86400;
  const dryRun = !!o.dryRun;
  const db = openConnection(path);
  try {
    const rows = db.query(`SELECT status, COUNT(*) AS n FROM jobs WHERE status IN (${STATUS_SQL}) AND updated_at < ? GROUP BY status`).all(cutoff) as any[];
    const by_status: Record<string, number> = {};
    let candidates = 0;
    for (const r of rows) { by_status[r.status] = r.n; candidates += r.n; }
    let deleted = 0;
    if (!dryRun) {
      for (;;) {
        const n = db.query(
          `DELETE FROM jobs WHERE id IN (SELECT id FROM jobs WHERE status IN (${STATUS_SQL}) AND updated_at < ? LIMIT ?)`,
        ).run(cutoff, batch).changes;
        deleted += n;
        if (n < batch) break;
      }
    }
    let vacuumed = false;
    if (!dryRun && deleted > 0) {
      const pages = (db.query("PRAGMA page_count").get() as any).page_count;
      const free = (db.query("PRAGMA freelist_count").get() as any).freelist_count;
      vacuumed = !!pages && free / pages >= VACUUM_MIN_FREE_RATIO;
      if (vacuumed) db.exec("VACUUM");
      db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    }
    let size_bytes = 0;
    try { size_bytes = statSync(path).size; } catch { /* in-memory database */ }
    return { retention_days: retentionDays, cutoff, dry_run: dryRun, candidates, deleted, by_status, vacuumed, size_bytes };
  } finally { db.close(); }
}

/** Purge shortly after start, then every interval. Returns a stop function. */
export function startQueueRetention(path: string, days: number, intervalSeconds: number, initialDelay = 30): () => void {
  let timer: ReturnType<typeof setTimeout>;
  let stopped = false;
  const tick = () => {
    if (stopped) return;
    try { log.info("Terminal queue jobs purged", purgeJobs(path, days)); } catch (e: any) { log.error("Queue purge failed", { error: String(e?.message ?? e) }); }
    timer = setTimeout(tick, intervalSeconds * 1000);
  };
  timer = setTimeout(tick, initialDelay * 1000);
  return () => { stopped = true; clearTimeout(timer); };
}
