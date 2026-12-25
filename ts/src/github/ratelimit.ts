/** Redis-backed distributed budget guard for the shared GitHub API token (fail-open). */
import { createHash } from "node:crypto";

export const DEFAULT_BUDGET = 4800, DEFAULT_WINDOW = 3600, DEFAULT_MAX_WAIT = 30;
const DISABLE_COOLDOWN_MS = 60_000;
/** Share of the hourly quota the bot may spend; the rest stays free for approvals and manual work. */
const BUDGET_SHARE = 0.96;
/** Pools with their own quota: they must neither consume nor block the core budget. */
const OTHER_POOLS = /^(https?:\/\/[^/]+)?\/(rate_limit|search|graphql)(\/|\?|$)/;

/** The quota is spent: nothing is wrong with the work, it only has to run again after `retryAfterSeconds`. */
export class GitHubRateBudgetExhausted extends Error {
  constructor(message: string, public retryAfterSeconds = DEFAULT_WINDOW, public resource = "core") { super(message); }
}

/** Reads GitHub's own refusal (spent quota or secondary limit); null when the response is an ordinary error. */
export function githubLimitHit(status: number, headers: Headers, message = "", now = Date.now() / 1000): GitHubRateBudgetExhausted | null {
  if (status !== 403 && status !== 429) return null;
  const resource = headers.get("x-ratelimit-resource") ?? "core", retryAfter = Number(headers.get("retry-after"));
  if (retryAfter > 0) return new GitHubRateBudgetExhausted(`GitHub asked to wait ${retryAfter}s (secondary rate limit)`, retryAfter, resource);
  if (headers.get("x-ratelimit-remaining") === "0") {
    const wait = Math.max(1, Math.ceil(Number(headers.get("x-ratelimit-reset") ?? now + DEFAULT_WINDOW) - now));
    return new GitHubRateBudgetExhausted(`GitHub rate limit exhausted (${resource}); resets in ~${wait}s`, wait, resource);
  }
  // Without a header GitHub documents a wait of at least one minute.
  return /secondary rate limit/i.test(message) ? new GitHubRateBudgetExhausted("GitHub secondary rate limit; retry in ~60s", 60, resource) : null;
}

export interface RedisLike {
  incrby(key: string, n: number): Promise<number>;
  expire(key: string, seconds: number): Promise<unknown>;
  ttl(key: string): Promise<number>;
  get(key: string): Promise<string | null>;
  set(key: string, value: string | number): Promise<unknown>;
}

const intEnv = (name: string, d: number, min = 0) => { const n = parseInt(process.env[name] ?? "", 10); return Number.isNaN(n) ? d : Math.max(min, n); };

