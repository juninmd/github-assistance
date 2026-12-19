/** Merge conflicts are resolved by a human: the bot only flags the PR and notifies. */
import type { GithubClient, PR } from "../../github/client.ts";
import { hasLabel } from "../core/pr-options.ts";
import { reconcileLabels } from "../core/label-reconcile.ts";

export const MANUAL_CONFLICT_LABEL = "needs-manual-conflict-resolution";
type Log = (m: string, level?: string) => void;

/** A PR that is mergeable again no longer needs a human for conflicts: drop the stale label. */
export async function clearManualConflictLabel(gh: GithubClient, pr: PR, log: Log): Promise<void> {
  if (pr.mergeable !== true || !hasLabel(pr, MANUAL_CONFLICT_LABEL)) return;
  const r = await reconcileLabels(gh, pr, [], [MANUAL_CONFLICT_LABEL], {}, log);
  if (r.removed.length) log(`PR #${pr.number}: conflicts gone, removed '${MANUAL_CONFLICT_LABEL}'`);
}

/** Flag a conflicted PR for manual resolution. No model call, no branch edit, no push. */
export async function markManualConflict(gh: GithubClient, pr: PR, log: Log): Promise<void> {
  if (hasLabel(pr, MANUAL_CONFLICT_LABEL)) return;
  const r = await reconcileLabels(gh, pr, [MANUAL_CONFLICT_LABEL], [MANUAL_CONFLICT_LABEL], {}, log);
  if (r.added.length) log(`Marked PR #${pr.number} in ${pr.base.repo.full_name} for manual resolution`);
}
