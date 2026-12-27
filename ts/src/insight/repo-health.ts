/** Per-repository health card: joins signals that otherwise live in separate agents (AGENTS.md gate, README rubric, CI, stale PRs, queue). */
import { DEFAULT_MIN_SCORE, scoreReadme } from "../agents/readme_curator/scoring.ts";
import { mapLimit } from "../agents/core/utils.ts";
import { RepositoryAllowlist } from "../config/allowlist.ts";
import type { Settings } from "../config/settings.ts";
import { GithubClient } from "../github/client.ts";
import { ciHealth, type CiState } from "./ci-health.ts";
import { listJobs } from "../queue/read.ts";
import { JobStore } from "../queue/store.ts";

/** Safety cap on GitHub quota, far above today's portfolio; past it the least recently pushed repos are left out. */
export const MAX_REPOS = 200;
const CACHE_MS = 5 * 60_000, STALE_MS = 24 * 3_600_000;
export type { CiState } from "./ci-health.ts";
export type RepoHealth = {
  repo: string; agents_md: boolean | null; readme_score: number | null; readme_missing: string[];
  ci: CiState; ci_failing?: string[]; stale_prs: number; open_prs: number; blocked_jobs: number; problems: string[];
};

export type ProblemCode = "agents_md" | "readme" | "ci" | "blocked_jobs" | "stale_prs";
export type ProblemItem = { code: ProblemCode; label: string };

/** Which workflows to open, e.g. ": Validate, SAST"; empty for a snapshot saved before the names existed. */
const ciNames = (names: string[] = []) => (names.length ? `: ${names.slice(0, 3).join(", ")}${names.length > 3 ? ` e mais ${names.length - 3}` : ""}` : "");

/** Structured problems, in the order the owner should fix them; empty means healthy. */
export function problemItems(h: Omit<RepoHealth, "problems">): ProblemItem[] {
  const p: ProblemItem[] = [];
  if (h.agents_md === false) p.push({ code: "agents_md", label: "AGENTS.md ausente: o bot não aprova nem mescla PRs aqui" });
  if (h.readme_score !== null && h.readme_score < DEFAULT_MIN_SCORE) p.push({ code: "readme", label: `README com nota ${h.readme_score}/100 (mínimo ${DEFAULT_MIN_SCORE})` });
  if (h.ci === "failing") p.push({ code: "ci", label: `CI com falha na branch principal${ciNames(h.ci_failing)}` });
  if (h.blocked_jobs) p.push({ code: "blocked_jobs", label: `${h.blocked_jobs} PR(s) bloqueados na fila` });
  if (h.stale_prs) p.push({ code: "stale_prs", label: `${h.stale_prs} PR(s) sem atualização há mais de 24 h` });
  return p;
}

/** Plain-language reasons, in the order the owner should fix them; empty means healthy. */
export function problemsOf(h: Omit<RepoHealth, "problems">): string[] {
  return problemItems(h).map((p) => p.label);
}

/** `undefined` = the call failed (unknown); `null`/`false` are real answers (no README, no AGENTS.md). */
const attempt = async <T>(fn: () => Promise<T>): Promise<T | undefined> => { try { return await fn(); } catch { return undefined; } };
let cache: { key: string; at: number; value: RepoHealth[] } | null = null;
let inflight: { key: string; value: Promise<RepoHealth[]> } | null = null;
type Score = ReturnType<typeof scoreReadme>;
type Files = { pushedAt: string; agents: boolean; score: Score };
/** AGENTS.md and README only change with a push, so an unchanged `pushed_at` reuses them instead of spending two calls per repo. */
const files = new Map<string, Files>();
export const clearRepoHealthCache = () => { cache = null; inflight = null; files.clear(); };

