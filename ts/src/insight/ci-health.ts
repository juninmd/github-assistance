/** CI state of one repository: the newest run with a verdict of each workflow on the default branch, however old it is. */
import { refusedByBilling } from "../agents/pr_assistant/pipeline.ts";
import type { GithubClient } from "../github/client.ts";

export type CiState = "ok" | "failing" | "none" | "unknown";
export type CiHealth = { state: CiState; failing: string[] };
type Run = Record<string, any>;

const FAILED = new Set(["failure", "timed_out", "startup_failure"]);
/** Cancelled, skipped, neutral... say nothing about the code: the run before them still decides. */
const hasVerdict = (r: Run) => r.conclusion === "success" || FAILED.has(r.conclusion);
/** A fork's branch can share the default branch's name, and Dependabot's own update jobs are not CI. */
const isCi = (r: Run) => !String(r.event).startsWith("pull_request") && !String(r.path).startsWith("dynamic/dependabot/");
/** How many billing-refused runs in a row are looked past before giving up on a workflow (one lookup each). */
const MAX_REFUSED = 3;
const DIR = ".github/workflows";

/** Newest run that really ran; null when billing refused every recent one, so there is nothing to judge. */
async function verdictOf(gh: GithubClient, repo: string, runs: Run[]): Promise<Run | null> {
  let checks: Run[] | null = null, sha = "";
  for (const r of runs.slice(0, MAX_REFUSED)) {
    if (!FAILED.has(r.conclusion)) return r;
    if (!checks || sha !== r.head_sha) { checks = await gh.getCheckRuns(repo, r.head_sha).catch(() => []); sha = r.head_sha; }
    if (!(await refusedByBilling(gh, repo, checks.filter((c) => c.check_suite?.id === r.check_suite_id)))) return r;
  }
  return null;
}

export async function ciHealth(gh: GithubClient, repo: string, branch: string): Promise<CiHealth> {
  const all = (await gh.getWorkflowRuns(repo, { status: "completed", branch, limit: 100 })).filter(isCi);
  if (!all.length) return { state: "none", failing: [] };
  const byWorkflow = new Map<number, Run[]>();
  for (const r of all.filter(hasVerdict).sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)))
    (byWorkflow.get(r.workflow_id) ?? byWorkflow.set(r.workflow_id, []).get(r.workflow_id)!).push(r);
  const suspects = [...byWorkflow.values()].filter((runs) => FAILED.has(runs[0]!.conclusion));
  let judged = byWorkflow.size - suspects.length;
  const failing: string[] = [];
  if (suspects.length) {
    // GitHub keeps listing a deleted workflow as active, and nobody can turn green one that is gone or switched off.
    const [files, workflows] = await Promise.all([gh.listContents(repo, DIR), gh.getWorkflows(repo)]);
    const paths = new Set((files ?? []).map((f) => f.path)), off = new Set(workflows.filter((w) => w.state !== "active").map((w) => w.id));
    for (const runs of suspects) {
      const { path, workflow_id } = runs[0]!;
      if (off.has(workflow_id) || (String(path).startsWith(`${DIR}/`) && !paths.has(path))) continue;
      const run = await verdictOf(gh, repo, runs);
      if (!run) continue;
      judged++;
      if (FAILED.has(run.conclusion)) failing.push(String(run.name || path).replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 60));
    }
  }
  return { state: failing.length ? "failing" : judged ? "ok" : "unknown", failing };
}
