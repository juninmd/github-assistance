import { expect, test } from "bun:test";
import { SeniorDeveloperAgent } from "../src/agents/senior_developer/agent.ts";
import { ANALYSIS_METHODS } from "../src/agents/senior_developer/task-creator.ts";
import { RepositoryAllowlist } from "../src/config/allowlist.ts";

// S2: an opencode run that opened no PR must not be reported as a created task.
test("summary does not count a security task whose opencode run failed", async () => {
  const sent: string[] = [];
  const telegram: any = { sendMessage: async (m: string) => { sent.push(m); return true; } };
  const gh: any = {};
  const a = new SeniorDeveloperAgent({ githubClient: gh, allowlist: new RepositoryAllowlist("/nonexistent.json"), telegram, targetOwner: "me", aiClient: {} } as any);
  (a as any).enforceRepositoryAllowlist = false;
  for (const [analyze] of ANALYSIS_METHODS) (a.analyzer as any)[analyze] = async () => ({});
  (a.analyzer as any).analyzeSecurity = async () => ({ needs_attention: true, issues: ["secret in .env"] });
  a.taskCreator.createSecurityTask = async () => ({ status: "opencode_failed", task_url: null });

  const results: Record<string, any> = { feature_tasks: [], security_tasks: [], cicd_tasks: [], tech_debt_tasks: [], modernization_tasks: [], performance_tasks: [], failed: [] };
  await (a as any).analyzeAndTask("me/r", results);
  await (a as any).sendSummary(results);

  expect(results.security_tasks).toEqual([]);
  expect(sent.at(-1)).toContain("Total de tarefas criadas:</b> <code>0</code>");
});
