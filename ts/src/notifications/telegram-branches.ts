/** "Restaurar" buttons on the branch cleaner report (`br:<id>`): recreates the deleted branch at its recorded SHA. */
import { BranchDeletions } from "../insight/branch-deletions.ts";
import type { GithubClient } from "../github/client.ts";
import { callbackAuthorized, TelegramInbox, type CallbackQuery } from "./telegram-inbox.ts";

type Creds = { token?: string | null; chatId?: string | null; approverIds: string[] };
type Log = (m: string, level?: string) => void;
const DATA_RE = /^br:([0-9a-f]{10})$/;
export const MAX_RESTORE_BUTTONS = 10;

export function restoreKeyboard(items: { id: string; repo: string; branch: string }[]): object | undefined {
  const rows = items.slice(0, MAX_RESTORE_BUTTONS).map((i) => [{ text: `↩ Restaurar ${i.repo.split("/").pop()}#${i.branch}`.slice(0, 60), callback_data: `br:${i.id}` }]);
  return rows.length ? { inline_keyboard: rows } : undefined;
}

async function answer(cq: CallbackQuery, text: string, creds: Creds, fetchFn: typeof fetch) {
  await fetchFn(`https://api.telegram.org/bot${creds.token}/answerCallbackQuery`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ callback_query_id: cq.id, text }), signal: AbortSignal.timeout(20_000) }).catch(() => {});
}

export async function collectBranchRestores(gh: Pick<GithubClient, "createRef">, creds: Creds, log: Log, fetchFn: typeof fetch = fetch, deletionsArg?: BranchDeletions, inboxArg?: TelegramInbox): Promise<void> {
  if (!creds.token || !creds.chatId) return;
  const deletions = deletionsArg ?? new BranchDeletions(), inbox = inboxArg ?? new TelegramInbox();
  try {
    if (!(await inbox.sync(creds.token, fetchFn))) return;
    for (const cq of inbox.take("br:")) {
      const m = DATA_RE.exec(cq.data);
      if (!m) continue;
      if (!callbackAuthorized(cq, creds.approverIds, creds.chatId)) { await answer(cq, "Sem permissão.", creds, fetchFn); continue; }
      const d = deletions.get(m[1]!);
      if (!d) { await answer(cq, "Registro expirado (30 dias).", creds, fetchFn); continue; }
      if (d.restored) { await answer(cq, "Esta branch já foi restaurada.", creds, fetchFn); continue; }
      try {
        await gh.createRef(d.repo, `refs/heads/${d.branch}`, d.sha);
        deletions.markRestored(d.id);
        await answer(cq, `Branch ${d.branch} restaurada em ${d.repo}.`, creds, fetchFn);
        log(`Restored branch ${d.repo}#${d.branch} at ${d.sha.slice(0, 7)}`);
      } catch (e: any) {
        // 422 = the name exists again (someone recreated it): nothing to restore.
        await answer(cq, `Não consegui restaurar: ${String(e?.message ?? e).slice(0, 120)}`, creds, fetchFn);
        log(`Could not restore ${d.repo}#${d.branch}: ${e?.message ?? e}`, "WARNING");
      }
    }
  } catch (e: any) { log(`Telegram branch restore unavailable: ${e?.message ?? e}`, "WARNING"); } finally { if (!inboxArg) inbox.close(); if (!deletionsArg) deletions.close(); }
}
