import { describe, expect, test } from "bun:test";
import { SeniorDeveloperTaskCreator } from "../src/agents/senior_developer/task-creator.ts";
import { loadTaskInstructions } from "../src/agents/core/utils.ts";

describe("senior_developer CI/CD task", () => {
  test("composed prompt does not ask the agent to create a GitHub Actions workflow file", () => {
    const sent: string[] = [];
    const agent: any = {
      loadTaskInstructions: (tpl: string, vars: Record<string, string>) => loadTaskInstructions("senior_developer", tpl, vars),
      createOpencodeTask: async (_r: string, instructions: string) => { sent.push(instructions); return {}; },
    };
    const creator = new SeniorDeveloperTaskCreator(agent);
    void creator.createCicdTask("me/app", { improvements: ["Set up GitHub Actions for CI/CD"] });
    const prompt = sent[0];
    expect(prompt).toBeDefined();
    // the policy block forbids workflow files, so the task must not instruct creating one
    expect(prompt).not.toMatch(/Create `\.github\/workflows\//);
    expect(prompt).not.toMatch(/Create a comprehensive PR with the complete CI\/CD setup/);
    expect(prompt).toContain("EXECUTION POLICY");
    expect(prompt).toContain("Never create, modify, or reference");
  });
});
