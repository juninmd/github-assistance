/** Telegram side of the daily AI ceiling: the 80% / 100% messages and the `bd:+50` extension button. */
import { ceilingTokens, evaluateCeiling, extendCeiling, EXTEND_PCT, type CeilingResult } from "../insight/ai-ceiling.ts";
import { callbackAuthorized, TelegramInbox } from "./telegram-inbox.ts";

type Creds = { token?: string | null; chatId?: string | null; approverIds: string[] };
type Log = (m: string, level?: string) => void;
const compact = (n: number) => `${(n / 1e6).toFixed(1).replace(".", ",")} mi`;
const post = (creds: Creds, method: string, body: object, fetchFn: typeof fetch) =>
  fetchFn(`https://api.telegram.org/bot${creds.token}/${method}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) }).catch(() => {});

export const ceilingMessage = (r: CeilingResult): string => r.action === "pause"
  ? `⏸ Teto diário de IA atingido (${compact(r.used)} de ${compact(r.cap)} tokens). Bot pausado até a meia-noite.`
  : `⚠️ ${r.pct}% do teto diário de IA (${compact(r.used)} de ${compact(r.cap)} tokens).`;

/** Checks the ledger, speaks once per threshold, and applies extension taps. Safe to call from the server tick. */
export async function collectCeiling(creds: Creds, log: Log, fetchFn: typeof fetch = fetch, inboxArg?: TelegramInbox, nowMs?: number): Promise<void> {
  const ceiling = ceilingTokens(), usageLog = process.env.AI_USAGE_LOG;
  if (!ceiling || !usageLog || !creds.token || !creds.chatId) return;
  const inbox = inboxArg ?? new TelegramInbox();
  try {
    for (const cq of inbox.take("bd:")) {
      const text = !callbackAuthorized(cq, creds.approverIds, creds.chatId) ? "Sem permissão." : extendCeiling({ nowMs }) ? `Teto de hoje +${EXTEND_PCT}%. Bot retomado.` : "Já está no limite máximo de extensão.";
      await post(creds, "answerCallbackQuery", { callback_query_id: cq.id, text }, fetchFn);
    }
    const r = evaluateCeiling({ usageLog, ceiling, nowMs });
    if (r.action === "none") return;
    log(`AI ceiling ${r.action}: ${r.used}/${r.cap} tokens`, "WARNING");
    await post(creds, "sendMessage", { chat_id: creds.chatId, text: ceilingMessage(r), reply_markup: { inline_keyboard: [[{ text: `+${EXTEND_PCT}% hoje`, callback_data: `bd:+${EXTEND_PCT}` }]] } }, fetchFn);
  } catch (e: any) { log(`AI ceiling check failed: ${e?.message ?? e}`, "WARNING"); } finally { if (!inboxArg) inbox.close(); }
}
