import { expect, test } from "bun:test";
import { DependencyManagerAgent } from "../src/agents/dependency_manager/agent.ts";
import { RepositoryAllowlist } from "../src/config/allowlist.ts";

const telegram: any = { sendMessage: async () => true };
const repo = { full_name: "me/big", name: "big", default_branch: "main" };

// A recursive tree truncated by GitHub drops root manifests; detection must still see the root package.json.
test("dependency detection reads root manifests even when the recursive tree is truncated", async () => {
  const gh: any = {
    getTreePaths: async () => ["src/deep/file.ts"],
    listContents: async (_r: string, path: string) => (path === "" ? [{ path: "package.json", type: "file" }] : null),
  };
  const agent: any = new DependencyManagerAgent({ githubClient: gh, allowlist: new RepositoryAllowlist("/nonexistent.json"), telegram, targetOwner: "me" } as any);
  const ecos: any[] = await agent.detect(repo);
  expect(ecos.some((e) => e.manifest.toLowerCase() === "package.json")).toBe(true);
});
