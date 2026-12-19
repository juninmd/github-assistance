/**
 * Owner approval for git history rewrites (irreversible): a Telegram button press or an owner `/aprovar` comment on
 * the approval issue. Fail-closed: any error means "not approved". The approval is bound to the exact set of findings.
 */
import { createHash } from "node:crypto";
import type { GithubClient } from "../../github/client.ts";
import { TelegramNotifier } from "../../notifications/telegram.ts";
import { callbackAuthorized, TelegramInbox } from "../../notifications/telegram-inbox.ts";
import { buildOriginMetadata } from "../core/utils.ts";
import { configuredBotLogin, DEFAULT_BOT_LOGIN } from "../pr_assistant/bot-identity.ts";

type Log = (m: string, level?: string) => void;
export const APPROVAL_LABEL = "secret-guard";
export const APPROVE_RE = /^\s*\/aprovar\b/i;
const CALLBACK_RE = /^sg:([0-9a-f]{10})$/;
const marker = (id: string) => `<!-- secret-guard:${id} -->`;
const telegramMarker = (id: string) => `<!-- secret-guard:approved-telegram:${id} -->`;
const esc = TelegramNotifier.escapeHtml;

export type Finding = Record<string, any>;
export type Approval = { approved: boolean; via: "github" | "telegram" | null; issue: number | null };

const findingKey = (f: Finding) => [f.rule_id ?? f.RuleID ?? "", f.file ?? "", f.line ?? "", f.commit ?? ""].join(":");
/** Same findings -> same id; any new or changed finding needs a new approval. */
export const approvalId = (repo: string, findings: Finding[]) =>
  createHash("sha256").update([repo, ...findings.map(findingKey).sort()].join("\n")).digest("hex").slice(0, 10);

/** Callback ids approved on Telegram since the last poll; only the owner's private chat (or listed user ids) count. */
export class TelegramApprovals {
  constructor(private token: string | null | undefined, private chatId: string | null | undefined, private approverIds: string[], private log: Log, private fetchFn: typeof fetch = fetch) {}

  private api(method: string, params: Record<string, unknown>) {
    return this.fetchFn(`https://api.telegram.org/bot${this.token}/${method}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(params), signal: AbortSignal.timeout(20_000) })
      .then((r) => r.json() as Promise<any>);
  }
  authorized(cq: any): boolean { return callbackAuthorized(cq, this.approverIds, this.chatId); }
  async poll(): Promise<Set<string>> {
    const ids = new Set<string>();
    if (!this.token || !this.chatId) return ids;
    const inbox = new TelegramInbox(); // shared with the other agents' buttons: take only the `sg:` ones
    try {
      if (!(await inbox.sync(this.token, this.fetchFn))) return ids;
      for (const cq of inbox.take("sg:")) {
        const m = CALLBACK_RE.exec(cq.data);
        if (!m) continue;
        const ok = this.authorized(cq);
        if (ok) ids.add(m[1]);
        await this.api("answerCallbackQuery", { callback_query_id: cq.id, text: ok ? "Aprovado. A remoção roda na próxima execução do secret-guard." : "Sem permissão para aprovar." }).catch(() => {});
      }
    } catch (e: any) { this.log(`Telegram approvals unavailable: ${e?.message ?? e}`, "WARNING"); }
    finally { inbox.close(); }
    return ids;
  }
}

const CONSENT = "Aprovar apaga **o arquivo inteiro** de todo o histórico git (`git-filter-repo --invert-paths`) e faz force-push de todos os branches e tags. Não tem volta.";

/** Public text: counts and rules only; file paths and lines go to the owner's private Telegram chat. */
function issueBody(id: string, findings: Finding[]): string {
  const rules = [...new Set(findings.map((f) => String(f.rule_id ?? f.RuleID ?? "?")))].map((r) => `\`${r}\``).join(", ");
  return [marker(id), "## 🔐 Remoção de segredo do histórico aguardando aprovação", "",
    `O secret-guard classificou ${findings.length} achado(s) como segredo real (regras: ${rules}). Os arquivos e linhas estão na mensagem privada do Telegram.`, "",
    CONSENT, "",
    "**Para aprovar:** comente `/aprovar` aqui (só o dono do repositório conta) ou toque em **Aprovar** na mensagem do Telegram.",
    "Sem aprovação nada é reescrito. Rotacione o segredo de qualquer forma: removê-lo do histórico não o invalida.", "",
    buildOriginMetadata("secret-guard", null)].join("\n");
}
const telegramList = (findings: Finding[]) => findings.slice(0, 15).map((f) => `  └ <code>${esc(String(f.file ?? "?"))}</code> linha ${f.line ?? 0} · ${esc(String(f.rule_id ?? f.RuleID ?? "?"))}`).join("\n");

export class ApprovalGate {
  constructor(private gh: GithubClient, private telegram: TelegramNotifier, private owner: string, private telegramApproved: Set<string>, private log: Log) {}

