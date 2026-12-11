/** HTTP plumbing for GithubClient: retries, rate-limit observation, error mapping. */
import { GithubError } from "./client.ts";
import { liveBotToken } from "./bot-auth.ts";
import type { GitHubRateLimiter } from "./ratelimit.ts";

/** Per-request timeout from GITHUB_HTTP_TIMEOUT (seconds, default 60) (#191). */
export function httpTimeoutMs(env: Record<string, string | undefined> = process.env): number {
  const raw = env.GITHUB_HTTP_TIMEOUT;
  if (raw == null || raw.trim() === "") return 60_000;
  const seconds = Number(raw);
  if (!Number.isInteger(seconds) || seconds <= 0) throw new Error("GITHUB_HTTP_TIMEOUT must be a positive integer (seconds)");
  return seconds * 1000;
}

export type RequestDeps = { token: string; baseUrl: string; rateLimiter: GitHubRateLimiter | null };
export type RequestFn = (method: string, path: string, body?: unknown, o?: { raw?: boolean; accept?: string; retries?: number }) => Promise<any>;

export async function performRequest(deps: RequestDeps, method: string, path: string, body?: unknown, o: { raw?: boolean; accept?: string; retries?: number } = {}): Promise<any> {
  const url = path.startsWith("http") ? path : deps.baseUrl + path;
  const idempotent = ["GET", "HEAD", "PUT", "DELETE"].includes(method.toUpperCase());
  for (let attempt = 0; ; attempt++) {
    await deps.rateLimiter?.acquire(url);
    let res: Response;
    try {
      res = await fetch(url, {
        method, signal: AbortSignal.timeout(httpTimeoutMs()),
        headers: { Authorization: `token ${liveBotToken() ?? deps.token}`, Accept: o.accept ?? "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    } catch (e) { if (idempotent && attempt < (o.retries ?? 3)) { await Bun.sleep(1000 * 2 ** attempt); continue; } throw e; }
    await deps.rateLimiter?.observe(res.headers);
    // A POST may already have been applied when a 5xx comes back: only idempotent methods retry on it.
    if (idempotent && [500, 502, 503, 504].includes(res.status) && attempt < (o.retries ?? 3)) { await Bun.sleep(1000 * 2 ** attempt); continue; }
    const retryAfter = Number(res.headers.get("retry-after"));
    if ((res.status === 429 || (res.status === 403 && retryAfter > 0)) && attempt < (o.retries ?? 3)) {
      await Bun.sleep(Math.min(Math.max(retryAfter || 2 ** attempt, 1), 60) * 1000 + Math.floor(Math.random() * 1000)); continue;
    }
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
  let next: string | null = path + (path.includes("?") ? "&" : "?") + "per_page=100";
  while (next && out.length < (o.limit ?? Infinity)) {
    const res: Response = await request("GET", next, undefined, { raw: true });
    const data = await res.json();
    out.push(...((o.key ? data[o.key] : data) ?? []));
    next = /<([^>]+)>;\s*rel="next"/.exec(res.headers.get("link") ?? "")?.[1] ?? null;
  }
  return o.limit ? out.slice(0, o.limit) : out;
}
