import { afterEach, expect, test } from "bun:test";
import { PRAssistantAgent } from "../src/agents/pr_assistant/agent.ts";
import { runAll } from "../src/agents/batch-runner.ts";
import { anyBatchFailure } from "../src/run-agent.ts";
import { isAlertReport } from "../src/agents/core/reporting.ts";
import { GithubClient, GithubError } from "../src/github/client.ts";
import { EtagCache } from "../src/github/etag-cache.ts";
import { GitHubRateBudgetExhausted, GitHubRateLimiter, type RedisLike } from "../src/github/ratelimit.ts";
import { makePrHandler } from "../src/webhooks/dispatcher.ts";
import { testSettings } from "./helpers.ts";

const realFetch = globalThis.fetch, realEnv = { ...process.env };
afterEach(() => { globalThis.fetch = realFetch; for (const k of ["GITHUB_RATE_LIMIT_BUDGET", "GITHUB_APP_ID", "GITHUB_INSTALLATION_ID"]) { if (realEnv[k] === undefined) delete process.env[k]; else process.env[k] = realEnv[k]; } });
let hits: { url: string; headers: Record<string, string> }[] = [];
const serve = (fn: (url: string, headers: Record<string, string>) => Response) => {
  hits = [];
  globalThis.fetch = (async (u: any, i: any) => { hits.push({ url: String(u), headers: i.headers }); return fn(String(u), i.headers); }) as any;
};
const inSeconds = (s: number) => String(Math.floor(Date.now() / 1000) + s);
const spent = (reset = 2428, resource = "core") => Response.json({ message: "API rate limit exceeded" }, { status: 403, headers: { "x-ratelimit-limit": "5000", "x-ratelimit-remaining": "0", "x-ratelimit-reset": inSeconds(reset), "x-ratelimit-resource": resource } });

function redis() {
  const m = new Map<string, string>(), ttl = new Map<string, number>();
  const client: RedisLike = {
    incrby: async (k, n) => { m.set(k, String(Number(m.get(k) ?? 0) + n)); return Number(m.get(k)); },
    expire: async (k, s) => { ttl.set(k, s); return 1; }, ttl: async (k) => ttl.get(k) ?? -1,
    get: async (k) => m.get(k) ?? null, set: async (k, v) => { m.set(k, String(v)); ttl.delete(k); },
  };
  return { client, m, ttl };
}
const core = (limit: number, remaining: number) => new Headers({ "x-ratelimit-limit": String(limit), "x-ratelimit-remaining": String(remaining), "x-ratelimit-reset": inSeconds(2428), "x-ratelimit-resource": "core" });

test("the budget follows the limit GitHub reports, also in a process that never saw a response", async () => {
  delete process.env.GITHUB_RATE_LIMIT_BUDGET;
  const { client } = redis();
  const first = GitHubRateLimiter.fromEnv("tok", client)!;
  await first.observe(core(12_500, 12_500 - 4900)); // over the old fixed 4800
  await GitHubRateLimiter.fromEnv("tok", client)!.acquire("/repos/a/b");
  await first.observe(core(12_500, 400));
  const e: any = await GitHubRateLimiter.fromEnv("tok", client)!.acquire("/repos/a/b").catch((x) => x);
  expect(e).toBeInstanceOf(GitHubRateBudgetExhausted);
  expect(e.message).toContain("12000/window");
  expect(e.retryAfterSeconds).toBeGreaterThan(2400);
});

test("an explicit GITHUB_RATE_LIMIT_BUDGET stays a hard cap", async () => {
  process.env.GITHUB_RATE_LIMIT_BUDGET = "4800";
  const { client } = redis(), lim = GitHubRateLimiter.fromEnv("tok", client)!;
  await lim.observe(core(12_500, 12_500 - 4900));
  await expect(lim.acquire("/repos/a/b")).rejects.toThrow("4800/window exhausted");
});

