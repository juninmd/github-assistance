import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { dayStartSeconds, evaluateCeiling, extendCeiling } from "../src/insight/ai-ceiling.ts";
import { PauseStore } from "../src/insight/pause.ts";
import { collectCeiling } from "../src/notifications/telegram-ceiling.ts";
import { TelegramInbox } from "../src/notifications/telegram-inbox.ts";
import { openSideDb } from "../src/utils/side-db.ts";
import { tmp } from "./helpers.ts";

const NOON = Date.UTC(2026, 11, 16, 15, 0, 0); // 12:00 in Sao Paulo
const SCHEMA = "CREATE TABLE IF NOT EXISTS ai_ceiling (day INTEGER PRIMARY KEY, warned_cap INTEGER NOT NULL DEFAULT 0, paused_cap INTEGER NOT NULL DEFAULT 0, extra_pct INTEGER NOT NULL DEFAULT 0)";
const setup = (...tokens: number[]) => {
  const log = join(tmp(), "usage.jsonl");
  writeFileSync(log, tokens.map((t) => JSON.stringify({ ts: NOON / 1000 - 60, agent: "a", tokens_in: t, tokens_out: 0 })).join("\n"));
  return { log, db: openSideDb(":memory:", SCHEMA), pause: new PauseStore(":memory:") };
};

test("the day starts at midnight in Sao Paulo, so yesterday's evening spend does not count", () => {
  expect(dayStartSeconds(NOON)).toBe(Date.UTC(2026, 11, 16, 3, 0, 0) / 1000);
  const log = join(tmp(), "u.jsonl");
  writeFileSync(log, JSON.stringify({ ts: dayStartSeconds(NOON) - 1, tokens_in: 900 }));
  expect(evaluateCeiling({ usageLog: log, ceiling: 1000, nowMs: NOON, db: openSideDb(":memory:", SCHEMA), pause: new PauseStore(":memory:") }).used).toBe(0);
});

test("warns once at 80%, pauses once at 100%, and never repeats on the next tick", () => {
  const { log, db, pause } = setup(850);
  const ev = (l = log) => evaluateCeiling({ usageLog: l, ceiling: 1000, nowMs: NOON, db, pause });
  expect(ev().action).toBe("warn");
  expect(ev().action).toBe("none");
  const full = setup(1200);
  expect(evaluateCeiling({ usageLog: full.log, ceiling: 1000, nowMs: NOON, db: full.db, pause: full.pause }).action).toBe("pause");
  expect(full.pause.state(Date.now() - 12 * 3_600_000).paused).toBe(true);
  expect(evaluateCeiling({ usageLog: full.log, ceiling: 1000, nowMs: NOON, db: full.db, pause: full.pause }).action).toBe("none");
});

test("a /retomar after the pause is respected until the cap grows; extending lifts the pause and raises the cap by 50%", () => {
  const { log, db, pause } = setup(1200);
  const ev = () => evaluateCeiling({ usageLog: log, ceiling: 1000, nowMs: NOON, db, pause }).action;
  expect(ev()).toBe("pause");
  pause.resume();
  expect(ev()).toBe("none");
  expect(extendCeiling({ nowMs: NOON, db, pause })).toBe(true);
  expect(ev()).toBe("warn"); // 1200 of 1500 = 80% of the new cap: warns once more
});

test("extension stops at +200%", () => {
  const { db, pause } = setup(1);
  for (let i = 0; i < 4; i++) expect(extendCeiling({ nowMs: NOON, db, pause })).toBe(true);
  expect(extendCeiling({ nowMs: NOON, db, pause })).toBe(false);
});

test("telegram: the 80% message carries the extension button and a stranger's tap is refused", async () => {
  const { log } = setup(850);
  const prev = { c: process.env.AI_DAILY_TOKEN_CEILING, l: process.env.AI_USAGE_LOG, w: process.env.WEBHOOK_DATABASE_PATH };
  process.env.AI_DAILY_TOKEN_CEILING = "1000"; process.env.AI_USAGE_LOG = log; process.env.WEBHOOK_DATABASE_PATH = join(tmp(), "w.db");
  try {
    const sent: any[] = [];
    const cq = { update_id: 1, callback_query: { id: "c1", data: "bd:+50", from: { id: 9 }, message: { chat: { id: 99, type: "private" } } } };
    let updates: any[] = [cq];
    const fn = (async (url: string, init: any) => { const b = JSON.parse(init.body); if (url.endsWith("/getUpdates")) { const r = updates; updates = []; return { json: async () => ({ ok: true, result: r }) }; } sent.push([url.split("/").pop(), b]); return { json: async () => ({ ok: true }) }; }) as any;
    const inbox = new TelegramInbox(":memory:");
    await inbox.sync("t", fn);
    await collectCeiling({ token: "t", chatId: "1", approverIds: [] }, () => {}, fn, inbox, NOON);
    expect(sent.find(([m]) => m === "answerCallbackQuery")![1].text).toBe("Sem permissão.");
    const msg = sent.find(([m]) => m === "sendMessage")![1];
    expect(msg.text).toContain("85%");
    expect(msg.reply_markup.inline_keyboard[0][0].callback_data).toBe("bd:+50");
  } finally {
    for (const [k, v] of [["AI_DAILY_TOKEN_CEILING", prev.c], ["AI_USAGE_LOG", prev.l], ["WEBHOOK_DATABASE_PATH", prev.w]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});
