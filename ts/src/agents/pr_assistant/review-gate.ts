/** Draft + commit-status gate for critical review findings (best-effort; never throws into the run). */
import type { GithubClient, PR } from "../../github/client.ts";
import { GATE_NAME, LABEL_CRITICAL, blocks, isApproved, type ReviewVerdict } from "./review-verdict.ts";
import { hasLabel, KEEP_DRAFT_LABEL } from "../core/pr-options.ts";
import { reconcileLabels } from "../core/label-reconcile.ts";

const CRITICAL_COLOR = "b60205";
export const gateEnabled = () => ["1", "true", "yes", "on"].includes((process.env.REVIEW_GATE_ENABLED ?? "true").toLowerCase());
type Log = (m: string, level?: string) => void;
async function bestEffort(action: () => Promise<unknown>, log: Log, what: string) {
  try { await action(); } catch (e) { log(`review gate: ${what} failed: ${e}`, "WARNING"); }
}
/** Undo the gate's draft; false while the PR is still a draft (retried next run). `keep-draft`: the owner alone decides. */
export async function leaveDraft(pr: PR, gh: GithubClient, log: Log): Promise<boolean> {
  if (!pr.draft || hasLabel(pr, KEEP_DRAFT_LABEL)) return true;
  await bestEffort(async () => { await gh.setDraft(pr, false); pr.draft = false; }, log, "mark_ready");
  return !pr.draft;
}
export async function applyGate(pr: PR, gh: GithubClient, verdict: ReviewVerdict, enabled: boolean, log: Log, minSeverity = "error"): Promise<void> {
  if (!enabled) return;
  const repo = pr.base.repo.full_name;
  const status = (state: string, description: string) => gh.createStatus(repo, pr.head.sha, { state, context: GATE_NAME, description });
  if (blocks(verdict, minSeverity) && !isApproved(verdict)) {
    if (!pr.draft) await bestEffort(() => gh.setDraft(pr, true), log, "convert_to_draft");
    if (!hasLabel(pr, LABEL_CRITICAL)) await bestEffort(() => reconcileLabels(gh, pr, [LABEL_CRITICAL], [LABEL_CRITICAL], { [LABEL_CRITICAL]: CRITICAL_COLOR }, log), log, "label");
    await bestEffort(() => status("failure", "Achados críticos — corrija antes do merge."), log, "status");
  } else if (isApproved(verdict)) {
    await bestEffort(() => status("success", "Revisão aprovada."), log, "status");
    // LABEL_CRITICAL is what tells a gate draft from the author's own: it only goes once the PR is out of draft.
    if ((await leaveDraft(pr, gh, log)) && hasLabel(pr, LABEL_CRITICAL)) await bestEffort(() => reconcileLabels(gh, pr, [], [LABEL_CRITICAL], { [LABEL_CRITICAL]: CRITICAL_COLOR }, log), log, "unlabel");
  }
}
