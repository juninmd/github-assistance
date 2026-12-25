/** Shared Telegram layout: one card shape (title, repo, PR link, details) and PT-BR labels for internal reason codes. */
import { TelegramNotifier } from "./telegram.ts";

export const esc = TelegramNotifier.escapeHtml;
export const SEP = "──────────────────────";
const REASON_LABELS: Record<string, string> = {
  rate_limited: "cota da API do GitHub esgotada (volta sozinho)", pr_too_young: "PR recente (aguardando idade mínima)", checks_pending: "checks ainda rodando (aguardando)", merge_block_label: "label de bloqueio (do-not-merge/wip)", untrusted_author: "autor não confiável", draft_pr: "PR em rascunho (draft)",
  has_conflicts: "conflito de merge", mergeable_unknown: "GitHub ainda calculando mergeabilidade", pipeline_failure: "pipeline falhou",
  pipeline_fix_attempted: "correção de pipeline enviada", pipeline_pending: "pipeline em andamento", pipeline_queued: "pipeline na fila",
  review_blocked: "revisão encontrou problema crítico", review_pending: "revisão ainda não executada (tenta na próxima rodada)",
  review_skipped: "PR do dependabot (revisão pulada)", review_unavailable: "revisão indisponível (sem aprovação não há merge)", review_not_approved: "sem aprovação explícita da revisão no SHA atual", sha_changed_after_review: "commit novo após a revisão (precisa revisar de novo)",
  simulation: "modo simulação", merge_failed: "merge falhou", mergeable_state_unknown: "estado de merge desconhecido", autonomy_mode: "autonomia do repo não permite merge",
  update_branch_failed: "falha ao atualizar branch", refresh_failed: "falha ao reler o PR", billing_blocked_credential_found: "credencial encontrada com CI bloqueado por billing",
  owner_hold: "segurado pelo dono (/hold)", owner_objection: "dono pediu para não mergear", owner_merge_credential_found: "credencial encontrada no /merge do dono",
  dependency_no_real_checks: "dependência sem CI real (só checks cosméticos)", dependency_checks_not_green: "dependência com checks não verdes",
  dependency_lane_unexpected_files: "PR de dependência mexe em arquivos de código", dependency_lane_credential_found: "credencial em PR de dependência",
  dependency_lane_unavailable: "não consegui ler os arquivos do PR de dependência", dependabot_rebase_requested: "pedido @dependabot rebase",
  pr_busy: "outro agente está mexendo neste PR", merge_conflict: "conflito de merge", local_checks_failed: "build/testes locais do bot falharam", local_checks_sha_mismatch: "commit mudou durante os checks locais",
  checks_forbidden: "bot sem permissão para ler os checks (GitHub App)", error: "erro inesperado",
};
export const reasonLabel = (reason: string): string => { const key = String(reason).split(/[:|]/)[0]!.trim(); return REASON_LABELS[key] ?? key.replace(/[_-]/g, " "); };
export const prButton = (pr: { html_url?: string }) => ({ inline_keyboard: [[{ text: "🔗 Ver PR no GitHub", url: pr.html_url ?? "" }]] });
export function card(icon: string, title: string, pr: any, details: string[] = []): string {
  const head = [`${icon} <b>${title}</b>`, SEP, `📦 <b>Repo:</b> <code>${esc(pr.base?.repo?.full_name ?? "unknown")}</code>`,
    `🔀 <b>PR:</b> <a href="${pr.html_url}">#${pr.number}</a> — ${esc(pr.title)}`];
  if (pr.head?.ref) head.push(`🌿 <b>Branch:</b> <code>${esc(pr.head.ref)}</code> ➔ <code>${esc(pr.base?.ref ?? "?")}</code>`);
  return [...head, ...details].join("\n");
}
