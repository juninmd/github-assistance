import { expect, test } from "bun:test";
import { deadlineLeftSec, reviewEnv, runOpencode, withReviewScope } from "../src/agents/pr_assistant/review-workspace.ts";

test("review deadline caps total time and stops further model calls", async () => {
  expect(deadlineLeftSec()).toBe(Infinity);
  const t0 = 1_000_000;
  await withReviewScope(async () => {
    expect(deadlineLeftSec(t0 + 100_000)).toBe(800);
    expect(deadlineLeftSec(t0 + 900_000)).toBe(0);
  }, t0);
  await withReviewScope(async () => {
    expect(await runOpencode("/tmp", "x", "litellm/cloud/auto", 300)).toBeNull();
  }, Date.now() - 1_000_000);
  expect(deadlineLeftSec()).toBe(Infinity);
});

test("opencode review env never carries the app credentials", () => {
  const env = reviewEnv({
    PATH: "/bin",
    GITHUB_TOKEN: "ghp_leak",
    GH_PAT: "pat_leak",
    ADMIN_API_TOKEN: "admin_leak",
    TELEGRAM_BOT_TOKEN: "tg_leak",
    SOME_SECRET: "secret_leak",
    LITELLM_API_KEY: "keep_me",
  });
  expect(env.PATH).toBe("/bin");
  expect(env.LITELLM_API_KEY).toBe("keep_me");
  expect(env.GITHUB_TOKEN).toBeUndefined();
  expect(env.GH_PAT).toBeUndefined();
  expect(env.ADMIN_API_TOKEN).toBeUndefined();
  expect(env.TELEGRAM_BOT_TOKEN).toBeUndefined();
  expect(env.SOME_SECRET).toBeUndefined();
});
