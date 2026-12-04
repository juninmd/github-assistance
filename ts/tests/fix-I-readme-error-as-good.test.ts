import { describe, expect, test } from "bun:test";
import { ReadmeCuratorAgent } from "../src/agents/readme_curator/agent.ts";
import { RepositoryAllowlist } from "../src/config/allowlist.ts";

const telegram: any = { sendMessage: async () => true };
const base = (gh: any) => ({ githubClient: gh, allowlist: new RepositoryAllowlist("/nonexistent.json"), telegram, targetOwner: "me" });

describe("readme_curator error handling", () => {
  test("a failed README check is reported as failed, not as already_good", async () => {
    const repo = (n: string) => ({ owner: { login: "me" }, full_name: n, name: n.split("/")[1], default_branch: "main" });
    const gh: any = {
      getUserRepos: async () => [repo("me/boom")], getRepo: async (n: string) => repo(n),
      get: async () => ({ resources: { core: { remaining: 5000, limit: 5000, reset: 0 } } }),
      getReadme: async () => { throw new Error("boom"); },
      getPathCommits: async () => [],
    };
    const a = new ReadmeCuratorAgent(base(gh));
    a.createOpencodeTask = async () => { throw new Error("must not open a task for a failed check"); };
    const r = await a.run();
    expect(r.failed.map((f: any) => f.repository)).toEqual(["me/boom"]);
    expect(r.skipped.some((s: any) => s.reason === "already_good")).toBe(false);
  });
});
