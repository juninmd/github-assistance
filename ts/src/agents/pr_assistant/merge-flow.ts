/** Merge step of the PR Assistant: comment veto, autonomy, SHA/diff-pinned approval, branch update, MergePolicy, substitute CI, billing scan, SHA-locked squash. */
import type { GithubClient, PR } from "../../github/client.ts";
import type { PRAssistantAgent, Results } from "./agent.ts";
import * as billing from "./billing-gate.ts";
import { checkPipelineStatus } from "./pipeline.ts";
import * as notify from "./notifications.ts";
import { agentsMdState, noteAgentsMdMissing } from "./agents-md-gate.ts";
import { approvalFor } from "./review-approval.ts";
import { mergeBlockLabel } from "./merge-block.ts";
import { recordMergeDecisions } from "./merge-decisions.ts";
import { isPaused } from "../../insight/pause.ts";
import { memo } from "./run-cache.ts";
import { REQUIRED_CHECK_MARKER, requiredCheckHint } from "./stuck-guards.ts";

export type MergeOpts = { status?: Record<string, any>; commentsFresh?: boolean };
export async function tryMerge(a: PRAssistantAgent, pr: PR, results: Results, comments: any[], reviewExempt = false, waived = false, opts: MergeOpts = {}): Promise<void> {
  const repo = pr.base.repo.full_name, gh: GithubClient = a.githubClient;
  const autonomy = a.autonomy.forRepository(repo);
  const [should, reason] = await a.evaluateComments(pr, comments);
  // Rejection or evaluator unavailability blocks/waits — never close the PR.
  if (!should) { results.skipped.push({ pr: pr.number, title: pr.title, reason, repository: repo }); return; }
  if (isPaused()) { a.recordBlocked(results, pr, repo, "bot_paused"); return; }
  if (!(autonomy.merge && autonomy.mode === "merge")) { a.recordBlocked(results, pr, repo, `autonomy_mode:${autonomy.mode}`); return; }
  // Last line of defence: whatever path got here, merge only on an explicit APPROVE pinned to this exact head SHA.
  const approvedSha = pr.head.sha;
  if (a.requireReview && !reviewExempt && !(await reviewApproved(a, pr, opts.commentsFresh ? comments : undefined))) { a.recordBlocked(results, pr, repo, "review_not_approved", approvedSha); return; }
  // Owner rule, applies to every PR (even unrelated code, dependabot, owner /merge): no AGENTS.md in the repo, no merge.
  const agentsMd = await memo((a as any).runCache, `agents-md:${repo}`, () => agentsMdState(gh, repo));
  if (agentsMd !== "present") {
    if (agentsMd === "missing" && !a.simulationMode) await noteAgentsMdMissing(gh, pr, comments);
    a.recordBlocked(results, pr, repo, agentsMd === "missing" ? "agents_md_missing" : "agents_md_check_failed", approvedSha); return;
  }
  if (a.simulationMode) { a.log(`[SIMULATION] would merge PR #${pr.number} in ${repo}`); results.skipped.push({ pr: pr.number, title: pr.title, reason: "simulation", repository: repo }); return; }
  if (pr.draft) { a.recordBlocked(results, pr, repo, "draft_pr", approvedSha); return; }
  const ms = pr.mergeable_state;
  if (ms === null || ms === undefined || ms === "unknown") { a.recordBlocked(results, pr, repo, "mergeable_state_unknown"); return; }
  let newSha = "";
  // update-branch 422s on an up-to-date branch, so only call it when GitHub says behind.
  const heldEarly = mergeBlockLabel(pr);
  if (heldEarly) { a.recordBlocked(results, pr, repo, `merge_block_label: ${heldEarly}`, approvedSha); return; }
  if (ms === "behind") {
    const [ok, msg, sha] = await gh.updatePrBranch(pr, approvedSha); // pin: a push after review must not be swallowed
    if (!ok) { a.recordBlocked(results, pr, repo, `update_branch_failed: ${msg}`); return; }
    newSha = sha;
  }
  try { pr = await gh.getPull(repo, pr.number); } catch (e) { a.recordBlocked(results, pr, repo, `refresh_failed: ${e}`); return; }
  // Labels on the fresh PR: a hold label added while the review ran still wins.
  const held = mergeBlockLabel(pr);
  if (held) { a.recordBlocked(results, pr, repo, `merge_block_label: ${held}`, pr.head.sha); return; }
  if (pr.draft) { a.recordBlocked(results, pr, repo, "draft_pr", pr.head.sha); return; }
  if (pr.mergeable === false) { a.recordBlocked(results, pr, repo, "merge_conflict", pr.head.sha); return; }
  if (!newSha && pr.head.sha !== approvedSha) { a.recordBlocked(results, pr, repo, "sha_changed_after_review", pr.head.sha); return; }
  const expected = newSha || pr.head.sha;
  const freshEnough = !opts.status?._fetchedAt || Date.now() - Number(opts.status._fetchedAt) < 60_000;
  const status = !newSha && opts.status && freshEnough && pr.head.sha === approvedSha ? opts.status : await (typeof a.pipelineStatus === "function" ? a.pipelineStatus(pr, true) : checkPipelineStatus(gh, pr));
  const decision = a.mergePolicy.evaluate({ status, expectedSha: expected, currentSha: pr.head.sha, autonomy });
  if (decision.action !== "merge") { a.recordBlocked(results, pr, repo, decision.reasons.join("|"), expected); return; }
  let local = "";
  if (billing.isBillingBlocked(status) || status.no_ci) { // nothing ran the code: the bot's own build/test gate stands in for CI
    const [ok, msg] = await a.localChecks(pr);
    if (!ok) { a.recordBlocked(results, pr, repo, msg, expected); return; }
    local = msg;
  }
  if (billing.isBillingBlocked(status)) {
    const leaks = await billing.scanAddedLines(gh, pr);
    if (leaks.length) { a.recordBlocked(results, pr, repo, `billing_blocked_credential_found: ${leaks.slice(0, 5).map((h) => `${h.file}:${h.line} -> ${h.rule_id}`).join("; ")}`, expected); return; }
  }
  const [ok, msg] = await gh.mergePr(pr, "squash", expected, { skipRefresh: true });
  if (ok) {
    // Only after the merge: the notice says the PR was merged without CI.
    if (billing.isBillingBlocked(status)) await postBillingDisclaimer(a, pr, status, expected, comments, local);
    results.merged.push({ action: "merged", pr: pr.number, title: pr.title, repository: repo, sha: expected });
    await recordMergeDecisions(a, pr, { waived, billingBlocked: billing.isBillingBlocked(status), sha: expected });
    if (!a.simulationMode) await notify.notifyMerged(gh, pr, comments);
    await a.telegram.sendPrNotification(pr);
  } else {
    if (!a.simulationMode) await notify.notifyMergeFailed(gh, a.telegram, pr, msg, comments);
    if (!a.simulationMode) await noteRequiredCheck(a, pr, msg, status, comments);
    results.skipped.push({ pr: pr.number, title: pr.title, reason: "merge_failed", error: msg, repository: repo });
  }
}
/** A 405 for a required check this commit never reports is a branch-rule mismatch, not a red PR: explain it once. */
async function noteRequiredCheck(a: PRAssistantAgent, pr: PR, msg: string, status: Record<string, any>, comments: any[]) {
  if (comments.some((c) => String(c?.body ?? "").includes(REQUIRED_CHECK_MARKER))) return;
  const present = [...(status.success_checks ?? []), ...(status.advisory_checks ?? [])].map((c: any) => String(c?.context ?? c?.name ?? c ?? ""));
  const hint = requiredCheckHint(msg, present);
  if (!hint) return;
  try { await a.githubClient.commentOnPr(pr, hint); } catch (e) { a.log(`Could not post required-check hint on PR #${pr.number}: ${e}`, "WARNING"); }
}
export async function reviewApproved(a: PRAssistantAgent, pr: PR, comments?: any[]): Promise<boolean> {
  try {
    const list = comments ?? (await a.githubClient.getIssueComments(pr.base.repo.full_name, pr.number));
    return (await approvalFor(a.githubClient, pr, list, a.reviewers)) === "approved";
  } catch (e) { a.log(`Could not verify review approval on PR #${pr.number}: ${e}`, "WARNING"); return false; }
}
export async function postBillingDisclaimer(a: PRAssistantAgent, pr: PR, status: Record<string, any>, sha: string, comments?: any[], local = "") {
  try {
    const list = comments ?? (await a.githubClient.getIssueComments(pr.base.repo.full_name, pr.number));
    if (billing.hasDisclaimer(list)) return;
    await a.githubClient.commentOnPr(pr, billing.buildDisclaimer((status.billing_checks ?? []).filter((c: any) => typeof c === "string"), sha, local));
  } catch (e) { a.log(`Could not post billing disclaimer on PR #${pr.number}: ${e}`, "WARNING"); }
}