export async function repoHealth(s: Settings, gh?: GithubClient, now = Date.now()): Promise<RepoHealth[]> {
  const key = s.githubOwner.toLowerCase();
  if (cache && cache.key === key && now - cache.at < CACHE_MS) return cache.value;
  // Two dashboard tabs on a cold cache share one sweep of the portfolio.
  if (inflight?.key === key) return inflight.value;
  const run = { key, value: collect(s, gh ?? new GithubClient(s.githubToken), key, now) };
  inflight = run;
  try { return await run.value; } finally { if (inflight === run) inflight = null; }
}

async function filesOf(client: GithubClient, repo: string, pushedAt: string): Promise<{ agents?: boolean; score?: Score }> {
  const hit = files.get(repo);
  if (pushedAt && hit?.pushedAt === pushedAt) return hit;
  const [agents, readme] = await Promise.all([attempt(() => client.pathExists(repo, "AGENTS.md")), attempt(() => client.getReadme(repo))]);
  const score = readme === undefined ? undefined : scoreReadme(readme?.content);
  if (pushedAt && agents !== undefined && score) files.set(repo, { pushedAt, agents, score });
  return { agents, score };
}

async function collect(s: Settings, client: GithubClient, owner: string, now: number): Promise<RepoHealth[]> {
  const listed = await client.getUserRepos({ limit: null });
  // Keyed in lower case: the allowlist file is normalized, GitHub keeps the original casing.
  const names = new Map<string, { name: string; pushedAt: string; branch: string }>();
  for (const r of listed) if (r.owner?.login?.toLowerCase() === owner && !r.archived && !r.fork) names.set(r.full_name.toLowerCase(), { name: r.full_name, pushedAt: String(r.pushed_at ?? ""), branch: String(r.default_branch ?? "") });
  const archived = new Set(listed.filter((r) => r.archived).map((r) => r.full_name.toLowerCase()));
  for (const r of new RepositoryAllowlist(s.repositoryAllowlistPath, true).listRepositories()) if (r.startsWith(`${owner}/`) && !names.has(r) && !archived.has(r)) names.set(r, { name: r, pushedAt: "", branch: "" });
  const repos = [...names.values()].sort((a, b) => b.pushedAt.localeCompare(a.pushedAt) || a.name.localeCompare(b.name)).slice(0, MAX_REPOS);

  const open = (await client.searchPrs(`is:pr is:open archived:false user:${s.githubOwner}`)) as any[];
  const prs = new Map<string, { open: number; stale: number }>();
  for (const it of open) {
    const repo = String(it.repository_url ?? "").replace(/.*repos\//, "").toLowerCase();
    const c = prs.get(repo) ?? { open: 0, stale: 0 };
    c.open++; if (now - Date.parse(it.updated_at) > STALE_MS) c.stale++;
    prs.set(repo, c);
  }
  new JobStore(s.webhookDatabasePath).initialize();
  const blocked = new Map<string, number>();
  for (const j of listJobs(s.webhookDatabasePath, { kind: "pr", limit: 1000 })) if ((j.status === "blocked" || j.status === "failed") && j.repo) blocked.set(j.repo.toLowerCase(), (blocked.get(j.repo.toLowerCase()) ?? 0) + 1);

  const value = await mapLimit(repos, 4, async ({ name: repo, pushedAt, branch }): Promise<RepoHealth> => {
    const [{ agents, score }, ci] = await Promise.all([
      filesOf(client, repo, pushedAt), attempt(async () => ciHealth(client, repo, branch || (await client.getRepo(repo)).default_branch)),
    ]);
    const c = prs.get(repo.toLowerCase());
    const base = {
      repo, agents_md: agents ?? null, readme_score: score ? score.score : null, readme_missing: score?.missing ?? [],
      ci: ci?.state ?? "unknown" as CiState, ci_failing: ci?.failing ?? [], stale_prs: c?.stale ?? 0, open_prs: c?.open ?? 0, blocked_jobs: blocked.get(repo.toLowerCase()) ?? 0,
    };
    return { ...base, problems: problemsOf(base) };
  });
  value.sort((a, b) => b.problems.length - a.problems.length || a.repo.localeCompare(b.repo));
  cache = { key: owner, at: now, value };
  return value;
}