export class GitHubRateLimiter {
  private key: string;
  private disabledUntil = 0;
  private savedLimit = 0;
  constructor(private client: RedisLike, token: string, public budget = DEFAULT_BUDGET, public window = DEFAULT_WINDOW, public maxWait = DEFAULT_MAX_WAIT, ns = "gha:rl", private sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)), private adaptive = false) {
    this.key = `${ns}:${createHash("sha256").update(token).digest("hex").slice(0, 12)}`;
  }

  static fromEnv(token: string, client?: RedisLike | null): GitHubRateLimiter | null {
    client ??= redisFromEnv();
    if (!client) return null;
    const e = process.env;
    // App tokens rotate every hour but share the installation's quota, so the installation is the counter's identity.
    const identity = e.GITHUB_APP_ID && e.GITHUB_INSTALLATION_ID ? `installation:${e.GITHUB_INSTALLATION_ID}` : token;
    // Without an explicit budget, follow the real limit GitHub reports (5,000 to 15,000 per hour depending on the account).
    const adaptive = Number.isNaN(parseInt(e.GITHUB_RATE_LIMIT_BUDGET ?? "", 10));
    return new GitHubRateLimiter(client, identity, intEnv("GITHUB_RATE_LIMIT_BUDGET", DEFAULT_BUDGET, 1), intEnv("GITHUB_RATE_LIMIT_WINDOW_SECONDS", DEFAULT_WINDOW, 1), intEnv("GITHUB_RATE_LIMIT_MAX_WAIT_SECONDS", DEFAULT_MAX_WAIT), undefined, undefined, adaptive);
  }

  async acquire(path = ""): Promise<void> {
    if (OTHER_POOLS.test(path) || Date.now() < this.disabledUntil) return;
    let ttl: number, budget = this.budget;
    try {
      const used = await this.client.incrby(this.key, 1);
      if (used === 1) await this.client.expire(this.key, this.window);
      if (used <= budget) return;
      if (this.adaptive) {
        const limit = parseInt((await this.client.get(this.limitKey)) ?? "", 10);
        if (limit > 0) budget = Math.floor(limit * BUDGET_SHARE);
        if (used <= budget) return;
      }
      ttl = await this.client.ttl(this.key);
      // A counter that lost its expiry would lock the bot out forever.
      if (ttl === -1) { await this.client.expire(this.key, this.window); ttl = this.window; }
    } catch { this.disable(); return; }
    if (ttl >= 0 && ttl <= this.maxWait) { await this.sleep(ttl * 1000); return; }
    throw new GitHubRateBudgetExhausted(`GitHub rate budget ${budget}/window exhausted; resets in ~${ttl}s`, Math.max(1, ttl));
  }

  async observe(headers?: Headers | Record<string, string> | null): Promise<void> {
    if (!headers || Date.now() < this.disabledUntil) return;
    const h = (n: string) => (headers instanceof Headers ? headers.get(n) : (headers as any)[n]) ?? null;
    const remaining = h("x-ratelimit-remaining");
    if (remaining === null) return;
    // Only the core pool shares this counter; search/graphql responses would corrupt it.
    const resource = h("x-ratelimit-resource");
    if (resource !== null && resource !== "core") return;
    try {
      const limit = parseInt(h("x-ratelimit-limit") ?? String(this.budget), 10);
      const used = Math.max(0, limit - parseInt(remaining, 10));
      if (this.adaptive && limit > 0 && limit !== this.savedLimit) { await this.client.set(this.limitKey, limit); this.savedLimit = limit; }
      // GitHub's count wins in both directions: 304 answers are free, so the local count runs ahead of it.
      await this.client.set(this.key, used);
      const reset = h("x-ratelimit-reset");
      // SET clears the key's TTL; restore a window so the counter cannot outlive it.
      if (reset !== null) await this.client.expire(this.key, Math.max(1, parseInt(reset, 10) - Math.floor(Date.now() / 1000)));
      else await this.client.expire(this.key, this.window);
    } catch { this.disable(); }
  }
  private get limitKey() { return `${this.key}:limit`; }
  private disable() { this.disabledUntil = Date.now() + DISABLE_COOLDOWN_MS; }
}

export function redisFromEnv(): RedisLike | null {
  const url = process.env.REDIS_URL, host = process.env.REDIS_HOST;
  if (!url && !host) return null;
  try {
    const target = url ?? `redis://${process.env.REDIS_PASSWORD ? `:${encodeURIComponent(process.env.REDIS_PASSWORD)}@` : ""}${host}:${intEnv("REDIS_PORT", 6379, 1)}/${intEnv("REDIS_DB", 0)}`;
    const c = new Bun.RedisClient(target, { connectionTimeout: 500, idleTimeout: 0 } as any);
    return {
      incrby: async (k, n) => Number(await c.send("INCRBY", [k, String(n)])),
      expire: (k, s) => c.expire(k, s),
      ttl: async (k) => Number(await c.ttl(k)),
      get: (k) => c.get(k),
      set: (k, v) => c.set(k, String(v)),
    };
  } catch { return null; }
}
