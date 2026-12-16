import { beforeEach, expect, test } from "bun:test";
import { join } from "node:path";
import { isDue, resetWeeklyRetry, runWeeklyIfDue, weeklySchedule } from "../src/insight/weekly-schedule.ts";
import { newStore, tmp } from "./helpers.ts";

const MON_9H = Date.UTC(2026, 11, 14, 12, 0, 0); // Monday 09:00 in Sao Paulo
const prevDb = process.env.WEBHOOK_DATABASE_PATH;
beforeEach(() => { resetWeeklyRetry(); process.env.WEBHOOK_DATABASE_PATH = join(tmp(), "w.db"); });

test("the schedule is off unless the weekday is valid; the hour defaults to 9 and is bounded", () => {
  expect(weeklySchedule({})).toBeNull();
  expect(weeklySchedule({ WEEKLY_REPORT_DAY: "7" })).toBeNull();
  expect(weeklySchedule({ WEEKLY_REPORT_DAY: "1", WEEKLY_REPORT_HOUR: "24" })).toBeNull();
  expect(weeklySchedule({ WEEKLY_REPORT_DAY: "1" })).toEqual({ day: 1, hour: 9 });
});

test("due is judged in Sao Paulo time, including the day rollover from UTC", () => {
  expect(isDue({ day: 1, hour: 9 }, MON_9H)).toBe(true);
  expect(isDue({ day: 1, hour: 9 }, MON_9H + 3_600_000)).toBe(false);
  expect(isDue({ day: 0, hour: 22 }, Date.UTC(2026, 11, 14, 1, 30))).toBe(true); // Sunday 22:30 BRT = Monday 01:30 UTC
});

test("sends once per week: a second tick in the hour and a restart do not resend; a failed send retries after 10 min", async () => {
  const queuePath = newStore().path, schedule = { day: 1, hour: 9 };
  const sent: string[] = [];
  const run = (nowMs: number, ok = true) => runWeeklyIfDue({ queuePath, schedule, nowMs, send: async (t) => { sent.push(t); return ok; } });
  expect(await run(MON_9H, false)).toBe(false);
  expect(await run(MON_9H + 60_000)).toBe(false); // inside the retry backoff
  expect(await run(MON_9H + 11 * 60_000)).toBe(true);
  resetWeeklyRetry(); // simulates a restart in the same hour
  expect(await run(MON_9H + 20 * 60_000)).toBe(false);
  expect(sent.length).toBe(2);
  expect(sent[0]).toContain("BALANÇO");
});

test("outside the hour or without a schedule nothing is sent", async () => {
  const send = async () => { throw new Error("must not send"); };
  expect(await runWeeklyIfDue({ queuePath: newStore().path, schedule: { day: 2, hour: 9 }, nowMs: MON_9H, send })).toBe(false);
  expect(await runWeeklyIfDue({ queuePath: newStore().path, schedule: null, nowMs: MON_9H, send })).toBe(false);
  if (prevDb === undefined) delete process.env.WEBHOOK_DATABASE_PATH; else process.env.WEBHOOK_DATABASE_PATH = prevDb;
});
