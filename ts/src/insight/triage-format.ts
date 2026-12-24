/** Human-readable pt-BR report for `queue triage`. */
import type { TriageReport } from "./triage.ts";

export function formatAge(hours: number): string {
  if (!Number.isFinite(hours) || hours < 1) return "<1h";
  const total = Math.floor(hours), days = Math.floor(total / 24), rest = total % 24;
  if (!days) return `${rest}h`;
  return rest ? `${days}d ${rest}h` : `${days}d`;
}

export function formatTriage(r: TriageReport, top = 8): string {
  const when = new Date(r.generated_at * 1000).toISOString().slice(0, 16).replace("T", " ") + " UTC";
  const window = r.window_hours ? `últimas ${r.window_hours}h` : "todo o histórico";
  const lines = [
    `DIAGNÓSTICO DA FILA — ${when}`,
    "=".repeat(60),
    `Jobs: ${r.total_jobs} | Bloqueados: ${r.blocked_jobs} (${(r.blocked_rate * 100).toFixed(1)}%) | Janela: ${window}`,
    `Bloqueio mais antigo: ${formatAge(r.oldest_blocked_hours)}`,
  ];
  if (!r.clusters.length) {
    lines.push("", "Nenhum job bloqueado encontrado. Fila saudável.");
    return lines.join("\n");
  }
  const shown = r.clusters.slice(0, Math.max(1, top));
  lines.push("", `BLOQUEIOS RECORRENTES (${shown.length} de ${r.clusters.length})`, "-".repeat(60));
  shown.forEach((c, i) => {
    const more = c.repos.length > 3 ? ` +${c.repos.length - 3}` : "";
    const repos = c.repos.length ? ` | repos: ${c.repos.slice(0, 3).join(", ")}${more}` : "";
    lines.push(`[${i + 1}] ${c.count}x ${c.label} | mais antigo ${formatAge(c.oldest_hours)}${repos}`);
    lines.push(`    Erro: ${c.signature}`);
    lines.push(`    Ação: ${c.action}${c.retryable ? " (reprocessável)" : ""}`);
  });
  return lines.join("\n");
}
