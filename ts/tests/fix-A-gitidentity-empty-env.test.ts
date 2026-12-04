import { afterEach, beforeEach, expect, test } from "bun:test";
import { gitIdentity } from "../src/agents/pr_assistant/bot-identity.ts";

const keys = ["GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL"] as const;
const saved: Record<string, string | undefined> = {};
beforeEach(() => { for (const k of keys) { saved[k] = process.env[k]; delete process.env[k]; } });
afterEach(() => { for (const k of keys) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });

test("empty GIT_AUTHOR_NAME/EMAIL fall back to the bot login (git rejects an empty ident)", () => {
  process.env.GIT_AUTHOR_NAME = "";
  process.env.GIT_AUTHOR_EMAIL = "";
  expect(gitIdentity("juninmd-bot[bot]")).toEqual({ name: "juninmd-bot[bot]", email: "juninmd-bot[bot]@users.noreply.github.com" });
});

test("explicit GIT_AUTHOR_NAME/EMAIL still win over the login", () => {
  process.env.GIT_AUTHOR_NAME = "Bot";
  process.env.GIT_AUTHOR_EMAIL = "bot@example.com";
  expect(gitIdentity("juninmd-bot[bot]")).toEqual({ name: "Bot", email: "bot@example.com" });
});
