/**
 * Review starts only after every check of the head SHA finished (required or not). Absent checks never wait (no CI,
 * billing-blocked Actions); jobs stuck pending past CHECKS_WAIT_MAX_MINUTES since the head commit stop blocking.
 */
const int = (v: string | undefined, d: number) => { const n = parseInt(v ?? "", 10); return Number.isNaN(n) ? d : Math.max(0, n); };
/** Queue re-check interval while waiting; bounded by CHECKS_WAIT_MAX_MINUTES, after which the PR stops waiting. */
export const CHECKS_RECHECK_SECONDS = 120;
export const checksWaitEnabled = (v = process.env.CHECKS_WAIT_ENABLED) => !["0", "false", "no", "off"].includes((v ?? "").trim().toLowerCase());
export const checksWaitMaxMinutes = () => int(process.env.CHECKS_WAIT_MAX_MINUTES, 45);

/** True while the PR must keep waiting. `headAt` = head commit time (ms); unknown time waits (next run re-checks). */
export function mustWaitForChecks(status: Record<string, any>, headAt: number | null, now = Date.now()): boolean {
  if (!checksWaitEnabled() || status.state !== "pending" || !(status.pending_checks?.length)) return false;
  return headAt === null || now - headAt < checksWaitMaxMinutes() * 60_000;
}

/** GitHub takes a few seconds to register the checks of a push; until then a PR with CI looks like a repo without any. */
const PUSH_SETTLE_SECONDS = 90;
/** Seconds until a "success" (or "no CI") can be believed. `updated_at` moves on every push; the commit date can be days older. */
export function settleAfterPush(status: Record<string, any>, updatedAt: string | null | undefined, now = Date.now()): number {
  const age = now - Date.parse(updatedAt ?? "");
  if (!checksWaitEnabled() || status.state !== "success" || !(age < PUSH_SETTLE_SECONDS * 1000)) return 0;
  return Math.min(PUSH_SETTLE_SECONDS, Math.ceil(PUSH_SETTLE_SECONDS - age / 1000));
}
