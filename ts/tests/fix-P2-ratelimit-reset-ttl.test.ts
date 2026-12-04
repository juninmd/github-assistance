import { expect, test } from "bun:test";
import { GitHubRateLimiter, type RedisLike } from "../src/github/ratelimit.ts";

function fakeRedis(raw: string | null) {
  const calls: string[] = [];
  const client: RedisLike = {
    incrby: async () => { calls.push("incrby"); return 1; },
    expire: async (k, s) => { calls.push(`expire:${s}`); return 1; },
    ttl: async () => { calls.push("ttl"); return 1; },
    get: async () => { calls.push("get"); return raw; },
    set: async (k, v) => { calls.push(`set:${v}`); return "OK"; },
  };
  return { client, calls };
}

test("observe ignores a search-pool response so the core budget TTL is untouched", async () => {
  const { client, calls } = fakeRedis("4000");
  const rl = new GitHubRateLimiter(client, "tok", 4800, 3600, 30, "gha:rl", async () => {});
  const reset = String(Math.floor(Date.now() / 1000) + 50);
  await rl.observe(new Headers({
    "x-ratelimit-resource": "search",
    "x-ratelimit-limit": "30",
    "x-ratelimit-remaining": "29",
    "x-ratelimit-reset": reset,
  }));
  expect(calls.filter((c) => c.startsWith("expire") || c.startsWith("set"))).toEqual([]);
});

test("observe still syncs a core response reset into the TTL", async () => {
  const { client, calls } = fakeRedis("4000");
  const rl = new GitHubRateLimiter(client, "tok", 4800, 3600, 30, "gha:rl", async () => {});
  const reset = String(Math.floor(Date.now() / 1000) + 50);
  await rl.observe(new Headers({
    "x-ratelimit-resource": "core",
    "x-ratelimit-limit": "4800",
    "x-ratelimit-remaining": "799",
    "x-ratelimit-reset": reset,
  }));
  expect(calls.some((c) => c.startsWith("expire:"))).toBe(true);
});
