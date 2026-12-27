/**
 * Pipeline status evaluation for the current PR head SHA. Failing, pending, unknown, cancelled and absent evidence never
 * count as success; no check-name exemption. GitHub Actions billing refusals (job never started) count as passed.
 */
import { buildOriginMetadata } from "../core/utils.ts";
import { GithubError, type GithubClient, type PR } from "../../github/client.ts";
import { GATE_NAME } from "./review-verdict.ts";
import { checksWaitMaxMinutes } from "./checks-wait.ts";

type R = Record<string, any>;
const COVERAGE_RE = /coverage[^0-9]{0,5}(\d{1,3}(?:\.\d+)?)\s*%/i;
const FAILING = new Set(["failure", "timed_out", "action_required", "startup_failure", "stale"]);
const CANCELLED = new Set(["cancelled"]);
const FAILING_STATES = new Set(["failure", "error"]);
// "neutral" and "skipped" mean "not applicable" and count as success; only runs that did not complete are pending.
const BILLING_RE = /account payments have failed|spending limit needs to be increased|exceeded.{0,15}(spending|usage) limit|actions budget is preventing further use/i;
const ADVISORY_RE = /\b(release[\s_-]?drafter|autolabel)\b/i;
export const NO_CI_LABEL = "sem-ci", NO_CI_LABEL_COLOR = "fbca04";

/** A check unfinished past the review wait window never reports (billing-queued, offline runner): it must not pin the PR. */
const isStale = (at?: string | null, now = Date.now()) => { const t = Date.parse(at ?? ""); return !Number.isNaN(t) && now - t >= checksWaitMaxMinutes() * 60_000; };
const isBillingFailure = (t?: string | null) => !!t && BILLING_RE.test(t);
const isAdvisoryCheck = (n?: string) => ADVISORY_RE.test(n ?? "");

class Buckets {
  failed: R[] = []; pending: string[] = []; cancelled: R[] = []; success: string[] = []; coverage: R[] = []; billing: string[] = []; stale: string[] = []; advisory: string[] = []; total = 0;
  successCheck(name: string) { this.success.push(name); }
  fail(name: string, description: string, url: string) {
    if (isBillingFailure(description)) { this.billing.push(name); this.success.push(name); return; }
    if (isAdvisoryCheck(name)) { this.advisory.push(name); this.success.push(name); return; }
    this.failed.push({ context: name, description, url });
  }
  stale_(name: string) { this.stale.push(name); this.billing.push(name); this.success.push(name); }
  cancel(name: string, description: string) { this.cancelled.push({ context: name, description, url: "" }); }
}

export function extractCoverage(text?: string | null): number | null {
  const m = text ? COVERAGE_RE.exec(text) : null;
  const v = m ? parseFloat(m[1]) : NaN;
  return Number.isNaN(v) ? null : v;
}
const checkRunSummary = (cr: R) => (cr.output && typeof cr.output === "object" ? cr.output.summary : null) || "No details";

function processStatuses(statuses: R[], b: Buckets) {
  for (const s of statuses) {
    if (s.context === GATE_NAME) continue; // our own review gate, enforced via branch protection
    b.total++;
    const desc = s.description || "No description", cov = extractCoverage(desc);
    if (cov !== null) b.coverage.push({ check: s.context, coverage: cov });
    if (FAILING_STATES.has(s.state)) b.fail(s.context, desc, s.target_url || "");
    else if (s.state === "pending") { if (isStale(s.updated_at ?? s.created_at)) b.stale_(s.context); else b.pending.push(s.context); }
    else b.successCheck(s.context);
  }
}
/** A job GitHub refused to start (billing) carries no summary; the reason lives only in the check-run annotations. */
async function billingNote(gh: GithubClient, repo: string, cr: R): Promise<string | null> {
  if (!FAILING.has(cr.conclusion) || !cr.id || !(cr.output?.annotations_count > 0)) return null;
  const notes: R[] = await gh.paginate(`/repos/${repo}/check-runs/${cr.id}/annotations`);
  return notes.map((n) => n.message).find(isBillingFailure) ?? null;
}
const billingAnnotation = (gh: GithubClient, repo: string, cr: R) => billingNote(gh, repo, cr).catch(() => null);
/** True when billing refused every failed job of these check runs, so none of the code ran. Throws when it cannot tell. */
export async function refusedByBilling(gh: GithubClient, repo: string, runs: R[]): Promise<boolean> {
  const failed = runs.filter((cr) => FAILING.has(cr.conclusion));
  const notes = await Promise.all(failed.map(async (cr) => isBillingFailure(checkRunSummary(cr)) || !!(await billingNote(gh, repo, cr))));
  return notes.length > 0 && notes.every(Boolean);
}
const NOT_RUN = new Set(["cancelled", "skipped", "neutral"]);
/**
 * Runs cancelled by workflow concurrency and replaced by a newer run of the same job in the same workflow: the newer run is the
 * evidence. A replacement that did not execute proves nothing. Without access to the workflow list, name and app decide.
 */
