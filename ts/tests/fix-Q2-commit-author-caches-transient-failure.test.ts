import { expect, test } from "bun:test";
import { SecurityScannerAgent } from "../src/agents/security_scanner/agent.ts";
import { RepositoryAllowlist } from "../src/config/allowlist.ts";

// Q2: a transient API error must not pin "unknown" for the whole run; only successful lookups are cached.
test("getCommitAuthor retries a sha after a transient error instead of caching 'unknown'", async () => {
  let calls = 0;
  const gh: any = {
    get: async () => {
      calls++;
      if (calls === 1) throw new Error("HTTP 500");
      return { author: { login: "alice" } };
    },
  };
  const telegram: any = { sendMessage: async () => true };
  const a = new SecurityScannerAgent({ githubClient: gh, allowlist: new RepositoryAllowlist("/nonexistent.json"), telegram, targetOwner: "me" });
  const first = await a.getCommitAuthor("me/a", "abc123");
  const second = await a.getCommitAuthor("me/a", "abc123");
  expect(first).toBe("unknown");
  expect(second).toBe("alice");
  expect(calls).toBe(2);
});
