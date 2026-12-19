/** SHA-locked squash merge with one base-refresh retry (extracted from GithubClient). */
import { GithubClient, GithubError } from "./client.ts";
import type { PR, Result } from "./client.ts";

/** Merge only if the head SHA still matches the SHA validated earlier. */
export async function mergePrWith(client: GithubClient, pr: PR, mergeMethod = "squash", expectedSha?: string, o: { skipRefresh?: boolean } = {}): Promise<Result> {
  const repo = pr.base.repo.full_name;
  if (!o.skipRefresh) {
    let current: PR;
    try { current = await client.getPull(repo, pr.number); } catch (e: any) { return [false, `could not re-fetch PR before merge: ${e?.message ?? e}`]; }
    if (expectedSha && current.head.sha !== expectedSha)
      return [false, `HEAD changed since validation (expected ${expectedSha.slice(0, 8)}, got ${current.head.sha.slice(0, 8)}); re-validate before merging`];
  }
  const body = { merge_method: mergeMethod, ...(expectedSha ? { sha: expectedSha } : {}) };
  try { await client.put(`/repos/${repo}/pulls/${pr.number}/merge`, body); return [true, "Merged successfully"]; }
  catch (e: any) {
    if (!GithubClient.isBaseBranchModifiedError(e)) return [false, String(e?.message ?? e)];
  }
  try {
    const fresh = await client.getPull(repo, pr.number);
    if (expectedSha && fresh.head.sha !== expectedSha) return [false, "HEAD changed after base update; re-validate before merging"];
    await client.put(`/repos/${repo}/pulls/${pr.number}/merge`, body);
    return [true, "Merged successfully after refreshing PR base"];
  } catch (e: any) { return [false, String(e?.message ?? e)]; }
}

