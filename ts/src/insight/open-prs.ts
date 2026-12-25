/** Open PR board: one search call plus the durable queue; the full reason stays on-demand in `explainPr`. */
import { mergeBlockLabel } from "../agents/pr_assistant/merge-block.ts";
import type { Settings } from "../config/settings.ts";
import { GithubClient } from "../github/client.ts";
import { listJobs } from "../queue/read.ts";
import { JobStore } from "../queue/store.ts";

export type PrGroup = "hold" | "blocked" | "draft" | "running" | "waiting";
export const MAX_BOARD_PRS = 100;

type Job = { status: string; decision: string | null; last_error: string | null; updated_at: number };

export function groupFor(item: { draft?: boolean; labels?: any[] }, job: Job | undefined): PrGroup {
  if (mergeBlockLabel(item as any)) return "hold";
  if (job && (job.status === "blocked" || job.status === "failed")) return "blocked";
  if (item.draft) return "draft";
  if (job && (job.status === "pending" || job.status === "running")) return "running";
  return "waiting";
}

export async function openPrBoard(s: Settings, limit = 50, gh?: GithubClient) {
  const client = gh ?? new GithubClient(s.githubToken);
  const cap = Math.min(limit, MAX_BOARD_PRS);
  // Most recently updated first, so the cap drops the stale PRs and one search page is usually enough.
  const items = (await client.searchPrs(`is:pr is:open archived:false user:${s.githubOwner}`, { sort: "updated", order: "desc", limit: cap })).slice(0, cap);
  new JobStore(s.webhookDatabasePath).initialize();
  const jobs = new Map(listJobs(s.webhookDatabasePath, { kind: "pr", limit: 1000 }).map((j) => [j.key, j]));
  return items.map((it) => {
    const repo = String(it.repository_url ?? "").replace(/.*repos\//, "");
    const ref = `${repo}#${it.number}`, job = jobs.get(ref);
    return {
      pr_ref: ref, repo, number: it.number, title: it.title, url: it.html_url, draft: !!it.draft,
      labels: (it.labels ?? []).map((l: any) => (typeof l === "string" ? l : l?.name)).filter(Boolean),
      updated_at: it.updated_at, group: groupFor(it, job),
      job: job ? { status: job.status, decision: job.decision, last_error: job.last_error, updated_at: job.updated_at } : null,
    };
  });
}
