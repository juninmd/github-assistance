/** CI state of one repository: the newest run with a verdict of each workflow on the default branch, however old it is. */
import { refusedByBilling } from "../agents/pr_assistant/pipeline.ts";
import type { GithubClient } from "../github/client.ts";

export type CiState = "ok" | "failing" | "none" | "unknown";
type Run = Record<string, any>;
/** `failing` holds the workflow names; `runs`, the run that decided each of them. */
export type CiHealth = { state: CiState; failing: string[]; runs: Run[] };

const FAILED = new Set(["failure", "timed_out", "startup_failure"]);
/** Cancelled, skipped, neutral... say nothing about the code: the run before them still decides. */
const hasVerdict = (r: Run) => r.conclusion === "success" || FAILED.has(r.conclusion);
/** A fork's branch can share the default branch's name, and Dependabot's own update jobs are not CI. */
const isCi = (r: Run) => !String(r.event).startsWith("pull_request") && !isDependabot(r.path);
const isDependabot = (path: unknown) => String(path).startsWith("dynamic/dependabot/");
const PAGE = 100, HIDDEN_PAGE = 15;
/** How many billing-refused runs in a row are looked past before giving up on a workflow. */
const MAX_REFUSED = 3;
const DIR = ".github/workflows";
const verdicts = (runs: Run[]) => runs.filter((r) => isCi(r) && hasVerdict(r)).sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));

/** Any failed lookup throws, so the caller reports "unknown" instead of a guess. */
export async function ciHealth(gh: GithubClient, repo: string, branch: string): Promise<CiHealth> {
  const query = { status: "completed", branch, limit: PAGE };
  const page = await gh.getWorkflowRuns(repo, query);
  const seen = page.some(isCi), full = page.length >= PAGE;
  const byWorkflow = new Map<number, Run[]>();
  for (const r of verdicts(page)) (byWorkflow.get(r.workflow_id) ?? byWorkflow.set(r.workflow_id, []).get(r.workflow_id)!).push(r);
  let undecided = false;
  if (full || [...byWorkflow.values()].some((runs) => FAILED.has(runs[0]!.conclusion))) {
    // GitHub keeps listing a deleted workflow as active, and nobody can turn green one that is gone or switched off.
    const [files, workflows] = await Promise.all([gh.listContents(repo, DIR), gh.getWorkflows(repo)]);
    const paths = new Set((files ?? []).map((f) => f.path));
    const live = new Map(workflows.filter((w) => w.state === "active" && (paths.has(w.path) || !String(w.path).startsWith(`${DIR}/`))).map((w) => [w.id, w]));
    for (const id of byWorkflow.keys()) if (!live.has(id)) byWorkflow.delete(id);
    // A chatty workflow (one run per comment) can push the others out of the page: ask for those by name.
    const hidden = full ? [...live.values()].filter((w) => !byWorkflow.has(w.id) && !isDependabot(w.path)) : [];
    for (const [i, runs] of (await Promise.all(hidden.map((w) => gh.getWorkflowRuns(repo, { ...query, workflow: w.id, limit: HIDDEN_PAGE })))).entries()) {
      const found = verdicts(runs);
      if (!found.length && runs.length >= HIDDEN_PAGE) undecided = true;
      if (found.length) byWorkflow.set(hidden[i]!.id, found);
    }
  }
  const checks = new Map<string, Promise<Run[]>>(); // workflows of one push share the commit
  const checksOf = (sha: string) => checks.get(sha) ?? checks.set(sha, gh.getCheckRuns(repo, sha)).get(sha)!;
  /** Newest run that really ran; null when billing refused the recent ones, so there is nothing to judge. */
  const decisive = async (runs: Run[]): Promise<Run | null> => {
    for (const r of runs.slice(0, MAX_REFUSED)) {
      if (!FAILED.has(r.conclusion)) return r;
      const own = (await checksOf(r.head_sha)).filter((c) => c.check_suite?.id === r.check_suite_id);
      if (!(await refusedByBilling(gh, repo, own))) return r;
    }
    return null;
  };
  const last = await Promise.all([...byWorkflow.values()].map(decisive));
  const runs = last.filter((r): r is Run => !!r && FAILED.has(r.conclusion)).map((r) => ({ ...r, name: String(r.name || r.path).replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 60) } as Run))
    .sort((a, b) => a.name.localeCompare(b.name));
  if (runs.length) return { state: "failing", failing: runs.map((r) => r.name), runs };
  if (!last.length) return { state: seen || undecided ? "unknown" : "none", failing: [], runs };
  return { state: undecided || last.includes(null) ? "unknown" : "ok", failing: [], runs };
}
