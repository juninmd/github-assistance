/** How an agent's pull requests are opened: builder PRs stay draft and carry `keep-draft`, so the bot never merges them. */
import type { GithubClient, PR } from "../../github/client.ts";

export const KEEP_DRAFT_LABEL = "keep-draft";
export type PrOptions = { draft: boolean; labels: string[] };
export const DEFAULT_PR_OPTIONS: PrOptions = { draft: false, labels: [] };
type Log = (m: string, level?: string) => void;

export const labelNames = (pr: { labels?: any[] }): Set<string> =>
  new Set((pr.labels ?? []).map((l: any) => (typeof l === "string" ? l : l?.name ?? "").toLowerCase()).filter(Boolean));
export const hasLabel = (pr: { labels?: any[] }, name: string) => labelNames(pr).has(name.toLowerCase());

const labelChains = new Map<string, Promise<unknown>>();
/** Serialize label mutations for one PR in this process so concurrent evaluations cannot double-add or race add/remove. */
export async function withPrLabelLock<T>(pr: { number?: number; base?: { repo?: { full_name?: string } } }, fn: () => Promise<T>): Promise<T> {
  const key = `${pr.base?.repo?.full_name ?? ""}#${pr.number ?? ""}`;
  const prev = labelChains.get(key) ?? Promise.resolve();
  const run = prev.catch(() => undefined).then(fn);
  const tail = run.catch(() => undefined);
  labelChains.set(key, tail);
  try { return await run; } finally { if (labelChains.get(key) === tail) labelChains.delete(key); }
}
/** Idempotent label writes: skip the API call when the PR already matches, so no spurious labeled/unlabeled events are emitted. */
export async function addLabelOnce(gh: GithubClient, pr: PR, label: string): Promise<boolean> {
  if (hasLabel(pr, label)) return false;
  await gh.addLabelToPr(pr, label); return true;
}
export async function removeLabelOnce(gh: GithubClient, pr: PR, label: string): Promise<boolean> {
  if (!hasLabel(pr, label)) return false;
  await gh.removeLabel(pr, label); return true;
}

/** Create the PR as draft when asked; repos without draft support still get the label that blocks the bot's merge. */
export async function createAgentPull(gh: GithubClient, repo: string, p: { title: string; body: string; head: string; base: string }, o: PrOptions, log: Log): Promise<PR> {
  let pr: PR;
  try { pr = await gh.createPull(repo, o.draft ? { ...p, draft: true } : p); }
  catch (e: any) {
    if (!o.draft || !/draft/i.test(String(e?.message ?? e))) throw e;
    log(`Draft PRs unavailable in ${repo}; opening a regular PR guarded by '${o.labels.join(", ")}'`, "WARNING");
    pr = await gh.createPull(repo, p);
  }
  for (const label of o.labels) {
    let ok = false, msg = "";
    try { [ok, msg] = (await gh.addLabelToPr(pr, label)) as [boolean, string]; } catch (e: any) { msg = String(e?.message ?? e); }
    if (ok) continue;
    // Fail closed (also when the call throws): a builder PR without its guard label could be marked ready and merged by the bot.
    await gh.closePr(pr);
    throw new Error(`label '${label}' could not be added to ${repo}#${pr.number} (${msg}); PR closed`);
  }
  return pr;
}
