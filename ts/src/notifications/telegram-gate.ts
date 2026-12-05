/**
 * Shared Telegram delivery: throttle + dedupe + digest, on top of the plain
 * HTTP sender in telegram.ts. Every agent report goes through here so the
 * caps apply process-wide instead of per-agent.
 */
import { defaultSender, type Priority } from "./telegram-throttle.ts";

export type TelegramPost = (text: string, parseMode?: string, replyMarkup?: object) => Promise<boolean>;

export const telegramPriority = (text: string, status?: string): Priority => {
  const s = (status ?? "").toLowerCase();
  if (s === "failed" || /falha|c[rR]Ítica|erro|cr[íi]tic|❌|🚨|🔴|blocked|timeout|secret/i.test(text)) return "critical";
  if (/aten[çc][ãa]o|warning|⚠️|pendente|conflict|bloquea/i.test(text)) return "attention";
  return "info";
};

/** Send with dedupe/throttle; info messages are folded into the periodic digest. */
export async function sendThroughGate(
  post: TelegramPost,
  text: string,
  o: { priority?: Priority; parseMode?: string; replyMarkup?: object } = {},
): Promise<boolean> {
  // The gate owns pacing; a caller-supplied parse mode never changes the content.
  return defaultSender(async (t) => post(t, o.parseMode ?? "HTML", o.replyMarkup)).send(
    text,
    o.priority ?? telegramPriority(text),
  );
}