async function supersededCancels(gh: GithubClient, repo: string, sha: string, runs: R[]): Promise<Set<R>> {
  const newer = (cr: R) => runs.filter((o) => o.name === cr.name && !NOT_RUN.has(o.conclusion) && Date.parse(o.started_at ?? "") >= Date.parse(cr.started_at ?? ""));
  const candidates = runs.filter((cr) => CANCELLED.has(cr.conclusion) && newer(cr).length);
  if (!candidates.length) return new Set();
  try {
    const workflows: R[] = await gh.paginate(`/repos/${repo}/actions/runs?head_sha=${sha}`, { key: "workflow_runs" });
    const bySuite = new Map(workflows.map((w) => [w.check_suite_id, w.workflow_id]));
    const workflow = (cr: R) => bySuite.get(cr.check_suite?.id);
    return new Set(candidates.filter((cr) => workflow(cr) !== undefined && newer(cr).some((o) => workflow(o) === workflow(cr))));
  } catch { return new Set(candidates.filter((cr) => newer(cr).some((o) => o.app?.slug === cr.app?.slug))); } // App without Actions: read (private repos)
}
async function processCheckRuns(gh: GithubClient, repo: string, sha: string, runs: R[], b: Buckets) {
  const superseded = await supersededCancels(gh, repo, sha, runs);
  const own = runs.filter((cr) => cr.name !== GATE_NAME && !superseded.has(cr));
  // Annotation lookups are independent round-trips; fetch them together, then classify in the original order.
  const summaries = await Promise.all(own.map(async (cr) => {
    const summary = checkRunSummary(cr);
    return isBillingFailure(summary) ? summary : (await billingAnnotation(gh, repo, cr)) ?? summary;
  }));
  for (const [i, cr] of own.entries()) {
    const summary = summaries[i]!;
    const cov = extractCoverage(summary);
    if (cov !== null) b.coverage.push({ check: cr.name, coverage: cov });
    b.total++;
    if (FAILING.has(cr.conclusion)) b.fail(cr.name, summary, cr.html_url || "");
    else if (CANCELLED.has(cr.conclusion)) b.cancel(cr.name, summary);
    else if (cr.status !== "completed") { if (isStale(cr.started_at ?? cr.created_at)) b.stale_(cr.name); else b.pending.push(cr.name); }
    else b.successCheck(cr.name);
  }
}

/** GitHub App without the Checks/Commit statuses permission: public repos still answer, private ones return this 403 on every read. */
const isAccessDenied = (e: unknown) => e instanceof GithubError && e.status === 403 && /not accessible by integration/i.test(e.message);

/** Evaluate pipeline evidence for `pr.head.sha`. */
export async function checkPipelineStatus(gh: GithubClient, pr: PR): Promise<R> {
  try {
    const repo = pr.base.repo.full_name, sha = pr.head.sha;
    const b = new Buckets();
    const [combined, runs] = await Promise.all([(async () => gh.getCombinedStatus(repo, sha))(), (async () => gh.getCheckRuns(repo, sha))()]);
    processStatuses(combined.statuses ?? [], b);
    await processCheckRuns(gh, repo, sha, runs, b);
    const state = b.failed.length || b.cancelled.length ? "failure" : b.pending.length ? "pending" : "success";
    const out: R = {
      state, failed_checks: b.failed, pending_checks: b.pending, cancelled_checks: b.cancelled, success_checks: b.success.map((context) => ({ context })),
      has_evidence: b.total > 0, no_ci: b.total === 0,
      checks: { total: b.total, success: b.success.length, failed: b.failed.length, pending: b.pending.length, cancelled: b.cancelled.length },
      description: `Pipeline state: ${state}`, billing_checks: b.billing, stale_checks: b.stale, advisory_checks: b.advisory, _fetchedAt: Date.now(),
    };
    if (b.coverage.length) out.coverage = b.coverage;
    return out;
  } catch (e: any) {
    return {
      state: "unknown", failed_checks: [], pending_checks: [], cancelled_checks: [], success_checks: [], has_evidence: false, no_ci: false,
      checks: { total: 0, success: 0, failed: 0, pending: 0, cancelled: 0 }, billing_checks: [], access_denied: isAccessDenied(e), description: `Error checking pipeline: ${e?.message ?? e}`, _fetchedAt: Date.now(),
    };
  }
}

export const hasExistingFailureComment = (comments: R[]) => comments.some((c) => (c.body ?? "").includes("Pipeline Failure Detected"));

export function buildFailureComment(pr: PR, failed: R[]): string {
  const failures = failed.map((c) => `- **${c.context}**: ${c.description}` + (c.url ? ` ([details](${c.url}))` : "")).join("\n");
  return `❌ **Pipeline Failure Detected**\n\nHi @${pr.user?.login ?? "contributor"}, the CI/CD pipeline for this PR has failed.\n\n**Failure Details:**\n${failures}\n\n` +
    `Please review the errors above and push corrections to resolve these issues.\nOnce all checks pass, I'll be able to merge this PR automatically.\n\nThank you! 🙏\n\n${buildOriginMetadata("pr_assistant")}`;
}
