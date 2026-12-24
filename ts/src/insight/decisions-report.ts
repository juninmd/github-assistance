/** Read-only audit of merge decisions for `pr-insight decisions`, built on the durable MergeDecisions store. */
import type { DecisionRow, MergeDecisions, MergeKind } from "./decisions.ts";

export const DECISIONS_MAX_HOURS = 720;
export const DECISIONS_MAX_LIMIT = 200;
export const DECISION_LABELS: Record<MergeKind, string> = {
  merged: "mergeadas",
  waived: "revisão dispensada",
  billing_blocked: "billing bloqueado",
};

export type DecisionsReport = {
  generated_at: number;
  window_hours: number;
  kind: MergeKind | null;
  counts: Record<MergeKind, number>;
  total: number;
  decisions: DecisionRow[];
};

type DecisionsSource = Pick<MergeDecisions, "counts" | "recent">;

export function buildDecisionsReport(
  store: DecisionsSource,
  o: { hours: number; kind?: MergeKind | null; limit?: number; now?: number },
): DecisionsReport {
  const now = o.now ?? Date.now();
  const kind = o.kind ?? null;
  const limit = Math.min(DECISIONS_MAX_LIMIT, Math.max(1, Math.trunc(o.limit ?? 50) || 50));
  const counts = store.counts(o.hours, now);
  const decisions = store.recent(limit, kind ?? undefined, now - o.hours * 3_600_000);
  const total = counts.merged + counts.waived + counts.billing_blocked;
  return { generated_at: now, window_hours: o.hours, kind, counts, total, decisions };
}

const when = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace("T", " ") + " UTC";
const clean = (value: string | null) => {
  const s = (value ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return s ? s.slice(0, 140) : "-";
};

export function formatDecisionsReport(r: DecisionsReport): string {
  const c = r.counts;
  const lines = [
    `DECISÕES DE MERGE — ${when(r.generated_at)}`,
    "=".repeat(60),
    `Janela: últimas ${r.window_hours}h | Total: ${r.total} | Mergeadas: ${c.merged} | Revisão dispensada: ${c.waived} | Billing: ${c.billing_blocked}`,
  ];
  if (r.kind) lines.push(`Filtro: ${DECISION_LABELS[r.kind]} (${r.decisions.length} de ${c[r.kind]})`);
  if (!r.decisions.length) {
    lines.push("", r.kind ? `Nenhuma decisão de ${DECISION_LABELS[r.kind]} na janela.` : "Nenhuma decisão registrada na janela.");
    return lines.join("\n");
  }
  lines.push("", `ÚLTIMAS DECISÕES (${r.decisions.length})`, "-".repeat(60));
  for (const d of r.decisions) {
    const sha = d.sha ? `  sha=${d.sha.slice(0, 7)}` : "";
    lines.push(`${when(d.ts)}  [${DECISION_LABELS[d.kind]}]  ${d.pr_ref ?? "(sem PR)"}${sha}`);
    lines.push(`    Motivo: ${clean(d.reason)}`);
  }
  return lines.join("\n");
}
