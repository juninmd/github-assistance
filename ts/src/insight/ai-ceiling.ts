/** Daily AI token ceiling (AI_DAILY_TOKEN_CEILING, 0 = off): warns at 80%, pauses the bot at 100%, one-tap extension. */
import type { Database } from "bun:sqlite";
import { tokensSince } from "./cost.ts";
import { pauseStore, type PauseStore } from "./pause.ts";
import { openSideDb, sideDbPath } from "../utils/side-db.ts";
import { tokenEnv } from "../utils/token-env.ts";

const DAY_MS = 86_400_000;
const BRT_MS = 3 * 3_600_000; // America/Sao_Paulo has had no DST since 2019
const WARN_AT = 0.8;
export const EXTEND_PCT = 50;
export const MAX_EXTRA_PCT = 200;
const SCHEMA = "CREATE TABLE IF NOT EXISTS ai_ceiling (day INTEGER PRIMARY KEY, warned_cap INTEGER NOT NULL DEFAULT 0, paused_cap INTEGER NOT NULL DEFAULT 0, extra_pct INTEGER NOT NULL DEFAULT 0)";

export const ceilingTokens = (): number => tokenEnv("AI_DAILY_TOKEN_CEILING");
const dayIndex = (nowMs: number) => Math.floor((nowMs - BRT_MS) / DAY_MS);
export const dayStartSeconds = (nowMs: number) => (dayIndex(nowMs) * DAY_MS + BRT_MS) / 1000;
const hoursToMidnight = (nowMs: number) => ((dayIndex(nowMs) + 1) * DAY_MS + BRT_MS - nowMs) / 3_600_000;

export const ceilingDb = (): Database => openSideDb(sideDbPath("ai-ceiling.db"), SCHEMA);
const row = (db: Database, day: number) => (db.query("SELECT warned_cap, paused_cap, extra_pct FROM ai_ceiling WHERE day = ?").get(day) as { warned_cap: number; paused_cap: number; extra_pct: number } | null) ?? { warned_cap: 0, paused_cap: 0, extra_pct: 0 };
const save = (db: Database, day: number, r: { warned_cap: number; paused_cap: number; extra_pct: number }) => {
  db.query("INSERT INTO ai_ceiling (day, warned_cap, paused_cap, extra_pct) VALUES (?, ?, ?, ?) ON CONFLICT(day) DO UPDATE SET warned_cap = excluded.warned_cap, paused_cap = excluded.paused_cap, extra_pct = excluded.extra_pct").run(day, r.warned_cap, r.paused_cap, r.extra_pct);
  db.query("DELETE FROM ai_ceiling WHERE day < ?").run(day - 30);
};

export type CeilingResult = { action: "none" | "warn" | "pause"; used: number; cap: number; pct: number };

/** Each threshold fires once per cap value, so a restart or the next 30 s tick never repeats the alert. */
export function evaluateCeiling(o: { usageLog: string; ceiling: number; nowMs?: number; db?: Database; pause?: PauseStore }): CeilingResult {
  const nowMs = o.nowMs ?? Date.now(), db = o.db ?? ceilingDb(), day = dayIndex(nowMs);
  try {
    const r = row(db, day), cap = Math.round(o.ceiling * (1 + r.extra_pct / 100));
    const used = tokensSince(o.usageLog, dayStartSeconds(nowMs)), pct = cap ? Math.round((used / cap) * 100) : 0;
    let action: CeilingResult["action"] = "none";
    if (used >= cap && r.paused_cap < cap) {
      r.paused_cap = cap; r.warned_cap = cap; action = "pause";
      (o.pause ?? pauseStore()).pause(hoursToMidnight(nowMs));
    } else if (used >= cap * WARN_AT && used < cap && r.warned_cap < cap) { r.warned_cap = cap; action = "warn"; }
    if (action !== "none") save(db, day, r);
    return { action, used, cap, pct };
  } finally { if (!o.db) db.close(); }
}

/** Raises today's cap by EXTEND_PCT (up to MAX_EXTRA_PCT) and lifts the pause. Returns false when already at the maximum. */
export function extendCeiling(o: { nowMs?: number; db?: Database; pause?: PauseStore } = {}): boolean {
  const db = o.db ?? ceilingDb(), day = dayIndex(o.nowMs ?? Date.now());
  try {
    const r = row(db, day);
    if (r.extra_pct >= MAX_EXTRA_PCT) return false;
    r.extra_pct += EXTEND_PCT; save(db, day, r);
    (o.pause ?? pauseStore()).resume();
    return true;
  } finally { if (!o.db) db.close(); }
}
