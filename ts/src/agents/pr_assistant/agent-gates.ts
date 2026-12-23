/** PR Assistant gates: skip rules, trusted authors, pipeline-failure handling, conflicts, comment evaluation. */
import type { PR } from "../../github/client.ts";
import * as billing from "./billing-gate.ts";
import { pendingWarnings } from "./comment-scan.ts";
import { evaluateCommentsWithLlm } from "./merge-decision.ts";
import * as notify from "./notifications.ts";
import { NO_CI_LABEL, NO_CI_LABEL_COLOR, buildFailureComment, checkPipelineStatus, hasExistingFailureComment } from "./pipeline.ts";
import { attemptPipelineFix } from "./pipeline-fix-flow.ts";
import { markManualConflict } from "./conflict-flow.ts";
import { OPENCODE_REVIEW_MARKER } from "./opencode-reviewer.ts";
import { mergeBlockLabel } from "./merge-block.ts";
import { withPrMutex } from "./pr-lock.ts";
import { hasLabel } from "../core/pr-options.ts";
import { reconcileLabels } from "../core/label-reconcile.ts";
import { pipelineFixEnabled } from "./pipeline-fixer.ts";
import type { OwnerCommands } from "./owner-commands.ts";
import { canMergeAuthor, mergeAuthors } from "./merge-authors.ts";
import type { PRAssistantAgent, Results } from "./agent.ts";

export const ALLOWED_AUTHORS = ["juninmd", "Copilot", "gemini-code-assist", "gemini-code-assist[bot]", "imgbot[bot]", "renovate[bot]", "dependabot[bot]"];
export const BOT_REVIEWS = ["gemini-code-assist"];
/** Exact login match: a human account named like a bot (`dependabot` vs `dependabot[bot]`) must not inherit its trust. */
export const isTrustedAuthor = (login: string, allowed = ALLOWED_AUTHORS) => allowed.map((a) => a.toLowerCase()).includes((login ?? "").trim().toLowerCase());

