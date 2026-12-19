/** Per-process read cache for immutable PR content (files at a head SHA), shared across review stages. */
import type { GithubClient, PR } from "../../github/client.ts";

const filesCache = new WeakMap<object, Map<string, Promise<any[]>>>();
const keyOf = (pr: PR) => `${pr.base?.repo?.full_name ?? ""}#${pr.number ?? ""}@${pr.head?.sha ?? ""}`;

export function cachedPrFiles(gh: Pick<GithubClient, "getFiles">, pr: PR): Promise<any[]> {
  const k = keyOf(pr);
  let byKey = filesCache.get(gh as object);
  if (!byKey) filesCache.set(gh as object, (byKey = new Map()));
  let p = byKey.get(k);
  if (!p) {
    p = gh.getFiles(pr.base.repo.full_name, pr.number).catch((e) => { byKey!.delete(k); throw e; });
    byKey.set(k, p);
  }
  return p;
}
