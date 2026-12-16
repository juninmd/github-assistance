/** One 30 s Telegram tick: pause taps, slash commands, AI ceiling and the weekly balance, in that order. */
import { runWeeklyIfDue } from "../insight/weekly-schedule.ts";
import type { Settings } from "../config/settings.ts";
import { collectCeiling } from "../notifications/telegram-ceiling.ts";
import { collectCommands } from "../notifications/telegram-commands.ts";
import { collectPauseTaps } from "../notifications/telegram-pause.ts";
import { TelegramNotifier } from "../notifications/telegram.ts";

type Creds = Parameters<typeof collectPauseTaps>[0];
type Log = (m: string, level?: string) => void;

export function startTelegramTick(config: Settings, creds: Creds, log: Log, everyMs = 30_000): ReturnType<typeof setInterval> {
  const notifier = new TelegramNotifier(config.telegramBotToken, config.telegramChatId);
  let busy = false; // a slow Telegram call must not stack ticks
  return setInterval(() => {
    if (busy) return;
    busy = true;
    void (async () => {
      await collectPauseTaps(creds, log);
      await collectCommands(creds, { settings: config }, log);
      await collectCeiling(creds, log);
      await runWeeklyIfDue({ queuePath: config.webhookDatabasePath, usageLog: process.env.AI_USAGE_LOG, send: (t) => notifier.sendMessage(t, "HTML", undefined, "attention") });
    })().catch((e) => log(`Telegram tick failed: ${e?.message ?? e}`, "WARNING")).finally(() => { busy = false; });
  }, everyMs);
}