/** `/review` newer than the newest bot review comment forces a fresh verdict. */
export function reviewForced(a: PRAssistantAgent, cmds: OwnerCommands, comments: any[]): boolean {
  if (cmds.reviewAt === null) return false;
  const last = Math.max(0, ...comments.filter((c) => (c.body ?? "").includes(OPENCODE_REVIEW_MARKER)).map((c) => Date.parse(c.created_at ?? "") || 0));
  return cmds.reviewAt > last;
}
export async function ownerMerge(a: PRAssistantAgent, pr: PR, results: Results, comments: any[], status: Record<string, any>) {
  const repo = pr.base.repo.full_name;
  if (await handlePipelineAndSkip(a, pr, results, comments, status)) return;
  const leaks = await billing.scanAddedLines(a.githubClient, pr);
  if (leaks.length) { a.recordBlocked(results, pr, repo, `owner_merge_credential_found: ${leaks.slice(0, 3).map((h) => `${h.file}:${h.line}`).join("; ")}`); return; }
  a.log(`PR #${pr.number}: owner /merge accepted for ${pr.head.sha.slice(0, 8)}`);
  await a.tryMerge(pr, results, comments, true, false, { status, commentsFresh: true });
}
// --- skips ----------------------------------------------------------------
/** `retryAfter` (seconds): the PR is only waiting, so the queue re-checks it then instead of spending a retry or leaving it to the CronJob. */
export function recordSkip(results: Results, n: number, title: string, repo: string, reason: string, retryAfter?: number) { results.skipped.push({ pr: n, title, reason, repository: repo, ...(retryAfter ? { retry_after: retryAfter } : {}) }); }
const msUntilOldEnough = (a: PRAssistantAgent, pr: PR) => (pr.created_at ? new Date(pr.created_at).getTime() + a.minPrAgeMinutes * 60_000 - Date.now() : 0);
export function isOldEnough(a: PRAssistantAgent, pr: PR): boolean { return !(msUntilOldEnough(a, pr) > 0); }
export function skipYoung(a: PRAssistantAgent, pr: PR, r: Results, repo: string) { if (isOldEnough(a, pr)) return false; a.recordSkip(r, pr.number, pr.title, repo, "pr_too_young", Math.max(1, Math.ceil(msUntilOldEnough(a, pr) / 1000))); return true; }
export function skipLabeled(a: PRAssistantAgent, pr: PR, r: Results, repo: string) {
  const label = mergeBlockLabel(pr);
  if (!label) return false;
  a.recordSkip(r, pr.number, pr.title, repo, `merge_block_label: ${label}`); return true;
}
/** Owner rule: only PRs opened by the owner or by the bot's own App are processed for merge (see merge-authors.ts). */
export function skipUntrusted(a: PRAssistantAgent, pr: PR, r: Results, repo: string) {
  if (canMergeAuthor(pr.user?.login, mergeAuthors(a.targetOwner, a.liveBotLogin ?? null))) return false;
  a.recordSkip(r, pr.number, pr.title, repo, "untrusted_author"); return true;
}
export async function tagNoCi(a: PRAssistantAgent, pr: PR) {
  if (hasLabel(pr, NO_CI_LABEL)) return;
  await reconcileLabels(a.githubClient, pr, [NO_CI_LABEL], [NO_CI_LABEL], { [NO_CI_LABEL]: NO_CI_LABEL_COLOR }, a.log);
}
export async function tryAcceptSuggestions(a: PRAssistantAgent, pr: PR) {
  if (typeof pr.review_comments === "number" && pr.review_comments === 0) return;
  if (a.simulationMode) return;
  try { const [, , n] = await a.githubClient.acceptReviewSuggestions(pr, BOT_REVIEWS); if (n > 0) a.log(`Applied ${n} suggestions on PR #${pr.number}`); }
  catch (e) { a.log(`Error applying suggestions on PR #${pr.number}: ${e}`, "WARNING"); }
}
export async function warnExposedSecrets(a: PRAssistantAgent, pr: PR, comments: any[]) {
  if (a.simulationMode) return;
  try { for (const body of pendingWarnings(comments)) await a.githubClient.commentOnPr(pr, body); }
  catch (e) { a.log(`Comment secret scan failed on PR #${pr.number}: ${e}`, "WARNING"); }
}
// --- pipeline -------------------------------------------------------------
export async function handlePipelineAndSkip(a: PRAssistantAgent, pr: PR, results: Results, comments: any[], status?: Record<string, any>): Promise<boolean> {
  status ||= await checkPipelineStatus(a.githubClient, pr);
  const state = status.state, repo = pr.base.repo.full_name;
  if (state === "failure" || state === "error") {
    // Try to fix the pipeline at least once before just warning the author. No lease label when fixing is off or simulating.
    const fixed = !a.simulationMode && pipelineFixEnabled() ? await withPrMutex(pr, () => attemptPipelineFix(pr, a.githubClient, a.log, status, comments)) : false;
    if (fixed === null) { a.recordSkip(results, pr.number, pr.title, repo, "pr_busy"); return true; }
    if (fixed) { a.recordSkip(results, pr.number, pr.title, repo, "pipeline_fix_attempted"); return true; }
    await warnPipelineFailure(a, pr, status, results, comments);
    a.recordSkip(results, pr.number, pr.title, repo, "pipeline_failure");
    return true;
  }
  if (state !== "success") {
    // No CI checks at all: nothing pending or failing. Let the merge policy decide and still run the review.
    if ((status.checks?.total ?? 0) === 0) return false;
    if (!a.simulationMode) await notify.notifyPipelinePending(a.githubClient, a.telegram, pr, state, comments);
    a.recordSkip(results, pr.number, pr.title, repo, `pipeline_${state}`);
    return true;
  }
  return false;
}
export async function warnPipelineFailure(a: PRAssistantAgent, pr: PR, status: Record<string, any>, results: Results, comments: any[]) {
  results.pipeline_failures.push({ action: "pipeline_failure", pr: pr.number, title: pr.title, state: status.state, repository: pr.base.repo.full_name });
  if (a.simulationMode || hasExistingFailureComment(comments)) return;
  try { await a.githubClient.commentOnPr(pr, buildFailureComment(pr, status.failed_checks ?? [])); }
  catch (e) { a.log(`Failed to post pipeline-failure comment on PR #${pr.number}: ${e}`, "WARNING"); }
}
export async function resolveMergeable(a: PRAssistantAgent, pr: PR, repo: string): Promise<PR | null> {
  const pending = (p: PR) => p.mergeable === null || p.mergeable === undefined || p.mergeable_state === null || p.mergeable_state === undefined || p.mergeable_state === "unknown";
  if (!pending(pr)) return pr;
  for (let i = 0; i < 2; i++) {
    await Bun.sleep(Math.min(Math.max(a.mergeableWaitMs, 0), 250));
    try { pr = await a.githubClient.getPull(repo, pr.number); } catch (e) { a.log(`Failed to re-fetch PR #${pr.number}: ${e}`, "WARNING"); break; }
    if (!pending(pr)) return pr;
  }
  return pr.mergeable !== null && pr.mergeable !== undefined ? pr : null;
}
export function recordBlocked(results: Results, pr: PR, repo: string, reason: string, sha?: string) {
  results.blocked.push({ pr: pr.number, title: pr.title, reason, repository: repo, ...(sha ? { sha } : {}) });
}
export async function evaluateComments(a: PRAssistantAgent, pr: PR, comments?: any[]): Promise<[boolean, string]> {
  let list: any[];
  try { list = comments ?? (await a.githubClient.getIssueComments(pr.base.repo.full_name, pr.number)); } catch (e) { return [false, `evaluator_unavailable: ${e}`]; }
  const d = await evaluateCommentsWithLlm(a.aiClient, list, a.isTrusted, a.targetOwner);
  return [d.decision === "merge", d.reason];
}
// --- conflicts / notifications --------------------------------------------
/** Conflicts are manual: flag the PR, notify the owner, skip. The bot never edits a conflicted branch. */
export async function handleConflicts(a: PRAssistantAgent, pr: PR, results: Results, comments: any[] = []) {
  const repo = pr.base.repo.full_name;
  results.skipped.push({ pr: pr.number, title: pr.title, reason: "has_conflicts", repository: repo });
  if (a.simulationMode) return;
  await markManualConflict(a.githubClient, pr, a.log);
  await notify.notifyConflicts(a.githubClient, a.telegram, pr, comments);
}
