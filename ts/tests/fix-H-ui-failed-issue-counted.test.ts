import { describe, expect, test } from "bun:test";
import { InterfaceDeveloperAgent } from "../src/agents/interface_developer/agent.ts";
import { RepositoryAllowlist } from "../src/config/allowlist.ts";

describe("interface developer issue creation failure", () => {
  test("a failed UI issue is reported as failed, not as created", async () => {
    const telegram: any = { sendMessage: async () => true };
    const gh: any = {
      getRepo: async () => ({ language: "TypeScript", full_name: "me/r", default_branch: "main" }),
      getOpenIssues: async () => [{ title: "Fix layout", body: "", number: 1 }],
      pathExists: async () => false,
      createIssue: async () => { throw Object.assign(new Error("Validation Failed"), { status: 422 }); },
      get: async () => ({}), post: async () => ({}),
    };
    const a = new InterfaceDeveloperAgent({ githubClient: gh, allowlist: new RepositoryAllowlist("/nonexistent.json"), telegram, targetOwner: "me", aiClient: null } as any);
    (a as any).getAllowedRepositories = async () => ["me/r"];
    const r = await a.run() as any;
    expect(r.ui_issues_created).toEqual([]);
    expect(r.failed).toEqual([{ repository: "me/r", error: "issue creation failed" }]);
  });
});
