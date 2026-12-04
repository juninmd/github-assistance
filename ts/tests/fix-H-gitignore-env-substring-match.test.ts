import { describe, expect, test } from "bun:test";
import { SeniorDeveloperAnalyzer } from "../src/agents/senior_developer/analyzers.ts";

function analyzerWithGitignore(content: string) {
  const agent: any = {
    getRepositoryInfo: async () => ({ default_branch: "master" }),
    githubClient: { getContents: async (_r: string, p: string) => (p === ".gitignore" ? { content } : null) },
    log: () => {},
  };
  return new SeniorDeveloperAnalyzer(agent, () => null);
}

describe("gitignore .env check matches whole entries", () => {
  test("a .env.example entry does not hide a missing .env rule", async () => {
    const r = await analyzerWithGitignore("node_modules/\n.env.example\nsecrets\n").analyzeSecurity("me/r");
    expect(r.needs_attention).toBe(true);
    expect(r.issues).toContain("Missing .env in .gitignore");
  });
  test("an explicit .env entry is accepted", async () => {
    const r = await analyzerWithGitignore("node_modules/\n.env\nsecrets\n").analyzeSecurity("me/r");
    expect(r.issues ?? []).not.toContain("Missing .env in .gitignore");
  });
});
