/** On a failing pipeline, attempt a bounded autonomous fix (attempts tracked via marker comments); best-effort, never throws. */
import type { GithubClient, PR } from "../../github/client.ts";
import { commitsBehind } from "./branch-staleness.ts";
import { getPipelineErrorLogs } from "./logs.ts";
import { checkPipelineStatus } from "./pipeline.ts";
import { hasLabel } from "../core/pr-options.ts";
import { reconcileLabels } from "../core/label-reconcile.ts";
import { buildOriginMetadata } from "../core/utils.ts";
import { COMMIT_MESSAGE_MARKER, attemptsInBudget, commitLintProblems, commitMessageComment, onlyCommitMessageChecks } from "./stuck-guards.ts";
import { MANUAL_PIPELINE_LABEL, buildMarker, fixPipelineAutonomously, maxAttempts, pipelineFixEnabled, previousAttemptFailures, readAttemptState } from "./pipeline-fixer.ts";

type Log = (m: string, level?: string) => void;

async function commentAttempt(pr: PR, gh: GithubClient, log: Log, msg: string, attempt: number, mx: number, sha: string, success: boolean) {
  const author = pr.user?.login ?? "contributor";
  const outcome = success ? "apliquei uma correção automática no pipeline" : "tentei corrigir o pipeline, mas a tentativa falhou";
  const body = `**Tentativa ${attempt}/${mx} de corrigir o pipeline**\n\nOlá @${author}, ${outcome}.\n\n**Detalhes:** ${msg}\n\n${buildMarker(attempt, sha)}\n\n${buildOriginMetadata("pr-assistant", "opencode")}`;
  try { await gh.commentOnPr(pr, body); } catch (e) { log(`Failed to comment pipeline attempt on PR #${pr.number}: ${e}`, "WARNING"); }
}
async function markManual(pr: PR, gh: GithubClient, log: Log, reason: string) {
  if (hasLabel(pr, MANUAL_PIPELINE_LABEL)) return;
  const r = await reconcileLabels(gh, pr, [MANUAL_PIPELINE_LABEL], [MANUAL_PIPELINE_LABEL], {}, log);
  if (r.added.length) log(`PR #${pr.number} marked ${MANUAL_PIPELINE_LABEL}: ${reason}`, "WARNING");
}
export const updateStaleBranchEnabled = () => ["1", "true", "yes", "on"].includes((process.env.PIPELINE_FIX_UPDATE_BRANCH ?? "true").toLowerCase());
async function commentBranchUpdate(pr: PR, gh: GithubClient, log: Log, behind: number, baseRef: string) {
  const body = "**Pipeline: branch desatualizado**\n\n" +
    `O PR estava **${behind}** commit(s) atrás de \`${baseRef}\`. O CI valida um merge ` +
    "desatualizado, que pode falhar sem existir erro no código deste PR — nenhuma edição de arquivo resolveria.\n\n" +
    `**Ação:** atualizei o branch a partir de \`${baseRef}\`. O CI vai rodar de novo.\n\n` +
    buildOriginMetadata("pr-assistant", null);
  try { await gh.commentOnPr(pr, body); } catch (e) { log(`Failed to comment branch update on PR #${pr.number}: ${e}`, "WARNING"); }
}
async function tryUpdateStaleBranch(pr: PR, gh: GithubClient, log: Log): Promise<boolean> {
  if (!updateStaleBranchEnabled()) return false;
  const behind = await commitsBehind(gh, pr);
  if (behind <= 0) return false;
  const baseRef = pr.base?.ref || "base";
  log(`PR #${pr.number}: failing on a branch ${behind} commit(s) behind ${baseRef} — updating`);
  try {
    const [updated, msg] = await gh.updatePrBranch(pr);
    if (!updated) { log(`update-branch rejected on PR #${pr.number}: ${msg}`, "WARNING"); return false; }
  } catch (e) { log(`update-branch failed on PR #${pr.number}: ${e}`, "WARNING"); return false; }
  await commentBranchUpdate(pr, gh, log, behind, baseRef);
  return true;
}
const checkNames = (list: unknown) => (Array.isArray(list) ? list : []).map((c: any) => String(c?.context ?? c?.name ?? c ?? "")).filter(Boolean);
/** Commit-message lint is not a code failure: say so once and park the PR without spending model attempts. */
async function noteCommitMessage(pr: PR, gh: GithubClient, log: Log, comments: any[], checks: string[]) {
  if (!comments.some((c) => String(c?.body ?? "").includes(COMMIT_MESSAGE_MARKER))) {
    let problems: string[] = [];
    try { problems = commitLintProblems((await getPipelineErrorLogs(gh, pr)).logs); } catch { /* the comment still helps */ }
    try { await gh.commentOnPr(pr, commitMessageComment(checks, problems)); } catch (e) { log(`Failed to comment commit-message failure on PR #${pr.number}: ${e}`, "WARNING"); }
  }
  await markManual(pr, gh, log, `only commit-message checks failing: ${checks.join(", ")}`);
}
/** A fresh budget (a person pushed after the last attempt) also lifts the manual label the old budget left. */
async function clearManual(pr: PR, gh: GithubClient, log: Log) {
  if (!hasLabel(pr, MANUAL_PIPELINE_LABEL)) return;
  try { await reconcileLabels(gh, pr, [], [MANUAL_PIPELINE_LABEL], {}, log); } catch (e) { log(`Could not clear ${MANUAL_PIPELINE_LABEL} on PR #${pr.number}: ${e}`, "WARNING"); }
}
/** One bounded autonomous pipeline fix; true when a fix was pushed. */
export async function attemptPipelineFix(pr: PR, gh: GithubClient, log: Log, knownStatus?: Record<string, any>, knownComments?: any[]): Promise<boolean> {
  if (!pipelineFixEnabled()) return false;
  try {
    const status = knownStatus ?? await checkPipelineStatus(gh, pr);
    if (!["failure", "error"].includes(status.state)) return false;
    if (await tryUpdateStaleBranch(pr, gh, log)) return true;
    const comments = knownComments ?? await gh.getIssueComments(pr.base.repo.full_name, pr.number);
    const failing = [...checkNames(status.failed_checks), ...checkNames(status.cancelled_checks)];
    if (onlyCommitMessageChecks(failing)) { await noteCommitMessage(pr, gh, log, comments, failing); return false; }
    const [counted, lastSha] = readAttemptState(comments);
    const last = await attemptsInBudget(gh, pr, counted, lastSha);
    if (last < counted) { log(`PR #${pr.number}: new commit after attempt ${counted} — fresh fix budget`); await clearManual(pr, gh, log); }
    const mx = maxAttempts();
    if (last >= mx) { await markManual(pr, gh, log, `still failing after ${last} attempts`); return false; }
    const data = await getPipelineErrorLogs(gh, pr);
    if (!data.logs.trim()) { log(`No actionable pipeline logs for PR #${pr.number}`, "WARNING"); return false; }
    const attempt = last + 1;
    log(`PR #${pr.number}: pipeline failing — fix attempt ${attempt}/${mx}`);
    const [success, msg, sha] = await fixPipelineAutonomously(gh, pr, data.logs, data.failed_checks, attempt, mx, previousAttemptFailures(comments));
    await commentAttempt(pr, gh, log, msg, attempt, mx, sha || pr.head.sha, success);
    if (success) return true;
    if (attempt >= mx) await markManual(pr, gh, log, msg);
    return false;
  } catch (e) { log(`Pipeline fix attempt failed for PR #${pr.number}: ${e}`, "WARNING"); return false; }
}
