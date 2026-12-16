/**
 * Shared Telegram callback inbox. `getUpdates` acknowledges every update it returns, so two agents polling for their own
 * buttons would swallow each other's taps. Each poll stores all callback queries here; consumers take only their prefix.
 * Path: TELEGRAM_STATE_PATH's sibling (see resolveStatePath), in-memory otherwise (single process, as before).
 */
import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { getLogger } from "../utils/logger.ts";
import { resolveStatePath } from "./telegram-throttle-store.ts";

const log = getLogger("telegram-inbox");
export type CallbackQuery = { id: string; data: string; from?: { id?: number | string }; message?: { chat?: { id?: number | string; type?: string } } };
export type TextMessage = { text: string; from?: { id?: number | string }; chat?: { id?: number | string; type?: string } };
type Fetch = typeof fetch;
/** Every poller must send the same list: Telegram keeps the one from the latest getUpdates call. */
const ALLOWED = ["callback_query", "message"];
const MAX_COMMAND_CHARS = 200;
const KEEP_SECONDS = 24 * 3600; // Telegram itself drops unconfirmed updates after 24 h
const SCHEMA = `
CREATE TABLE IF NOT EXISTS tg_callbacks (update_id INTEGER PRIMARY KEY, data TEXT NOT NULL, cq TEXT NOT NULL, ts REAL NOT NULL);
CREATE TABLE IF NOT EXISTS tg_commands (update_id INTEGER PRIMARY KEY, msg TEXT NOT NULL, ts REAL NOT NULL);
CREATE TABLE IF NOT EXISTS tg_actions (id TEXT PRIMARY KEY, payload TEXT NOT NULL, ts REAL NOT NULL);
`;

export function resolveInboxPath(): string {
  const state = resolveStatePath();
  return state === ":memory:" ? ":memory:" : join(dirname(state), "telegram-inbox.db");
}

/** Owner check shared by every button: listed approver ids, else the owner's private chat only. */
export function callbackAuthorized(cq: CallbackQuery, approverIds: string[], chatId: string | null | undefined): boolean {
  if (approverIds.length) return approverIds.includes(String(cq.from?.id ?? ""));
  return String(cq.message?.chat?.id ?? "") === String(chatId) && cq.message?.chat?.type === "private";
}

export class TelegramInbox {
  private db: Database;
  constructor(path = resolveInboxPath()) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new Database(path, { create: true, strict: true });
    this.db.exec("PRAGMA busy_timeout=30000");
    if (path !== ":memory:") { try { this.db.exec("PRAGMA journal_mode=WAL"); } catch { /* memory FS */ } }
    this.db.exec(SCHEMA);
  }

  /** Pull new callback queries from Telegram, store them all, then acknowledge the batch. Returns false when Telegram is unreachable. */
  async sync(token: string, fetchFn: Fetch = fetch): Promise<boolean> {
    const call = (method: string, params: Record<string, unknown>) =>
      fetchFn(`https://api.telegram.org/bot${token}/${method}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(params), signal: AbortSignal.timeout(20_000) }).then((r) => r.json() as Promise<any>);
    try {
      const res = await call("getUpdates", { timeout: 0, allowed_updates: ALLOWED });
      if (!res?.ok) { log.warning("Telegram getUpdates refused", { description: String(res?.description ?? "unknown") }); return false; }
      let last = -1;
      const now = Date.now() / 1000;
      for (const u of res.result ?? []) {
        last = Math.max(last, u.update_id);
        const cq = u.callback_query;
        if (cq && typeof cq.data === "string") this.db.query("INSERT OR IGNORE INTO tg_callbacks (update_id, data, cq, ts) VALUES (?, ?, ?, ?)").run(u.update_id, cq.data, JSON.stringify(cq), now);
        const m = u.message;
        // Only slash commands are kept: ordinary chat text is never stored.
        if (m && typeof m.text === "string" && m.text.startsWith("/")) this.db.query("INSERT OR IGNORE INTO tg_commands (update_id, msg, ts) VALUES (?, ?, ?)").run(u.update_id, JSON.stringify({ ...m, text: m.text.slice(0, MAX_COMMAND_CHARS) }), now);
      }
      if (last >= 0) await call("getUpdates", { offset: last + 1, timeout: 0, limit: 1, allowed_updates: ALLOWED });
      this.db.query("DELETE FROM tg_callbacks WHERE ts < ?").run(now - KEEP_SECONDS);
      this.db.query("DELETE FROM tg_commands WHERE ts < ?").run(now - KEEP_SECONDS);
      return true;
    } catch (e: any) { log.warning("Telegram inbox unavailable", { error: String(e?.message ?? e) }); return false; }
  }

  /** Remove and return the stored callbacks whose data starts with any of the prefixes, oldest first. */
  take(...prefixes: string[]): CallbackQuery[] {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const all = this.db.query("SELECT update_id, data, cq FROM tg_callbacks ORDER BY update_id").all() as { update_id: number; data: string; cq: string }[];
      const rows = all.filter((r) => prefixes.some((p) => r.data.startsWith(p)));
      for (const r of rows) this.db.query("DELETE FROM tg_callbacks WHERE update_id = ?").run(r.update_id);
      this.db.exec("COMMIT");
      return rows.map((r) => JSON.parse(r.cq));
    } catch (e) { try { this.db.exec("ROLLBACK"); } catch { /* no tx */ } throw e; }
  }

  /** Remove and return the stored slash commands, oldest first. */
  takeCommands(): TextMessage[] {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const rows = this.db.query("SELECT update_id, msg FROM tg_commands ORDER BY update_id").all() as { update_id: number; msg: string }[];
      this.db.query("DELETE FROM tg_commands").run();
      this.db.exec("COMMIT");
      return rows.map((r) => JSON.parse(r.msg));
    } catch (e) { try { this.db.exec("ROLLBACK"); } catch { /* no tx */ } throw e; }
  }

  saveAction(id: string, payload: Record<string, unknown>): void {
    this.db.query("INSERT INTO tg_actions (id, payload, ts) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET payload = excluded.payload, ts = excluded.ts").run(id, JSON.stringify(payload), Date.now() / 1000);
    this.db.query("DELETE FROM tg_actions WHERE ts < ?").run(Date.now() / 1000 - 30 * 24 * 3600);
  }
  action<T = Record<string, any>>(id: string): T | null {
    const r = this.db.query("SELECT payload FROM tg_actions WHERE id = ?").get(id) as { payload: string } | null;
    return r ? JSON.parse(r.payload) : null;
  }
  close(): void { try { this.db.close(); } catch { /* already closed */ } }
}
