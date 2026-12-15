/** Telegram buttons on a blocked review: "merge anyway" (same weight as the owner's `/merge`, pinned to the head SHA) and "hold". */
import { createHash } from "node:crypto";
import type { GithubClient, PR } from "../../github/client.ts";
import { collectBranchRestores } from "../../notifications/telegram-branches.ts";
import { collectPauseTaps } from "../../notifications/telegram-pause.ts";
import { callbackAuthorized, TelegramInbox, type CallbackQuery } from "../../notifications/telegram-inbox.ts";

export const HOLD_LABEL = "do-not-merge";
type Log = (m: string, level?: string) => void;
type Creds = { token?: string | null; chatId?: string | null; approverIds: string[] };
type Action = { repo: string; number: number; sha: string };

const ID_RE = /^p([mh]):([0-9a-f]{10})$/;
export const prActionId = (a: Action) => createHash("sha256").update(`${a.repo}#${a.number}@${a.sha}`).digest("hex").slice(0, 10);
const actionOf = (pr: PR): Action => ({ repo: pr.base.repo.full_name, number: pr.number, sha: pr.head.sha });

export class PrTelegramActions {
  private store: TelegramInbox | null = null;
  constructor(private gh: GithubClient, private creds: Creds, private log: Log, private fetchFn: typeof fetch = fetch) {}
  private inbox() { return (this.store ??= new TelegramInbox()); }
  private get enabled() { return !!(this.creds.token && this.creds.chatId); }
  private answer(cq: CallbackQuery, text: string) {
    return this.fetchFn(`https://api.telegram.org/bot${this.creds.token}/answerCallbackQuery`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ callback_query_id: cq.id, text }), signal: AbortSignal.timeout(20_000) }).catch(() => {});
  }

  /** Inline keyboard for the review message; null when Telegram is not configured. Registers the PR/SHA the buttons stand for. */
  keyboard(pr: PR): object | null {
    if (!this.enabled) return null;
    try {
      const a = actionOf(pr), id = prActionId(a);
      this.inbox().saveAction(id, a);
      return { inline_keyboard: [[{ text: "✅ Mergear mesmo assim", callback_data: `pm:${id}` }, { text: "⏸ Segurar", callback_data: `ph:${id}` }]] };
    } catch (e: any) { this.log(`Telegram buttons unavailable: ${e?.message ?? e}`, "WARNING"); return null; }
  }

  /** True when the owner tapped "merge anyway" for exactly this head commit. */
  mergeApproved(pr: PR): boolean {
    if (!this.enabled) return false;
    try { return this.inbox().action(`ok:${prActionId(actionOf(pr))}`) !== null; } catch { return false; }
  }

  /** Read pending taps: hold labels are applied now, merge approvals are stored for the PR's next pass. */
  async collect(): Promise<void> {
    if (!this.enabled) return;
    await collectPauseTaps(this.creds, this.log, this.fetchFn);
    await collectBranchRestores(this.gh, this.creds, this.log, this.fetchFn);
    try {
      const inbox = this.inbox();
      if (!(await inbox.sync(this.creds.token!, this.fetchFn))) return;
      for (const cq of inbox.take("pm:", "ph:")) {
        const m = ID_RE.exec(cq.data);
        if (!m) continue;
        if (!callbackAuthorized(cq, this.creds.approverIds, this.creds.chatId)) { await this.answer(cq, "Sem permissão."); continue; }
        const action = inbox.action<Action>(m[2]!);
        if (!action) { await this.answer(cq, "Pedido expirado. Aguarde a próxima revisão."); continue; }
        if (m[1] === "m") {
          inbox.saveAction(`ok:${m[2]}`, action);
          await this.answer(cq, "Merge liberado para este commit. Roda na próxima rodada do PR Assistant.");
        } else {
          const [ok] = await this.gh.addLabelToPr({ base: { repo: { full_name: action.repo } }, number: action.number } as PR, HOLD_LABEL);
          await this.answer(cq, ok ? `PR segurado (rótulo ${HOLD_LABEL}).` : "Não consegui aplicar o rótulo.");
        }
      }
    } catch (e: any) { this.log(`Telegram PR actions unavailable: ${e?.message ?? e}`, "WARNING"); }
  }
  close() { this.store?.close(); this.store = null; }
}