test("rotated App tokens share one counter; search and graphql do not spend it", async () => {
  process.env.GITHUB_APP_ID = "1"; process.env.GITHUB_INSTALLATION_ID = "2";
  const { client, m } = redis();
  await GitHubRateLimiter.fromEnv("token-1", client)!.acquire("https://api.github.com/repos/a/search");
  const second = GitHubRateLimiter.fromEnv("token-2", client)!;
  await second.acquire("https://api.github.com/repos/a/b");
  await second.acquire("https://api.github.com/search/issues?q=x");
  await second.acquire("https://api.github.com/graphql");
  expect([...m.values()]).toEqual(["2"]);
});

test("a counter without expiry gets one back instead of locking the bot forever", async () => {
  const { client, m, ttl } = redis(), lim = new GitHubRateLimiter(client, "tok", 1, 3600);
  await lim.acquire("/a"); ttl.clear();
  await expect(lim.acquire("/a")).rejects.toThrow("exhausted");
  expect(ttl.get([...m.keys()][0]!)).toBe(3600);
});

test("GitHub's own refusal becomes a deferral and later calls stay local", async () => {
  serve(() => spent());
  const gh = new GithubClient("t", null);
  const e: any = await gh.get("/repos/a/quota").catch((x) => x);
  expect(e).toBeInstanceOf(GitHubRateBudgetExhausted);
  expect(e.retryAfterSeconds).toBeGreaterThan(2400);
  await expect(gh.post("/repos/a/quota")).rejects.toBeInstanceOf(GitHubRateBudgetExhausted);
  expect(hits.length).toBe(1);
  expect(gh.rateLimitedFor()).toBeGreaterThan(2400);
});

test("a one-minute secondary limit is slept through, so the round goes on", async () => {
  const realSleep = Bun.sleep, slept: number[] = [];
  Bun.sleep = (async (ms: number) => { slept.push(ms); }) as any;
  try {
    let n = 0;
    serve(() => (++n === 1 ? Response.json({ message: "You have exceeded a secondary rate limit" }, { status: 403 }) : Response.json({ ok: true })));
    const gh = new GithubClient("t", null);
    expect(await gh.get("/repos/a/secondary")).toEqual({ ok: true });
    expect(gh.rateLimitedFor()).toBe(0);
    expect(slept[0]).toBeGreaterThanOrEqual(60_000);
  } finally { Bun.sleep = realSleep; }
});

test("a plain 403 is still a permission error, and a spent graphql pool does not block REST", async () => {
  serve((u) => (u.endsWith("/graphql") ? spent(2428, "graphql") : Response.json({ message: "Resource not accessible by integration" }, { status: 403, headers: { "x-ratelimit-remaining": "4000" } })));
  const gh = new GithubClient("t", null);
  await expect(gh.post("https://api.github.com/graphql")).rejects.toBeInstanceOf(GitHubRateBudgetExhausted);
  expect(gh.rateLimitedFor()).toBe(0);
  await expect(gh.get("/repos/a/private")).rejects.toBeInstanceOf(GithubError);
});

test("a repeated GET is conditional, and its 304 returns the same pages without spending quota", async () => {
  serve((u, h) => (h["If-None-Match"] ? new Response(null, { status: 304 })
    : Response.json([u.includes("page=2") ? 2 : 1], { headers: { etag: `"${u}"`, ...(u.includes("page=2") ? {} : { link: `<https://api.github.com/repos/a/etag/labels?page=2>; rel="next"` }) } })));
  const gh = new GithubClient("t", null);
  expect(await gh.paginate("/repos/a/etag/labels")).toEqual([1, 2]);
  expect(await gh.paginate("/repos/a/etag/labels")).toEqual([1, 2]);
  expect([hits.length, gh.apiCalls]).toEqual([4, 2]);
});

test("a single PR is never served from the cache: mergeable changes in the background", async () => {
  serve(() => Response.json({ mergeable: null }, { headers: { etag: '"x"' } }));
  const gh = new GithubClient("t", null);
  await gh.getPull("a/b", 7); await gh.getPull("a/b", 7);
  expect(hits.some((h) => h.headers["If-None-Match"])).toBe(false);
});

