/**
 * Per-PR lease shared by the agents that push to a PR branch (pipeline fix, conflict resolution): the
 * `bot/busy` label. A lease older than the TTL (PR untouched for that long) is considered abandoned and taken over.
 */
import type { GithubClient, PR } from "../../github/client.ts";
import { hasLabel, withPrLabelLock } from "../core/pr-options.ts";

export const BUSY_LABEL = "bot/busy";
const TTL_MS = 30 * 60_000;

export async function acquirePrLock(gh: GithubClient, pr: PR, now = Date.now()): Promise<boolean> {
  return withPrLabelLock(pr, async () => {
    let fresh = pr;
    try { fresh = await gh.getPull(pr.base.repo.full_name, pr.number); } catch { /* use the snapshot */ }
    if (hasLabel(fresh, BUSY_LABEL)) {
      if (now - Date.parse(fresh.updated_at ?? "") < TTL_MS) return false;
      return true; // stale lease taken over: the label is already present, adding it again would emit another event
    }
    try { await gh.addLabelToPr(pr, BUSY_LABEL); } catch { /* best-effort: a failed label write never blocks work */ }
    return true;
  });
}
export async function releasePrLock(gh: GithubClient, pr: PR): Promise<void> {
  await withPrLabelLock(pr, async () => {
    try { await gh.removeLabel(pr, BUSY_LABEL); } catch { /* best-effort */ }
  });
}
/** Run `fn` holding the PR lease; null when another agent holds it. */
export async function withPrLock<T>(gh: GithubClient, pr: PR, fn: () => Promise<T>): Promise<T | null> {
  if (!(await acquirePrLock(gh, pr))) return null;
  try { return await fn(); } finally { await releasePrLock(gh, pr); }
}
/** In-process non-blocking PR mutex: protects short autonomous work without emitting any `bot/busy` label churn. */
const localLocks = new Set<string>();
export async function withPrMutex<T>(pr: { number?: number; base?: { repo?: { full_name?: string } } }, fn: () => Promise<T>): Promise<T | null> {
  const key = `${pr.base?.repo?.full_name ?? ""}#${pr.number ?? ""}`;
  if (localLocks.has(key)) return null;
  localLocks.add(key);
  try { return await fn(); } finally { localLocks.delete(key); }
}
