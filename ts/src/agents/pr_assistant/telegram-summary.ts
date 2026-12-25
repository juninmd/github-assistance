/** Telegram summary builder for PR Assistant results. */
import type { TelegramNotifier } from "../../notifications/telegram.ts";
import { esc, reasonLabel } from "../../notifications/telegram-format.ts";

type Item = Record<string, any>;
function section(items: Item[], icon: string, title: string, max = 5, extra: string[] = []): string[] {
  if (!items.length) return [];
  const lines = [`\n${icon} <b>${title}</b> (<code>${items.length}</code>)`];
  for (const it of items.slice(0, max)) {
    const repo = it.repository ?? "", n = it.pr ?? "?";
    const parts = [`${esc(repo)}#${n}`];
    for (const f of extra) if (it[f]) parts.push(`<b>${esc(it[f])}</b>`);
    parts.push(`<i>${esc(it.title ?? "")}</i>`);
    lines.push(`  └ <a href="https://github.com/${repo}/pull/${n}">${parts.join(" — ")}</a>`);
  }
  if (items.length > max) lines.push(`  └ <i>+ ${items.length - max} outros...</i>`);
  return lines;
}
function blockedSection(blocked: Item[]): string[] {
  if (!blocked.length) return [];
  const lines = [`\n🛑 <b>Bloqueados</b> (<code>${blocked.length}</code>)`];
  for (const it of blocked.slice(0, 5)) lines.push(`  └ <a href="https://github.com/${it.repository ?? ""}/pull/${it.pr ?? "?"}">${esc(it.repository ?? "")}#${it.pr ?? "?"}</a> — <i>${esc(reasonLabel(String(it.reason ?? "")))}</i>`);
  if (blocked.length > 5) lines.push(`  └ <i>+ ${blocked.length - 5} outros...</i>`);
  return lines;
}
function skippedSection(skipped: Item[]): string[] {
  if (!skipped.length) return [];
  const lines = [`\n⏭️ <b>Pulos / Pendentes</b> (<code>${skipped.length}</code>)`];
  const byReason = new Map<string, Item[]>();
  for (const it of skipped) { const r = it.reason ?? "unknown"; byReason.set(r, [...(byReason.get(r) ?? []), it]); }
  for (const [reason, items] of byReason) {
    lines.push(`  🔹 <b>${esc(reasonLabel(reason))}</b> (<code>${items.length}</code>):`);
    for (const it of items.slice(0, 3)) lines.push(`    └ <a href="https://github.com/${it.repository ?? ""}/pull/${it.pr ?? "?"}">${esc(it.repository ?? "")}#${it.pr ?? "?"}</a>`);
    if (items.length > 3) lines.push(`    └ <i>+ ${items.length - 3} outros...</i>`);
  }
  return lines;
}
export async function buildAndSendSummary(results: Record<string, Item[]>, tg: Pick<TelegramNotifier, "sendMessage">, owner: string): Promise<void> {
  const merged = results.merged ?? [], blocked = results.blocked ?? [], failures = results.pipeline_failures ?? [], skipped = results.skipped ?? [];
  const total = merged.length + blocked.length + failures.length + skipped.length;
  if (!total) return;
  const lines = ["📦 <b>PR ASSISTANT SUMMARY</b>", `👤 <b>Owner:</b> <code>${esc(owner)}</code>`, "──────────────────────",
    ...section(merged, "✅", "Merged", 10), ...blockedSection(blocked), ...section(failures, "❌", "Falhas de Pipeline", 5, ["state"]),
    ...skippedSection(skipped), "\n──────────────────────", `📊 <b>Total Processado:</b> <code>${total}</code>`];
  await tg.sendMessage(lines.join("\n"), "HTML");
}
/** The App cannot read CI on private repos, so none of their PRs can merge. The text is constant so the Telegram gate dedupes it. */
export async function alertChecksForbidden(results: Record<string, any>, tg: Pick<TelegramNotifier, "sendMessage">): Promise<void> {
  if (!(results.blocked ?? []).some((b: Item) => String(b.reason ?? "").split("|").includes("checks_forbidden"))) return;
  await tg.sendMessage("🔑 <b>PR ASSISTANT — SEM PERMISSÃO PARA LER A CI</b>\nO GitHub App recebe 403 ao ler os checks dos repositórios privados, então nenhum PR deles é mergeado.\nLibere <b>Checks: Read</b> e <b>Commit statuses: Read and write</b> no App e aceite a nova permissão na instalação.", "HTML", undefined, "attention");
}
/** Constant text, so the Telegram gate sends it once per window instead of once per round. */
export async function alertRateLimited(tg: Pick<TelegramNotifier, "sendMessage">): Promise<void> {
  await tg.sendMessage("⏳ <b>PR ASSISTANT — COTA DO GITHUB ESGOTADA</b>\nO bot usou toda a cota de chamadas da API nesta janela. Os PRs restantes ficam para depois do reset, que acontece em até 1 hora. Nenhuma ação é necessária.", "HTML", undefined, "attention");
}
