/**
 * SQLite-backed durable job queue with leases, retries and idempotency.
 * One row per (kind, key); new events coalesce and set reprocess_pending.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { Database } from "bun:sqlite";
import { CLOCK_WAITS, completeJob, reprocessJob, type CompleteOpts } from "./outcome.ts";
import { countJobs, getJob, jobStats, listJobs, type Filters } from "./read.ts";
import { DROPPED_INDEXES, INDEXES, SCHEMA, connection, rowToJob, type Job } from "./schema.ts";

/**
 * What the event means for a job that is already scheduled for later: `restart` (new commit or a person acting) runs it now
 * with a fresh retry budget; `recheck` (CI finished) only ends a wait for checks, never the backoff of a failed run.
 */
export type Wake = "restart" | "recheck";
export type EnqueueOpts = { priority?: number; max_attempts?: number; repo?: string | null; now?: number; wake?: Wake };
/** One CI run ends in several events (check_suite, workflow_run, sibling workflows): let them settle into one run. */
export const RECHECK_SETTLE_SECONDS = 20;
const nowS = () => Date.now() / 1000;

export class JobStore {
  constructor(public path: string) {}

  initialize(): void {
    // ":memory:" has no parent directory (dirname is ".", and mkdirSync(".") throws EEXIST on some platforms).
    if (this.path !== ":memory:") mkdirSync(dirname(this.path), { recursive: true });
    const db = connection(this.path);
    db.exec("PRAGMA journal_mode=WAL");
    db.exec(SCHEMA);
    for (const n of DROPPED_INDEXES) db.exec(`DROP INDEX IF EXISTS ${n}`);
    for (const s of INDEXES) db.exec(s);
  }

  enqueue(kind: string, key: string, payload: Record<string, any> = {}, o: EnqueueOpts = {}): [string, boolean] {
    const db = connection(this.path);
    db.exec("BEGIN IMMEDIATE");
    try {
      const r = this.upsert(db, kind, key, payload, o);
      db.exec("COMMIT");
      return r;
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }

  /** Upsert inside an already-open transaction. Returns [job_id, created]. */
  upsert(db: Database, kind: string, key: string, payload: Record<string, any> | null, o: EnqueueOpts = {}): [string, boolean] {
    if (o.max_attempts != null && (!Number.isInteger(o.max_attempts) || o.max_attempts < 1)) {
      throw new Error("max_attempts must be a positive integer");
    }
    const now = o.now ?? nowS();
    const json = JSON.stringify(payload ?? {});
    const row = db.query("SELECT id, status, attempts, max_attempts, next_run_at, decision, next_action FROM jobs WHERE kind=? AND key=?").get(kind, key) as any;
    if (row) {
      if (row.status === "running") {
        db.query("UPDATE jobs SET payload=?, reprocess_pending=1, updated_at=? WHERE id=?").run(json, now, row.id);
      } else if (row.status === "pending") {
        // Not started yet: the queued run will read the fresh payload, so no extra run is needed.
        // A changed QUEUE_MAX_ATTEMPTS applies to jobs that have not started yet (#185).
        const restart = o.wake === "restart", held = CLOCK_WAITS.includes(row.decision);
        const wakes = !held && (restart || (o.wake === "recheck" && row.next_action === "wait"));
        // Only ever earlier: a stream of events can neither postpone the run nor go around a clock wait.
        const due = wakes ? Math.min(row.next_run_at, restart ? now : now + RECHECK_SETTLE_SECONDS) : row.next_run_at;
        db.query("UPDATE jobs SET payload=?, max_attempts=?, attempts=?, next_run_at=?, updated_at=? WHERE id=?")
          .run(json, o.max_attempts ?? row.max_attempts, restart ? 0 : row.attempts, due, now, row.id);
      } else {
        // Terminal job being requeued: attempts reset, so the configured ceiling applies too.
        if (o.max_attempts != null) {
          db.query(
            `UPDATE jobs SET payload=?, status='pending', attempts=0, max_attempts=?, reprocess_pending=0, last_error=NULL,
             next_run_at=?, lease_token=NULL, lease_expires_at=NULL, updated_at=? WHERE id=?`,
          ).run(json, o.max_attempts, now, now, row.id);
        } else {
          db.query(
            `UPDATE jobs SET payload=?, status='pending', attempts=0, reprocess_pending=0, last_error=NULL,
             next_run_at=?, lease_token=NULL, lease_expires_at=NULL, updated_at=? WHERE id=?`,
          ).run(json, now, now, row.id);
        }
      }
      return [row.id, false];
    }
    const id = randomUUID().replace(/-/g, "");
    db.query(
      `INSERT INTO jobs (id, kind, key, payload, priority, status, attempts, max_attempts, next_run_at, repo, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'pending', 0, ?, ?, ?, ?, ?)`,
    ).run(id, kind, key, json, o.priority ?? 0, o.max_attempts ?? 3, now, o.repo ?? null, now, now);
    return [id, true];
  }

  claim(now = nowS(), limit = 1, leaseSeconds = 300): Job[] {
    const rows = connection(this.path).query(
      `UPDATE jobs SET status='running', lease_token=?, lease_expires_at=?, updated_at=?
       WHERE id IN (SELECT id FROM jobs WHERE status='pending' AND next_run_at<=?
                    ORDER BY priority DESC, next_run_at ASC LIMIT ?) RETURNING *`,
    ).all(randomUUID().replace(/-/g, ""), now + leaseSeconds, now, now, limit) as any[];
    rows.sort((a, b) => b.priority - a.priority || a.next_run_at - b.next_run_at);
    return rows.map(rowToJob);
  }

  recoverStale(now = nowS()): number {
    // An expired lease burns an attempt, so a job that hangs or crashes its worker ends up blocked instead of looping forever.
    // As in nextStatus: an event that arrived meanwhile still gets its run, even on the last attempt.
    return connection(this.path).query(
      `UPDATE jobs SET status=CASE WHEN attempts+1 >= max_attempts AND NOT reprocess_pending THEN 'blocked' ELSE 'pending' END,
       attempts=CASE WHEN attempts+1 >= max_attempts AND reprocess_pending THEN 0 ELSE attempts+1 END, reprocess_pending=0,
       last_error='lease expired', lease_token=NULL, lease_expires_at=NULL, updated_at=?
       WHERE status='running' AND (lease_expires_at IS NULL OR lease_expires_at < ?)`,
    ).run(now, now).changes;
  }

  /** Extend a running job's lease; false when the lease no longer belongs to the caller. */
  renew(id: string, leaseToken: string, now = nowS(), leaseSeconds = 300): boolean {
    return connection(this.path).query(
      "UPDATE jobs SET lease_expires_at=?, updated_at=? WHERE id=? AND status='running' AND lease_token=?",
    ).run(now + leaseSeconds, now, id, leaseToken).changes > 0;
  }

  complete(id: string, status: string, o: CompleteOpts = {}) { return completeJob(this.path, id, status, { now: nowS(), ...o }); }
  reprocess(kind: string, key: string, now?: number) { return reprocessJob(this.path, kind, key, now); }
  get(id: string) { return getJob(this.path, id); }
  list(f: Filters & { limit?: number; offset?: number } = {}) { return listJobs(this.path, f); }
  count(f: Filters = {}) { return countJobs(this.path, f); }
  stats() { return jobStats(this.path); }
}
