import { describe, expect, test } from "bun:test";
import { ProjectCreatorAgent } from "../src/agents/project_creator/agent.ts";
import { RepositoryAllowlist } from "../src/config/allowlist.ts";
import { tmp } from "./helpers.ts";
import { join } from "node:path";

describe("project_creator roadmap issues", () => {
  test("roadmap issue body carries the automated-origin block like other agents", async () => {
    const issues: any[] = [];
    const gh: any = {
      paginate: async () => [], post: async () => ({}), delete: async () => ({}), get: async () => ({ items: [] }),
      createIssue: async (_r: string, o: any) => { issues.push(o); return { number: issues.length, html_url: `iu${issues.length}` }; },
    };
    const a = new ProjectCreatorAgent({
      githubClient: gh, allowlist: new RepositoryAllowlist(join(tmp(), "a.json")),
      telegram: { sendMessage: async () => true } as any, aiClient: null, targetOwner: "me",
    } as any);
    await a.createRoadmapBacklog({ full_name: "me/x" }, [{ title: "Feature", objective: "Do it" }]);
    expect(issues).toHaveLength(1);
    expect(issues[0].body).toContain("**Origem Automatizada**");
    expect(issues[0].body).toContain("- **Agente:** `project_creator`");
  });
});
