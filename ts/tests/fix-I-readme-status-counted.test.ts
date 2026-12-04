import { describe, expect, test } from "bun:test";
import { ReadmeCuratorAgent } from "../src/agents/readme_curator/agent.ts";
import { RepositoryAllowlist } from "../src/config/allowlist.ts";

const telegram: any = { sendMessage: async () => true };
const base = (gh: any) => ({ githubClient: gh, allowlist: new RepositoryAllowlist("/nonexistent.json"), telegram, targetOwner: "me" });
const repo = (n: string) => ({ owner: { login: "me" }, full_name: n, name: n.split("/")[1], default_branch: "main", archived: false, fork: false, updated_at: "2026-01-01T00:00:00Z" });

function agentWith(task: Record<string, unknown>) {
  const gh: any = { getUserRepos: async () => [repo("me/nodoc")], getRepo: async () => repo("me/nodoc"), get: async () => ({ resources: { core: { remaining: 5000, limit: 5000, reset: 0 } } }),
    getReadme: async () => null, getPathCommits: async () => [] };
  const a = new ReadmeCuratorAgent(base(gh));
  a.createOpencodeTask = async () => task as any;
  return a;
}

describe("readme_curator outcome routing", () => {
  test("a failed opencode task is reported as failed, not as an opened PR", async () => {
    const r = await agentWith({ status: "opencode_failed", task_url: null, error: "opencode run failed" }).run();
    expect(r.processed).toEqual([]);
    expect(r.failed).toEqual([{ repository: "me/nodoc", error: "opencode run failed" }]);
  });

  test("a task that opened no PR because one is already open is skipped", async () => {
    const r = await agentWith({ status: "pr_already_open", task_url: null }).run();
    expect(r.processed).toEqual([]);
    expect(r.skipped).toEqual([{ repository: "me/nodoc", reason: "pr_already_open" }]);
  });
});
