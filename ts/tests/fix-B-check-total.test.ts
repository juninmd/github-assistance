import { expect, test } from "bun:test";
import { checkPipelineStatus } from "../src/agents/pr_assistant/pipeline.ts";

const pr = { number: 1, head: { sha: "abc" }, base: { repo: { full_name: "owner/repo" } }, user: { login: "testuser" } } as any;
const gh = (statuses: any[], checkRuns: any[]) => ({ getCombinedStatus: async () => ({ statuses }), getCheckRuns: async () => checkRuns }) as any;
const run = (name: string, conclusion: string | null, o: any = {}) => ({ name, conclusion, status: conclusion ? "completed" : "in_progress", output: { summary: "x" }, html_url: "", ...o });

test("one check-run counts once in checks.total", async () => {
  const r = await checkPipelineStatus(gh([], [run("ci", "success")]), pr);
  expect(r.checks.total).toBe(1);
  expect(r.checks.success).toBe(1);
});

test("one failed, cancelled or pending check each count once", async () => {
  const r = await checkPipelineStatus(gh([], [run("a", "failure", { output: { summary: "boom" } }), run("b", "cancelled"), run("c", null)]), pr);
  expect(r.checks.total).toBe(3);
  expect(r.checks.failed).toBe(1);
  expect(r.checks.cancelled).toBe(1);
  expect(r.checks.pending).toBe(1);
});

test("one commit status counts once in checks.total", async () => {
  const r = await checkPipelineStatus(gh([{ context: "ci", state: "success", description: "ok" }], []), pr);
  expect(r.checks.total).toBe(1);
});
