import { describe, expect, test } from "bun:test";
import { SeniorDeveloperAgent } from "../src/agents/senior_developer/agent.ts";
import { RepositoryAllowlist } from "../src/config/allowlist.ts";

const telegram: any = { sendMessage: async () => true };
const repo = { owner: { login: "me" }, full_name: "me/r", name: "r", default_branch: "main", language: "TypeScript", updated_at: "2026-01-01T00:00:00Z" };

describe("senior developer CI analysis", () => {
  test("a transient listContents error does not claim CI is missing", async () => {
    const gh: any = {
      getRepo: async () => repo,
      get: async () => ({ resources: { core: { remaining: 5000, limit: 5000, reset: 0 } } }),
      listContents: async (_r: string, path: string) => {
        if (path === ".github/workflows") throw Object.assign(new Error("HTTP 500"), { status: 500 });
        return ["src"].map((name) => ({ name }));
      },
      getContents: async () => null, pathExists: async () => false, getOpenIssues: async () => [],
    };
    const a = new SeniorDeveloperAgent({ githubClient: gh, allowlist: new RepositoryAllowlist("/nonexistent.json"), telegram, targetOwner: "me", aiClient: { generate: async () => "x" } } as any);
    (a as any).enforceRepositoryAllowlist = false;
    const r = await a.analyzer.analyzeCicd("me/r");
    expect(r.improvements).not.toContain("Set up GitHub Actions for CI/CD");
  });
});
