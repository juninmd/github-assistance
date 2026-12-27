/** HTTP plumbing for GithubClient: retries, rate-limit observation, error mapping. */
import { GithubError } from "./client.ts";
import { liveBotToken } from "./bot-auth.ts";
import { githubLimitHit, type GitHubRateLimiter } from "./ratelimit.ts";
import { EtagCache, sharedEtagCache } from "./etag-cache.ts";

const MAX_SLEEP_SECONDS = 61;
/** Per-request timeout from GITHUB_HTTP_TIMEOUT (seconds, default 60) (#191). */
export function httpTimeoutMs(env: Record<string, string | undefined> = process.env): number {
  const raw = env.GITHUB_HTTP_TIMEOUT;
  if (raw == null || raw.trim() === "") return 60_000;
  const seconds = Number(raw);
  if (!Number.isInteger(seconds) || seconds <= 0) throw new Error("GITHUB_HTTP_TIMEOUT must be a positive integer (seconds)");
  return seconds * 1000;
}

export type RequestDeps = { token: string; baseUrl: string; rateLimiter: GitHubRateLimiter | null; etags?: EtagCache; onSpent?: () => void };
export type RequestFn = (method: string, path: string, body?: unknown, o?: { raw?: boolean; accept?: string; retries?: number }) => Promise<any>;

export async function performRequest(deps: RequestDeps, method: string, path: string, body?: unknown, o: { raw?: boolean; accept?: string; retries?: number } = {}): Promise<any> {
  const url = path.startsWith("http") ? path : deps.baseUrl + path;
  const idempotent = ["GET", "HEAD", "PUT", "DELETE"].includes(method.toUpperCase());
  const accept = o.accept ?? "application/vnd.github+json", etags = deps.etags ?? sharedEtagCache;
  const cacheKey = EtagCache.key(method, url, accept);
  for (let attempt = 0; ; attempt++) {
    const etag = cacheKey ? etags.etag(cacheKey) : null;
    await deps.rateLimiter?.acquire(url);
    let res: Response;
    try {
      res = await fetch(url, {
        method, signal: AbortSignal.timeout(httpTimeoutMs()),
        headers: { Authorization: `token ${liveBotToken() ?? deps.token}`, Accept: accept, "X-GitHub-Api-Version": "2022-11-28", ...(etag ? { "If-None-Match": etag } : {}), ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    } catch (e) { if (idempotent && attempt < (o.retries ?? 3)) { await Bun.sleep(1000 * 2 ** attempt); continue; } throw e; }
    await deps.rateLimiter?.observe(res.headers);
    if (cacheKey && res.status === 304) {
      const cached = etags.replay(cacheKey);
      if (!cached) continue;
      res = cached;
    } else {
      deps.onSpent?.();
      if (cacheKey) await etags.store(cacheKey, res);
    }
    // A POST may already have been applied when a 5xx comes back: only idempotent methods retry on it.
    if (idempotent && [500, 502, 503, 504].includes(res.status) && attempt < (o.retries ?? 3)) { await Bun.sleep(1000 * 2 ** attempt); continue; }
    const refusal = [403, 429].includes(res.status) ? await res.clone().text() : "";
    const hit = githubLimitHit(res.status, res.headers, refusal), wait = hit ? hit.retryAfterSeconds : res.status === 429 ? 2 ** attempt : 0;
    // Secondary limits and the search pool clear within a minute: sleep. Longer waits go back to the caller, which reschedules.
    if (hit && (wait > MAX_SLEEP_SECONDS || attempt >= (o.retries ?? 3))) throw hit;
    if (wait && attempt < (o.retries ?? 3)) { await Bun.sleep(wait * 1000 + Math.floor(Math.random() * 1000)); continue; }
    if (!res.ok) {
      const text = await res.text();
      let data: any = null;
      try { data = JSON.parse(text); } catch { /* plain */ }
      throw new GithubError(res.status, `${res.status} ${data?.message ?? text.slice(0, 200)}`, data);
    }
    if (o.raw) return res;
    if (res.status === 204) return null;
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }
}

export async function paginateWith<T = any>(request: RequestFn, path: string, o: { limit?: number; key?: string } = {}): Promise<T[]> {
  const out: T[] = [];
  // Asking only for what is needed keeps heavy lists (a workflow run is ~14 KB) small enough for the ETag cache.
  let next: string | null = `${path}${path.includes("?") ? "&" : "?"}per_page=${Math.min(o.limit || 100, 100)}`;
  while (next && out.length < (o.limit ?? Infinity)) {
    const res: Response = await request("GET", next, undefined, { raw: true });
    const data = await res.json();
    out.push(...((o.key ? data[o.key] : data) ?? []));
    next = /<([^>]+)>;\s*rel="next"/.exec(res.headers.get("link") ?? "")?.[1] ?? null;
  }
  return o.limit ? out.slice(0, o.limit) : out;
}
