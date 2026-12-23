import { afterEach, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { tokenBudget } from "../src/ai/usage.ts";
import { ceilingTokens, evaluateCeiling } from "../src/insight/ai-ceiling.ts";
import { PauseStore } from "../src/insight/pause.ts";
import { openSideDb } from "../src/utils/side-db.ts";
import { tmp } from "./helpers.ts";

const keep = { c: process.env.AI_DAILY_TOKEN_CEILING, b: process.env.AI_TOKEN_BUDGET };
afterEach(() => {
  for (const [k, v] of [["AI_DAILY_TOKEN_CEILING", keep.c], ["AI_TOKEN_BUDGET", keep.b]] as const) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

const cases: [string, number][] = [
  ["3000000", 3_000_000], ["3e6", 3_000_000], ["3_000_000", 3_000_000], ["3.000.000", 3_000_000],
  ["3,000,000", 3_000_000], [" 200000 ", 200_000], ["", 0], ["0", 0], ["-5", 0], ["abc", 0],
];
for (const [raw, want] of cases) {
  test(`AI_DAILY_TOKEN_CEILING="${raw}" is ${want}`, () => {
    process.env.AI_DAILY_TOKEN_CEILING = raw;
    expect(ceilingTokens()).toBe(want);
  });
}

test('AI_TOKEN_BUDGET="200.000" is 200000, not 200', () => {
  process.env.AI_TOKEN_BUDGET = "200.000";
  expect(tokenBudget()).toBe(200_000);
});

test('a "3.000.000" ceiling does not pause the bot after 5000 tokens', () => {
  process.env.AI_DAILY_TOKEN_CEILING = "3.000.000";
  const NOON = Date.UTC(2026, 11, 16, 15, 0, 0), log = join(tmp(), "usage.jsonl");
  writeFileSync(log, JSON.stringify({ ts: NOON / 1000 - 60, agent: "a", tokens_in: 5000, tokens_out: 0 }));
  const SCHEMA = "CREATE TABLE IF NOT EXISTS ai_ceiling (day INTEGER PRIMARY KEY, warned_cap INTEGER NOT NULL DEFAULT 0, paused_cap INTEGER NOT NULL DEFAULT 0, extra_pct INTEGER NOT NULL DEFAULT 0)";
  const pause = new PauseStore(":memory:");
  const r = evaluateCeiling({ usageLog: log, ceiling: ceilingTokens(), nowMs: NOON, db: openSideDb(":memory:", SCHEMA), pause });
  expect(r.action).toBe("none");
  expect(pause.state(NOON).paused).toBe(false);
});
