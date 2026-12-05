/**
 * Persistent Telegram throttle state (SQLite, WAL).
 *
 * The webhook server is one long-lived process, but agent CronJobs are
 * short-lived: keeping dedupe/rate-limit/digest state only in memory meant
 * every CronJob run re-sent the same alerts. This store survives restarts
 * and is shared across processes on the same volume (one writer at a time,
 * busy_timeout serializes the rest).
 *
 * Path resolution: TELEGRAM_STATE_PATH env, else next to WEBHOOK_DATABASE_PATH,
 * else in-memory. Any open failure falls back to in-memory rather than
 * breaking notifications.
 */
import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { getLogger } from "../utils/logger.ts";

const log = getLogger("telegram-throttle-store");

export interface ThrottleStore {
  seenAt(key: string): number | null;
  recordSeen(key: string, ts: number): void;
  pruneSeen(cutoff: number): void;
  sendsSince(since: number): number[];
  recordSend(ts: number): void;
  lastSend(): number;
  digestPush(text: string, ts: number): void;
  digestCount(): number;
  /** Atomically claim every pending digest item (concurrent flushers see an empty queue). */
  digestTakeAll(): string[];
  close(): void; // eslint-disable-line
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS tg_dedupe (k TEXT PRIMARY KEY, ts REAL NOT NULL);
CREATE TABLE IF NOT EXISTS tg_sends (ts REAL NOT NULL);
CREATE INDEX IF NOT EXISTS idx_tg_sends_ts ON tg_sends(ts);
CREATE TABLE IF NOT EXISTS tg_digest (id INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT NOT NULL, ts REAL NOT NULL);
`;

export class SqliteThrottleStore implements ThrottleStore {
  private db: Database;
  constructor(public path: string) {
    this.db = new Database(path, { create: true, strict: true });
    this.db.exec("PRAGMA busy_timeout=30000");
    if (path !== ":memory:") { try { this.db.exec("PRAGMA journal_mode=WAL"); } catch { /* memory FS */ } }
    this.db.exec(SCHEMA);
  }

  seenAt(key: string): number | null {
    const r = this.db.query("SELECT ts FROM tg_dedupe WHERE k = ?").get(key) as { ts: number } | null;
    return r?.ts ?? null;
  }
  recordSeen(key: string, ts: number): void {
    this.db.query("INSERT INTO tg_dedupe (k, ts) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET ts = excluded.ts").run(key, ts);
  }
  pruneSeen(cutoff: number): void {
    this.db.query("DELETE FROM tg_dedupe WHERE ts < ?").run(cutoff);
  }
  sendsSince(since: number): number[] {
    return (this.db.query("SELECT ts FROM tg_sends WHERE ts >= ? ORDER BY ts").all(since) as { ts: number }[]).map((r) => r.ts);
  }
  recordSend(ts: number): void {
    this.db.query("INSERT INTO tg_sends (ts) VALUES (?)").run(ts);
    this.db.query("DELETE FROM tg_sends WHERE ts < ?").run(ts - 3_600_000);
  }
  lastSend(): number {
    const r = this.db.query("SELECT MAX(ts) AS ts FROM tg_sends").get() as { ts: number | null } | null;
    return r?.ts ?? 0;
  }
  digestPush(text: string, ts: number): void {
    this.db.query("INSERT INTO tg_digest (text, ts) VALUES (?, ?)").run(text, ts);
  }
  digestCount(): number {
    const r = this.db.query("SELECT COUNT(*) AS n FROM tg_digest").get() as { n: number } | null;
    return r?.n ?? 0;
  }
  digestTakeAll(): string[] {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const rows = this.db.query("SELECT text FROM tg_digest ORDER BY id").all() as { text: string }[];
      this.db.query("DELETE FROM tg_digest").run();
      this.db.exec("COMMIT");
      return rows.map((r) => r.text);
    } catch (e) {
      try { this.db.exec("ROLLBACK"); } catch { /* no tx */ }
      throw e;
    }
  }
  close(): void {
    try { this.db.close(); } catch { /* already closed */ }
  }
}

export function resolveStatePath(explicit?: string | false): string {
  if (explicit !== undefined) return explicit === false ? ":memory:" : explicit;
  const env = process.env.TELEGRAM_STATE_PATH?.trim();
  if (env) return env;
  const webhookDb = process.env.WEBHOOK_DATABASE_PATH?.trim();
  if (webhookDb && webhookDb !== ":memory:") return join(dirname(webhookDb), "telegram-throttle.db");
  return ":memory:";
}

export function openThrottleStore(explicit?: string | false): ThrottleStore {
  const path = resolveStatePath(explicit);
  try {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    return new SqliteThrottleStore(path);
  } catch (e) {
    log.warning("Telegram throttle store unavailable, falling back to in-memory", { error: String((e as Error)?.message ?? e) });
    return new SqliteThrottleStore(":memory:");
  }
}