test("the ETag cache evicts the least recently used entry and skips oversized bodies", async () => {
  const c = new EtagCache(60, 40), res = (n: number) => Response.json("x".repeat(n), { headers: { etag: '"e"' } });
  await c.store("a", res(10)); await c.store("b", res(10));
  c.replay("a");
  await c.store("c", res(10)); await c.store("big", res(100));
  expect(["a", "b", "c", "big"].map((k) => c.etag(k) !== null)).toEqual([true, false, true, false]);
});

function agent(o: Record<string, any>) {
  const sent: string[] = [], a: any = Object.create(PRAssistantAgent.prototype);
  Object.assign(a, { log() {}, resolveBotLogin: async () => {}, tgActions: { collect: async () => {} }, telegram: { sendMessage: async (t: string) => { sent.push(t); return true; } }, targetOwner: "o", prRef: null, githubClient: { rateLimitedFor: () => 0 }, ...o });
  return { a, sent };
}
const pr = (number: number) => ({ number, title: `t${number}`, base: { repo: { full_name: "o/r" } } });

test("portfolio round: the quota ending mid-way defers the rest with one notice, not one error per PR", async () => {
  let wait = 0; const seen: number[] = [];
  const { a, sent } = agent({ githubClient: { rateLimitedFor: () => wait }, getPrsToProcess: async () => Array.from({ length: 12 }, (_, i) => pr(i + 1)),
    processPr: async (p: any) => { seen.push(p.number); wait = 2428; throw new GitHubRateBudgetExhausted("spent", 2428); } });
  const r = await a.run();
  expect(r.skipped.map((x: any) => [x.reason, x.retry_after])).toEqual(Array(12).fill(["rate_limited", 2428]));
  expect(seen.length).toBeLessThanOrEqual(5);
  expect(sent.filter((t) => t.includes("COTA DO GITHUB ESGOTADA")).length).toBe(1);
  expect(sent.some((t) => t.includes("ERRO"))).toBe(false);
});

test("a verdict reached while limited is dropped, but a merge that happened is kept", async () => {
  const run = (mutate: (r: any) => void) => { let wait = 0; return agent({ githubClient: { rateLimitedFor: () => wait }, getPrsToProcess: async () => [pr(1)], processPr: async (_: any, r: any) => { mutate(r); wait = 900; } }).a.run(); };
  const blocked = await run((r) => r.blocked.push({ pr: 1, reason: "checks_unknown" }));
  expect([blocked.blocked, blocked.skipped[0].reason]).toEqual([[], "rate_limited"]);
  const merged = await run((r) => r.merged.push({ pr: 1 }));
  expect([merged.merged.length, merged.skipped]).toEqual([1, []]);
});

test("queue job: a PR that could not even be read waits for the reset instead of being lost", async () => {
  const { a, sent } = agent({ prRef: "o/r#7", githubClient: { getPull: async () => { throw new GitHubRateBudgetExhausted("spent", 2428); }, rateLimitedFor: () => 2428 } });
  const results = await a.run();
  const s = await testSettings({ AUTOMATION_MODE: "autonomous" });
  const job: any = { id: "1", key: "o/r#7", payload: {} };
  expect(await makePrHandler(s, async () => results, async () => "tok")(job)).toMatchObject({ status: "waiting", retry_after_seconds: 2428, decision: "rate_limited" });
  expect(await makePrHandler(s, async () => ({ status: "rate_limited", retry_after_seconds: 30 }), async () => "tok")(job)).toMatchObject({ status: "waiting", retry_after_seconds: 30 });
  expect(sent).toEqual([]);
});

test("batch: deferred agents are not reported as failures", async () => {
  const r = await runAll(await testSettings({}), async () => ({ status: "rate_limited", retry_after_seconds: 60 }));
  expect(Object.keys(r).length).toBeGreaterThan(0);
  expect([isAlertReport("all", r), anyBatchFailure(r)]).toEqual([false, false]);
});