  private async openIssues(repo: string): Promise<any[]> {
    return (await this.gh.getOpenIssues(repo, 100)).filter((i) => (i.labels ?? []).some((l: any) => (typeof l === "string" ? l : l.name) === APPROVAL_LABEL));
  }
  private isOwner = (c: any) => (c.user?.login ?? "").toLowerCase() === this.owner.toLowerCase();
  /** Only this bot's own App login (or the owner, when the bot runs on the owner's PAT) can persist a Telegram approval. */
  private isSelfOrOwner = (c: any) => this.isOwner(c) || [configuredBotLogin(), DEFAULT_BOT_LOGIN].map((l) => l.toLowerCase()).includes((c.user?.login ?? "").toLowerCase());

  async check(repo: string, id: string): Promise<Approval> {
    try {
      const issue = (await this.openIssues(repo)).find((i) => (i.body ?? "").includes(marker(id)));
      if (this.telegramApproved.has(id)) {
        if (issue) await this.gh.post(`/repos/${repo}/issues/${issue.number}/comments`, { body: `${telegramMarker(id)}\n✅ Aprovado pelo dono via Telegram.\n\n${buildOriginMetadata("secret-guard", null)}` }).catch(() => {});
        return { approved: true, via: "telegram", issue: issue?.number ?? null };
      }
      if (!issue) return { approved: false, via: null, issue: null };
      const comments = await this.gh.getIssueComments(repo, issue.number);
      if (comments.some((c: any) => this.isOwner(c) && APPROVE_RE.test(c.body ?? ""))) return { approved: true, via: "github", issue: issue.number };
      // A Telegram approval persisted by this bot on an earlier run; any other account writing the marker is ignored.
      if (comments.some((c: any) => this.isSelfOrOwner(c) && (c.body ?? "").includes(telegramMarker(id)))) return { approved: true, via: "telegram", issue: issue.number };
      return { approved: false, via: null, issue: issue.number };
    } catch (e: any) { this.log(`Approval check failed for ${repo}: ${e?.message ?? e}`, "WARNING"); return { approved: false, via: null, issue: null }; }
  }

  /** Open (once per finding set) the approval issue and send the Telegram button. Older requests are superseded.
   *  Without an issue (issues disabled, API error) the button is still sent on every run, so a real secret is never silent. */
  async request(repo: string, id: string, findings: Finding[]): Promise<{ issue: number | null; created: boolean }> {
    if (["1", "true", "yes", "on"].includes((process.env.SIMULATION_MODE ?? "").trim().toLowerCase())) {
      this.log(`[SIMULATION] would open an approval issue and send the Telegram button for ${repo}`, "INFO");
      return { issue: null, created: false };
    }
    let issue: { number: number; html_url: string } | null = null;
    try {
      const open = await this.openIssues(repo), existing = open.find((i) => (i.body ?? "").includes(marker(id)));
      if (existing) return { issue: existing.number, created: false };
      const created: any = await this.gh.createIssue(repo, { title: "🔐 secret-guard: aprovar remoção de segredo do histórico", body: issueBody(id, findings), labels: [APPROVAL_LABEL] });
      issue = { number: created.number, html_url: created.html_url };
      for (const old of open) await this.close(repo, old.number, `Substituída por #${created.number} (achados mudaram).`);
    } catch (e: any) { this.log(`Could not open the approval issue for ${repo}: ${e?.message ?? e}`, "WARNING"); }
    const buttons: any[][] = [[{ text: "✅ Aprovar reescrita", callback_data: `sg:${id}` }]];
    if (issue) buttons.push([{ text: "🔗 Ver issue", url: issue.html_url }]);
    await this.telegram.sendMessage(
      `🔐 <b>SECRET GUARD — APROVAÇÃO NECESSÁRIA</b>\n──────────────────────\n📦 <code>${esc(repo)}</code>\n🔥 ${findings.length} segredo(s) real(is) no histórico:\n${telegramList(findings)}\n\n` +
      `Aprovar apaga <b>o arquivo inteiro</b> de todo o histórico e faz force-push de todos os branches e tags (irreversível). Nada acontece sem sua aprovação.`,
      "HTML", { inline_keyboard: buttons }).catch(() => false);
    return { issue: issue?.number ?? null, created: true };
  }

  async close(repo: string, issue: number, note: string): Promise<void> {
    try {
      await this.gh.post(`/repos/${repo}/issues/${issue}/comments`, { body: `${note}\n\n${buildOriginMetadata("secret-guard", null)}` });
      await this.gh.patch(`/repos/${repo}/issues/${issue}`, { state: "closed", state_reason: "completed" });
    } catch (e: any) { this.log(`Could not close approval issue #${issue} in ${repo}: ${e?.message ?? e}`, "WARNING"); }
  }
}
