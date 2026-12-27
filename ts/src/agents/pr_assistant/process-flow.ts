/** Per-PR processing pipeline: assignment, skip gates, owner commands, keep-draft lane, review, pipeline fixes, merge lanes. */
import type { PR } from "../../github/client.ts";
import { assignOwner, requestReviewOwner } from "../core/utils.ts";
import * as billing from "./billing-gate.ts";
import { CHECKS_RECHECK_SECONDS, mustWaitForChecks, settleAfterPush } from "./checks-wait.ts";
import { clearManualConflictLabel } from "./conflict-flow.ts";
import { hasLabel, KEEP_DRAFT_LABEL } from "../core/pr-options.ts";
import { laneAllowsMerge } from "./dependency-lane.ts";
import { headCommitAt, mergeCommandValid, ownerCommands } from "./owner-commands.ts";
import { LABEL_CRITICAL } from "./review-verdict.ts";
import type { ReviewOutcome } from "./review-runner.ts";
import type { PRAssistantAgent, Results } from "./agent.ts";
import { withPrMutex } from "./pr-lock.ts";

export async function processPr(a: PRAssistantAgent, pr: PR, results: Results): Promise<void> {
  const done = await withPrMutex(pr, () => processPrUnlocked(a, pr, results));
  if (done === null) a.recordSkip(results, pr.number, pr.title, pr.base.repo.full_name, "pr_busy");
}
async function processPrUnlocked(a: PRAssistantAgent, pr: PR, results: Results): Promise<void> {
  const repo = pr.base.repo.full_name;
  if (pr.merged_at || pr.merged || String(pr.state ?? "").toLowerCase() === "closed") { a.recordSkip(results, pr.number, pr.title, repo, "pr_not_open"); return; }
  // A PR the review gate itself turned into a draft (LABEL_CRITICAL) must be reviewed again once a new commit fixes it.
  if (pr.draft && !hasLabel(pr, KEEP_DRAFT_LABEL) && !hasLabel(pr, LABEL_CRITICAL)) { a.recordSkip(results, pr.number, pr.title, repo, "draft_pr"); return; }
  a.log(`Processing PR #${pr.number} in ${repo}`);
  if (a.skipYoung(pr, results, repo) || a.skipLabeled(pr, results, repo) || a.skipUntrusted(pr, results, repo)) return;
  // PRs opened by other tools are assigned only after cheap skip gates, so held/untrusted PRs cost no write.
  if (!a.simulationMode) await Promise.all([assignOwner(a.githubClient, pr, a.targetOwner, a.log), requestReviewOwner(a.githubClient, pr, a.targetOwner, a.log)]);
  const [status, comments] = await Promise.all([a.pipelineStatus(pr), a.githubClient.getIssueComments(repo, pr.number)]);
  const cmds = ownerCommands(comments, a.targetOwner);
  if (cmds.hold) { a.recordSkip(results, pr.number, pr.title, repo, "owner_hold"); return; }
  // Owner `/review` or `/merge` skips the wait; otherwise no model work while any check of this head is still running.
  if (cmds.reviewAt === null && cmds.mergeAt === null && status.state === "pending" && mustWaitForChecks(status, await headCommitAt(a.githubClient, pr))) {
    a.log(`PR #${pr.number}: waiting for ${status.pending_checks.length} pending check(s)`);
    a.recordSkip(results, pr.number, pr.title, repo, "checks_pending", CHECKS_RECHECK_SECONDS); return;
  }
  // Only a command written for this very head skips the settle: an old `/review` or `/merge` says nothing about a new push.
  const settle = settleAfterPush(status, pr.updated_at);
  if (settle && !a.reviewForced(cmds, comments) && !mergeCommandValid(cmds, cmds.mergeAt === null || cmds.mergeSha ? null : await headCommitAt(a.githubClient, pr), pr.head.sha)) { a.recordSkip(results, pr.number, pr.title, repo, "checks_pending", settle); return; }
  // Builder PRs: reviewed like any other, but never marked ready nor merged by the bot (not even on `/merge`).
  if (hasLabel(pr, KEEP_DRAFT_LABEL)) {
    if (!a.simulationMode) await a.reviews.runOpencodeReview(pr, comments, { force: a.reviewForced(cmds, comments) });
    a.recordSkip(results, pr.number, pr.title, repo, "keep_draft"); return;
  }
  if (status.no_ci && !a.simulationMode) await a.tagNoCi(pr);
  await a.tryAcceptSuggestions(pr);
  await a.warnExposedSecrets(pr, comments);
  const resolved = await a.resolveMergeable(pr, repo);
  if (!resolved) { results.skipped.push({ pr: pr.number, title: pr.title, reason: "mergeable_unknown", repository: repo }); return; }
  pr = resolved;
  if (!a.simulationMode) await clearManualConflictLabel(a.githubClient, pr, a.log);
  if (pr.mergeable === false) { await a.handleConflicts(pr, results, comments); return; }
  // Cheap gates before the model: a red pipeline gets fixed (new SHA, new review) instead of reviewed now.
  if (["failure", "error"].includes(status.state)) { await a.handlePipelineAndSkip(pr, results, comments, status); return; }
  // Owner `/merge` written after the newest commit is an explicit human approval of this exact head.
  if (a.tgActions.mergeApproved(pr)) { a.log(`PR #${pr.number}: Telegram "merge anyway" accepted for ${pr.head.sha.slice(0, 8)}`); await a.ownerMerge(pr, results, comments, status); return; }
  if (cmds.mergeAt !== null && mergeCommandValid(cmds, cmds.mergeSha ? null : await headCommitAt(a.githubClient, pr), pr.head.sha)) { await a.ownerMerge(pr, results, comments, status); return; }
  // Review first: a merged PR can never be reviewed afterwards (that is how fast merges went out unreviewed).
  let review: ReviewOutcome = "unreviewed";
  const wasDraft = pr.draft;
  if (!a.simulationMode) review = await a.reviews.runOpencodeReview(pr, comments, { force: a.reviewForced(cmds, comments) });
  if (wasDraft && !pr.draft) { // checks skipped on drafts only start now: merge on fresh evidence, never on the draft's
    a.recordSkip(results, pr.number, pr.title, repo, "checks_pending", CHECKS_RECHECK_SECONDS); return;
  }
  const skipped = await a.handlePipelineAndSkip(pr, results, comments, status);
  if (skipped) return;
  if (review === "skipped") { // dependency bots: light lane instead of a model review
    const lane = await laneAllowsMerge(a.githubClient, pr, status);
    if (!lane.ok) { a.recordSkip(results, pr.number, pr.title, repo, lane.reason); return; }
    await a.tryMerge(pr, results, comments, true, false, { status, commentsFresh: true }); return;
  }
  if (review === "waived") { // the breaker path never ran runReview's credential gate: scan here before merging unreviewed
    const leaks = await billing.scanAddedLines(a.githubClient, pr);
    if (leaks.length) { a.recordBlocked(results, pr, repo, `waived_credential_found: ${leaks.slice(0, 3).map((h) => `${h.file}:${h.line}`).join("; ")}`); return; }
    await a.tryMerge(pr, results, comments, true, true, { status, commentsFresh: true }); return;
  }
  if (a.requireReview ? review !== "approved" : review === "blocked" || review === "deferred") {
    a.recordSkip(results, pr.number, pr.title, repo, { blocked: "review_blocked", deferred: "review_pending", unreviewed: "review_unavailable", waived: "review_unavailable", approved: "review_blocked", skipped: "review_skipped" }[review]); return;
  }
  // tryMerge refreshes the PR once (fresh labels/SHA) before using the already-evaluated status.
  await a.tryMerge(pr, results, comments, false, false, { status, commentsFresh: true });
}

