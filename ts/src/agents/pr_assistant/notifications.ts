/** Comment/Telegram notification helpers for the PR Assistant (best-effort: never break the merge workflow). */
import type { GithubClient, PR } from "../../github/client.ts";
import { TelegramNotifier } from "../../notifications/telegram.ts";
import { buildOriginMetadata } from "../core/utils.ts";

const ORIGIN = buildOriginMetadata("pr_assistant", null);
const esc = TelegramNotifier.escapeHtml;
type Tg = Pick<TelegramNotifier, "sendMessage">;
const appendOrigin = (body: string) => `${body}\n\n${ORIGIN}`;
const SEP = "──────────────────────────────";
async function toGithub(gh: GithubClient, pr: PR, body: string) { try { await gh.commentOnPr(pr, body); } catch { /* logged upstream */ } }
async function toTelegram(tg: Tg, text: string) { try { await tg.sendMessage(text, "HTML"); } catch { /* best-effort */ } }
async function hasMarker(gh: GithubClient, pr: PR, marker: string, comments?: any[] | null): Promise<boolean | null> {
  try { return (comments ?? (await gh.getIssueComments(pr.base.repo.full_name, pr.number))).some((c) => (c.body ?? "").includes(marker)); }
  catch { return null; }
}
const prLine = (pr: PR) => `🔀 <b>PR:</b> <a href="${pr.html_url}">#${pr.number}</a> — <b>${esc(pr.title)}</b>`;
const branches = (pr: PR) => `🌿 <b>Branch:</b> <code>${esc(pr.head?.ref ?? "unknown")}</code> ➔ <code>${esc(pr.base?.ref ?? "unknown")}</code>`;

export async function notifyConflicts(gh: GithubClient, tg: Tg, pr: PR, comments?: any[] | null) {
  if ((await hasMarker(gh, pr, "⚠️ **Conflitos de Merge Detectados**", comments)) === true) return; // a read failure still posts
  await toGithub(gh, pr, appendOrigin("⚠️ **Conflitos de Merge Detectados**\n\nEste PR tem conflitos de merge. Resolva manualmente antes do merge."));
  await toTelegram(tg, `🚨 <b>CONFLITO DE MERGE DETECTADO</b> 🚨\n⚠️ <i>Atenção necessária</i>\n${SEP}\n📁 <b>Repositório:</b> <code>${esc(pr.base.repo.full_name)}</code>\n${branches(pr)}\n${prLine(pr)}\n` +
    `👤 <b>Autor:</b> <code>${esc(pr.user?.login ?? "unknown")}</code>\n${SEP}\n❌ Conflitos de merge exigem resolução manual.`);
}
export async function notifyMergeFailed(gh: GithubClient, tg: Tg, pr: PR, error: string, comments?: any[] | null) {
  if ((await hasMarker(gh, pr, "<!-- merge-failed -->", comments)) === true) return; // a read failure still reports
  await toGithub(gh, pr, appendOrigin("<!-- merge-failed -->\n❌ **Merge falhou**\n\nTentei realizar o merge deste PR mas ocorreu um erro:\n\n```\n" + error +
    "\n```\n\nPor favor, verifique as permissões do repositório ou se há proteções de branch que impedem o merge automático."));
  await toTelegram(tg, `💥 <b>FALHA AO REALIZAR MERGE</b> 💥\n${SEP}\n📁 <b>Repositório:</b> <code>${esc(pr.base.repo.full_name)}</code>\n${branches(pr)}\n${prLine(pr)}\n${SEP}\n🛑 <b>Erro reportado:</b>\n<pre>${esc(error.slice(0, 400))}</pre>`);
}
export async function notifyPipelinePending(gh: GithubClient, tg: Tg, pr: PR, state: string, comments?: any[] | null) {
  if ((await hasMarker(gh, pr, "<!-- pipeline-pending -->", comments)) !== false) return;
  await toGithub(gh, pr, appendOrigin(`<!-- pipeline-pending -->\n⏳ **Aguardando pipeline**\n\nO pipeline de CI/CD está com estado \`${state}\`. O merge será realizado automaticamente assim que todas as verificações passarem.`));
  await toTelegram(tg, `⏳ <b>AGUARDANDO PIPELINE</b> ⏳\n${SEP}\n📁 <b>Repositório:</b> <code>${esc(pr.base.repo.full_name)}</code>\n${branches(pr)}\n${prLine(pr)}\n${SEP}\n⚙️ <b>Status da CI:</b> <code>${esc(state)}</code>\nO merge ocorrerá automaticamente após a conclusão com sucesso do workflow.`);
}
export async function notifyMerged(gh: GithubClient, pr: PR, comments?: any[] | null) {
  if ((await hasMarker(gh, pr, "<!-- pr-merged -->", comments)) === true) return; // Python: a read failure still posts
  await toGithub(gh, pr, appendOrigin("<!-- pr-merged -->\n🎉 **Pull Request mesclado com sucesso!**\n\nO merge deste PR foi realizado automaticamente após a validação de todas as políticas e checks de CI/CD."));
}
export async function notifyReview(tg: Tg, pr: PR, v: { verdict: string; summary: string; findings: { severity: string }[] }, buttons: object | null = null) {
  const ok = v.verdict === "APPROVE", n = (sev: string[]) => v.findings.filter((f) => sev.includes(f.severity)).length;
  const lines = [ok ? "✅ <b>REVISÃO APROVADA</b>" : "❌ <b>REVISÃO: MUDANÇAS SUGERIDAS</b>", SEP, `📁 <b>Repositório:</b> <code>${esc(pr.base.repo.full_name)}</code>`, prLine(pr),
    `🔎 <b>Achados:</b> 🔴 ${n(["error", "critical"])} · 🟠 ${n(["warn", "warning"])} · 🟡 ${n(["nit", "info"])}`];
  if (v.summary) lines.push(`📝 <i>${esc(v.summary.split(" | ")[0]!.slice(0, 250))}</i>`);
  try { await tg.sendMessage(lines.join("\n"), "HTML", buttons ?? undefined); } catch { /* best-effort */ }
}
