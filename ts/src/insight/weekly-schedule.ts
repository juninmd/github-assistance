/** In-process weekly balance: sends once in the configured Sao Paulo hour so no external CronJob is needed. */
import { buildReport, markSent, recentlySent } from "./weekly-report.ts";

const BRT_MS = 3 * 3_600_000; // America/Sao_Paulo has had no DST since 2019
const RETRY_MS = 10 * 60_000;
const WINDOW_HOURS = 168;

export type WeeklySchedule = { day: number; hour: number };
/** WEEKLY_REPORT_DAY (0 = domingo .. 6 = sábado) and WEEKLY_REPORT_HOUR (0-23, default 9); off unless the day is set and valid. */
export function weeklySchedule(env: Record<string, string | undefined> = process.env): WeeklySchedule | null {
  const d = env.WEEKLY_REPORT_DAY?.trim(), h = env.WEEKLY_REPORT_HOUR?.trim() || "9";
  if (!d || !/^[0-6]$/.test(d) || !/^\d{1,2}$/.test(h) || Number(h) > 23) return null;
  return { day: Number(d), hour: Number(h) };
}

export const isDue = (s: WeeklySchedule, nowMs: number): boolean => {
  const local = new Date(nowMs - BRT_MS); // UTC getters on the shifted instant read Sao Paulo wall time
  return local.getUTCDay() === s.day && local.getUTCHours() === s.hour;
};

let lastAttempt = 0;
/** Returns true when a balance was sent. A failed send is retried at most every 10 min inside the hour. */
export async function runWeeklyIfDue(o: { queuePath: string; usageLog?: string; send: (text: string) => Promise<boolean>; schedule?: WeeklySchedule | null; nowMs?: number }): Promise<boolean> {
  const schedule = o.schedule === undefined ? weeklySchedule() : o.schedule, nowMs = o.nowMs ?? Date.now();
  if (!schedule || !isDue(schedule, nowMs) || nowMs - lastAttempt < RETRY_MS || recentlySent("weekly", WINDOW_HOURS, nowMs)) return false;
  lastAttempt = nowMs;
  const ok = await o.send(buildReport({ hours: WINDOW_HOURS, queuePath: o.queuePath, usageLog: o.usageLog }));
  if (ok) markSent("weekly", nowMs);
  return ok;
}
export const resetWeeklyRetry = (): void => { lastAttempt = 0; };
