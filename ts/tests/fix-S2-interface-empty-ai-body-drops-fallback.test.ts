import { describe, expect, test } from "bun:test";
import { InterfaceDeveloperAgent } from "../src/agents/interface_developer/agent.ts";
import { RepositoryAllowlist } from "../src/config/allowlist.ts";

const telegram: any = { sendMessage: async () => true };

describe("interface_developer empty AI body", () => {
  test("blank AI response keeps the '## Objective' fallback body", async () => {
    const created: any[] = [];
    const gh: any = {
      createIssue: async (_r: string, o: any) => { created.push(o); return { number: 1, html_url: "iu" }; },
      getRepo: async () => ({ language: "TypeScript", full_name: "me/r", default_branch: "main" }),
    };
    const a = new InterfaceDeveloperAgent({
      githubClient: gh, allowlist: new RepositoryAllowlist("/nonexistent.json"), telegram, targetOwner: "me",
      aiClient: { generate: async () => "   " },
    } as any);
    (a as any).log = () => {};
    (a as any).githubClient = gh;
    await a.createUiImprovementIssue("me/r", { improvements: ["Fix the layout"] });
    expect(created[0].body).toContain("## Objective");
    expect(created[0].body).toContain("- Fix the layout");
  });
});
