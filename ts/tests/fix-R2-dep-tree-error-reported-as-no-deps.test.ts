import { expect, test } from "bun:test";
import { DependencyManagerAgent } from "../src/agents/dependency_manager/agent.ts";
import { RepositoryAllowlist } from "../src/config/allowlist.ts";

// A transient tree-read error must surface as a failure, not as a clean "no dependencies" skip.
test("dependency_manager reports a tree read error as failed, not as no_dependencies", async () => {
  delete process.env.DEPENDENCY_DRY_RUN;
  const telegram: any = { sendMessage: async () => true };
  const gh: any = {
    getUserRepos: async () => [{ owner: { login: "me" }, full_name: "me/a" }],
    getRateLimit: async () => ({}),
    get: async () => ({ resources: { core: { remaining: 5000, limit: 5000, reset: 0 } } }),
    getRepo: async (n: string) => ({ full_name: n, name: n.split("/")[1], default_branch: "main" }),
    listContents: async () => { throw new Error("503 Service Unavailable"); },
  };
  const a = new DependencyManagerAgent({ githubClient: gh, allowlist: new RepositoryAllowlist("/nonexistent.json"), telegram, targetOwner: "me" } as any);
  (a as any).enforceRepositoryAllowlist = false;
  const r = await a.run();
  expect(r.failed.map((x: any) => x.repository)).toContain("me/a");
  expect(r.skipped.map((x: any) => x.repository)).not.toContain("me/a");
});
