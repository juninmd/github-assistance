/** Small SQLite side files (pause switch, branch deletions) that live next to the webhook database. */
import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

/** `<webhook db dir>/<file>`, or `:memory:` when the webhook database is itself in memory. */
export function sideDbPath(file: string): string {
  const webhookDb = process.env.WEBHOOK_DATABASE_PATH?.trim();
  return webhookDb && webhookDb !== ":memory:" ? join(dirname(webhookDb), file) : ":memory:";
}

export function openSideDb(path: string, schema: string): Database {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path, { create: true, strict: true });
  db.exec("PRAGMA busy_timeout=30000");
  if (path !== ":memory:") { try { db.exec("PRAGMA journal_mode=WAL"); } catch { /* memory FS */ } }
  db.exec(schema);
  return db;
}
