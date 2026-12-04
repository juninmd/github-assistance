import { expect, test } from "bun:test";
import { GitHubRateLimiter, type RedisLike } from "../src/github/ratelimit.ts";

test("acquire waits out a 0s TTL instead of failing the job", async () => {
  const client: RedisLike = {
    incrby: async () => 4801,
    expire: async () => 1,
    ttl: async () => 0,
    get: async () => null,
    set: async () => "OK",
  };
  const sleeps: number[] = [];
  const rl = new GitHubRateLimiter(client, "tok", 4800, 3600, 30, "gha:rl", async (ms) => { sleeps.push(ms); });
  await expect(rl.acquire("/repos")).resolves.toBeUndefined();
  expect(sleeps).toEqual([0]);
});

test("acquire still throws when the key has no expiry (ttl -1)", async () => {
  const client: RedisLike = {
    incrby: async () => 4801,
    expire: async () => 1,
    ttl: async () => -1,
    get: async () => null,
    set: async () => "OK",
  };
  const rl = new GitHubRateLimiter(client, "tok", 4800, 3600, 30, "gha:rl", async () => {});
  await expect(rl.acquire("/repos")).rejects.toThrow("exhausted");
});
