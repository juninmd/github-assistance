/**
 * Who may have a PR merged by the bot. The owner's rule: only PRs opened by the owner account or by the bot's own
 * GitHub App. Dependabot, Renovate, Jules, Copilot and any other account are never merged. Extra bots go in
 * `PR_MERGE_EXTRA_AUTHORS` (comma separated, exact logins, empty by default) so allowing one is an explicit choice.
 */
import { DEFAULT_BOT_LOGIN, configuredBotLogin } from "./bot-identity.ts";

const norm = (s: string) => (s ?? "").trim().toLowerCase();
export const extraMergeAuthors = (env: Record<string, string | undefined> = process.env) =>
  (env.PR_MERGE_EXTRA_AUTHORS ?? "").split(",").map((x) => x.trim()).filter(Boolean);

/** Exact logins allowed to have a PR merged: owner, the App (configured, default and live login) and the extras. */
export function mergeAuthors(owner: string, liveBot: string | null = null, env: Record<string, string | undefined> = process.env): string[] {
  const all = [owner, liveBot, configuredBotLogin(), DEFAULT_BOT_LOGIN, ...extraMergeAuthors(env)].filter((x): x is string => !!x && !!x.trim());
  return [...new Set(all.map((x) => x.trim()))];
}
/** Exact match only: `juninmd-bot` (a user) is not `juninmd-bot[bot]` (the App). */
export const canMergeAuthor = (login: string | null | undefined, allowed: string[]) => !!login && allowed.map(norm).includes(norm(login));
