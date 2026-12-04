import { describe, expect, test } from "bun:test";
import { ProductManagerAgent } from "../src/agents/product_manager/agent.ts";
import { RepositoryAllowlist } from "../src/config/allowlist.ts";

const telegram: any = { sendMessage: async () => true };
const repoOf = (n: string) => ({ owner: { login: "me" }, full_name: n, name: n.split("/")[1], default_branch: "main", updated_at: "2026-01-01T00:00:00Z" });

describe("product_manager run() outcome", () => {
  const mk = (ocResult: any) => {
    const gh: any = { getUserRepos: async () => [repoOf("me/r")], getRepo: async () => ({ ...repoOf("me/r"), description: "d", language: "TS" }), getPathCommits: async () => [], getOpenIssues: async () => [], getPulls: async () => [] };
    const a = new ProductManagerAgent({ githubClient: gh, allowlist: new RepositoryAllowlist("/nonexistent.json"), telegram, targetOwner: "me", enforceRepositoryAllowlist: false, aiClient: { generate: async () => "{}" } } as any);
    (a as any).enforceRepositoryAllowlist = false; a.loadTaskInstructions = () => "i";
    a.runOpencodeOnRepo = async () => ocResult;
    (a as any).sendSummary = async () => {};
    return a;
  };
  test("a failed opencode run is recorded as failed, not processed", async () => {
    const r: any = await mk({ status: "opencode_failed", stderr: "boom" }).run();
    expect(r.processed).toEqual([]);
    expect(r.failed).toHaveLength(1);
    expect(r.failed[0]).toMatchObject({ repository: "me/r" });
  });
  test("a successful opencode run with a PR is recorded as processed", async () => {
    const r: any = await mk({ status: "success", pr_url: "https://github.com/me/r/pull/1" }).run();
    expect(r.failed).toEqual([]);
    expect(r.processed[0]).toMatchObject({ repository: "me/r", roadmap: { pr_url: "https://github.com/me/r/pull/1" } });
  });
});
