/** Global pause switch: a deadline in SQLite that the worker, the PR Assistant and the merge path all honor. */
import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { getLogger } from "../utils/logger.ts";

const log = getLogger("pause");
export const MAX_PAUSE_HOURS = 24;
export type PauseState = { paused: boolean; until: number | null };

export function resolvePausePath(): string {
  const webhookDb = process.env.WEBHOOK_DATABASE_PATH?.trim();
  return webhookDb && webhookDb !== ":memory:" ? join(dirname(webhookDb), "pause.db") : ":memory:";
}

export class PauseStore {
  private db: Database | null = null;
  constructor(path = resolvePausePath()) {
    try {
      if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
      this.db = new Database(path, { create: true, strict: true });
      this.db.exec("PRAGMA busy_timeout=30000");
      if (path !== ":memory:") { try { this.db.exec("PRAGMA journal_mode=WAL"); } catch { /* memory FS */ } }
      this.db.exec("CREATE TABLE IF NOT EXISTS pause (id INTEGER PRIMARY KEY CHECK (id = 1), until REAL NOT NULL)");
    } catch (e) { log.warning("Pause switch unavailable", { error: String((e as Error)?.message ?? e) }); this.db = null; }
  }
  /** Pauses for `hours` (clamped to 1 minute..24 h) and returns the deadline in epoch ms. */
  pause(hours: number, now = Date.now()): number {
    const ms = Math.min(Math.max(hours, 1 / 60), MAX_PAUSE_HOURS) * 3_600_000;
    const until = now + ms;
    this.db?.query("INSERT INTO pause (id, until) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET until = excluded.until").run(until);
    return until;
  }
  resume(): void { this.db?.query("DELETE FROM pause").run(); }
  state(now = Date.now()): PauseState {
    try {
      const r = this.db?.query("SELECT until FROM pause WHERE id = 1").get() as { until: number } | undefined;
      return r && r.until > now ? { paused: true, until: r.until } : { paused: false, until: null };
    } catch { return { paused: false, until: null }; }
  }
  close(): void { try { this.db?.close(); } catch { /* already closed */ } }
}

// One connection per path: `:memory:` stores must be shared or a pause would never be seen by the readers.
const cache = new Map<string, PauseStore>();
export function pauseStore(path = resolvePausePath()): PauseStore {
  let s = cache.get(path);
  if (!s) { s = new PauseStore(path); cache.set(path, s); }
  return s;
}
export const isPaused = (): boolean => pauseStore().state().paused;
export function formatUntil(until: number): string {
  return new Date(until).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: process.env.TZ || "America/Sao_Paulo" });
}
