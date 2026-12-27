/** Portfolio health report built on `repoHealth`: prioritized issue counts, readable text and offline snapshots. */
import { problemsOf, problemItems, type CiState, type ProblemCode, type RepoHealth } from "./repo-health.ts";

const PRIORITY_LABEL: Record<ProblemCode, string> = {
  agents_md: "AGENTS.md ausente",
  readme: "README abaixo da nota mínima",
  ci: "CI com falha na branch principal",
  blocked_jobs: "PRs bloqueados na fila",
  stale_prs: "PRs sem atualização há mais de 24 h",
};
const ORDER: ProblemCode[] = ["agents_md", "readme", "ci", "blocked_jobs", "stale_prs"];

export type HealthReport = {
  generated_at: string;
  total: number;
  healthy: number;
  unhealthy: number;
  problems_total: number;
  priorities: { code: ProblemCode; label: string; repos: number }[];
  repos: RepoHealth[];
};

export function buildHealthReport(repos: RepoHealth[], now = Date.now()): HealthReport {
  const sorted = [...repos].sort((a, b) => b.problems.length - a.problems.length || a.repo.localeCompare(b.repo));
  const counts = new Map<ProblemCode, number>();
  for (const r of sorted) for (const p of problemItems(r)) counts.set(p.code, (counts.get(p.code) ?? 0) + 1);
  const priorities = ORDER.filter((c) => counts.has(c)).map((code) => ({ code, label: PRIORITY_LABEL[code], repos: counts.get(code)! }));
  return {
    generated_at: new Date(now).toISOString(), total: sorted.length,
    healthy: sorted.filter((r) => r.problems.length === 0).length,
    unhealthy: sorted.filter((r) => r.problems.length > 0).length,
    problems_total: sorted.reduce((n, r) => n + r.problems.length, 0), priorities, repos: sorted,
  };
}

export function formatHealthReport(report: HealthReport): string {
  if (!report.total) return "SAÚDE DO PORTFÓLIO\nNenhum repositório encontrado.";
  const lines = [
    `SAÚDE DO PORTFÓLIO — ${report.total} repositório(s)`,
    `Saudáveis: ${report.healthy} | Com problemas: ${report.unhealthy} | Problemas: ${report.problems_total}`,
  ];
  if (report.priorities.length) {
    lines.push("", "Prioridades:");
    report.priorities.forEach((p, i) => lines.push(`  ${i + 1}. ${p.label} — ${p.repos} repo(s)`));
  }
  lines.push("", "Repositórios:");
  report.repos.forEach((r, i) => {
    const clean = (t: string) => t.replace(/[\u0000-\u001f\u007f]/g, "");
    const name = clean(r.repo);
    if (!r.problems.length) { lines.push(`  ${i + 1}. ${name} — saudável`); return; }
    lines.push(`  ${i + 1}. ${name} — ${r.problems.length} problema(s)`);
    for (const p of r.problems) lines.push(`     • ${clean(p)}`);
  });
  return lines.join("\n");
}

const CI_STATES = new Set<CiState>(["ok", "failing", "none", "unknown"]);
const isInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;

function parseRepo(value: unknown, index: number): RepoHealth {
  const at = `repos[${index}]`;
  if (!value || typeof value !== "object") throw new Error(`${at} must be an object`);
  const r = value as Record<string, unknown>;
  if (typeof r.repo !== "string" || !r.repo.trim() || r.repo.length > 300) throw new Error(`${at}.repo must be a non-empty string`);
  if (!(r.agents_md === null || typeof r.agents_md === "boolean")) throw new Error(`${at}.agents_md must be boolean or null`);
  if (!(r.readme_score === null || (typeof r.readme_score === "number" && Number.isFinite(r.readme_score)))) throw new Error(`${at}.readme_score must be a number or null`);
  if (!CI_STATES.has(r.ci as CiState)) throw new Error(`${at}.ci must be one of: ${[...CI_STATES].join(", ")}`);
  for (const k of ["stale_prs", "open_prs", "blocked_jobs"] as const) if (!isInt(r[k])) throw new Error(`${at}.${k} must be a non-negative integer`);
  const missing = r.readme_missing ?? [];
  if (!Array.isArray(missing) || !missing.every((m) => typeof m === "string")) throw new Error(`${at}.readme_missing must be an array of strings`);
  const failing = r.ci_failing ?? [];
  if (!Array.isArray(failing) || !failing.every((m) => typeof m === "string")) throw new Error(`${at}.ci_failing must be an array of strings`);
  const base = {
    repo: r.repo.trim(), agents_md: r.agents_md as boolean | null, readme_score: r.readme_score as number | null,
    readme_missing: missing as string[], ci: r.ci as CiState, ci_failing: failing as string[], stale_prs: r.stale_prs as number,
    open_prs: r.open_prs as number, blocked_jobs: r.blocked_jobs as number,
  };
  return { ...base, problems: problemsOf(base) };
}

/** Accepts an array or the `{ repos: [...] }` produced by `pr-insight health --json`. */
export function parseHealthSnapshot(text: string): RepoHealth[] {
  let data: unknown;
  try { data = JSON.parse(text); } catch { throw new Error("snapshot is not valid JSON"); }
  const list = Array.isArray(data) ? data : data && typeof data === "object" && Array.isArray((data as any).repos) ? (data as any).repos : null;
  if (!list) throw new Error("snapshot must be a repo array or { repos: [...] }");
  return list.map(parseRepo);
}
