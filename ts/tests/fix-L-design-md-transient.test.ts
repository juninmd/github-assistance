import { expect, test } from "bun:test";
import { InterfaceDeveloperAgent } from "../src/agents/interface_developer/agent.ts";
import { GithubError } from "../src/github/client.ts";
import { RepositoryAllowlist } from "../src/config/allowlist.ts";

const telegram: any = { sendMessage: async () => true };
const agentWith = (pathExists: (repo: string, path: string) => Promise<boolean>) => {
  const gh: any = {
    getRepo: async () => ({ language: "TypeScript", full_name: "me/r", default_branch: "main" }),
    getOpenIssues: async () => [],
    pathExists,
  };
  return new InterfaceDeveloperAgent({ githubClient: gh, allowlist: new RepositoryAllowlist("/nonexistent.json"), telegram, targetOwner: "me" } as any);
};

test("a transient API error on the DESIGN.md check does not request creating DESIGN.md", async () => {
  const a = agentWith(async () => { throw new GithubError(503, "503 upstream"); });
  const r = await a.analyzeUiNeeds("me/r");
  expect(r.improvements).toEqual([]);
});

test("a 404 on the DESIGN.md check still requests creating it", async () => {
  const a = agentWith(async () => false);
  const r = await a.analyzeUiNeeds("me/r");
  expect(r.improvements).toEqual(["Create DESIGN.md with design system documentation"]);
});
