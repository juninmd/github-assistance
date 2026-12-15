/** Telegram buttons that pause or resume the whole bot (`pz:<hours>` / `pz:r`), owner-only like the other buttons. */
import { formatUntil, pauseStore, type PauseStore } from "../insight/pause.ts";
import { callbackAuthorized, TelegramInbox, type CallbackQuery } from "./telegram-inbox.ts";

type Creds = { token?: string | null; chatId?: string | null; approverIds: string[] };
type Log = (m: string, level?: string) => void;
const DATA_RE = /^pz:(1|4|r)$/;

export const pauseKeyboard = (): object => ({
  inline_keyboard: [[{ text: "⏸ Pausar 1 h", callback_data: "pz:1" }, { text: "⏸ Pausar 4 h", callback_data: "pz:4" }]],
});

async function answer(cq: CallbackQuery, text: string, creds: Creds, fetchFn: typeof fetch) {
  await fetchFn(`https://api.telegram.org/bot${creds.token}/answerCallbackQuery`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ callback_query_id: cq.id, text }), signal: AbortSignal.timeout(20_000) }).catch(() => {});
}

/** Applies pending pause/resume taps. Safe to call from any poller: it only takes the `pz:` callbacks. */
export async function collectPauseTaps(creds: Creds, log: Log, fetchFn: typeof fetch = fetch, store: PauseStore = pauseStore(), inboxArg?: TelegramInbox): Promise<void> {
  if (!creds.token || !creds.chatId) return;
  const inbox = inboxArg ?? new TelegramInbox();
  try {
    if (!(await inbox.sync(creds.token, fetchFn))) return;
    for (const cq of inbox.take("pz:")) {
      const m = DATA_RE.exec(cq.data);
      if (!m) continue;
      if (!callbackAuthorized(cq, creds.approverIds, creds.chatId)) { await answer(cq, "Sem permissão.", creds, fetchFn); continue; }
      if (m[1] === "r") { store.resume(); await answer(cq, "Bot retomado.", creds, fetchFn); log("Bot resumed from Telegram"); continue; }
      const until = store.pause(Number(m[1]));
      await answer(cq, `Bot pausado até ${formatUntil(until)}.`, creds, fetchFn);
      log(`Bot paused from Telegram until ${new Date(until).toISOString()}`);
    }
  } catch (e: any) { log(`Telegram pause buttons unavailable: ${e?.message ?? e}`, "WARNING"); } finally { if (!inboxArg) inbox.close(); }
}
