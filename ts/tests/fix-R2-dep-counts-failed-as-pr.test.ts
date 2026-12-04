import { expect, test } from "bun:test";
import { DependencyManagerAgent } from "../src/agents/dependency_manager/agent.ts";
import { RepositoryAllowlist } from "../src/config/allowlist.ts";

// A repo whose opencode task failed must not be reported as an opened PR in the summary.
test("dependency_manager only counts opencode task_created outcomes as processed", async () => {
  delete process.env.DEPENDENCY_DRY_RUN;
  const telegram: any = { sendMessage: async () => true };
  const gh: any = {
    getUserRepos: async () => [{ owner: { login: "me" }, full_name: "me/a" }],
    getRateLimit: async () => ({}),
    get: async () => ({ resources: { core: { remaining: 5000, limit: 5000, reset: 0 } } }),
    getRepo: async (n: string) => ({ full_name: n, name: n.split("/")[1], default_branch: "main" }),
    getTreePaths: async () => ["package.json"],
  };
  const a = new DependencyManagerAgent({ githubClient: gh, allowlist: new RepositoryAllowlist("/nonexistent.json"), telegram, targetOwner: "me", enforceRepositoryAllowlist: false } as any);
  (a as any).enforceRepositoryAllowlist = false;
  a.createOpencodeTask = async () => ({ status: "failed", task_url: null, error: "boom" }) as any;
  const r = await a.run();
  expect(r.processed).toEqual([]);
  expect(r.failed.map((x: any) => x.repository)).toContain("me/a");
});
