import { expect, test } from "bun:test";
import { SeniorDeveloperAgent } from "../src/agents/senior_developer/agent.ts";
import { ANALYSIS_METHODS } from "../src/agents/senior_developer/task-creator.ts";
import { RepositoryAllowlist } from "../src/config/allowlist.ts";

// S2: runOpencodeTask reports the PR as task_url; the summary must show it under "PRs abertas".
test("summary lists the PR URL returned by a task_created opencode run", async () => {
  const sent: string[] = [];
  const telegram: any = { sendMessage: async (m: string) => { sent.push(m); return true; } };
  const a = new SeniorDeveloperAgent({ githubClient: {} as any, allowlist: new RepositoryAllowlist("/nonexistent.json"), telegram, targetOwner: "me", aiClient: {} } as any);
  (a as any).enforceRepositoryAllowlist = false;
  for (const [analyze] of ANALYSIS_METHODS) (a.analyzer as any)[analyze] = async () => ({});
  (a.analyzer as any).analyzeSecurity = async () => ({ needs_attention: true, issues: ["secret in .env"] });
  a.taskCreator.createSecurityTask = async () => ({ status: "task_created", task_url: "https://github.com/o/r/pull/1", task_id: 1 });

  const results: Record<string, any> = { feature_tasks: [], security_tasks: [], cicd_tasks: [], tech_debt_tasks: [], modernization_tasks: [], performance_tasks: [], failed: [] };
  await (a as any).analyzeAndTask("o/r", results);
  await (a as any).sendSummary(results);

  expect(sent.at(-1)).toContain("PRs abertas");
  expect(sent.at(-1)).toContain('href="https://github.com/o/r/pull/1"');
});
