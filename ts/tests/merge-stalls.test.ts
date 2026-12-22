/** Regressions behind "approved but never merged" private PRs and slow reviews (2026-12-22). */
import { expect, test } from "bun:test";
import { AutonomyPolicy } from "../src/config/autonomy.ts";
import { GithubError } from "../src/github/client.ts";
import { MergePolicy } from "../src/agents/pr_assistant/merge-policy.ts";
import { checkPipelineStatus } from "../src/agents/pr_assistant/pipeline.ts";
import { isBillingBlocked } from "../src/agents/pr_assistant/billing-gate.ts";
import { skipYoung, recordSkip } from "../src/agents/pr_assistant/agent-gates.ts";
import { alertChecksForbidden } from "../src/agents/pr_assistant/telegram-summary.ts";
import { makePrHandler } from "../src/webhooks/dispatcher.ts";
import { QueueWorker } from "../src/queue/worker.ts";
import { getJob, newStore, testSettings } from "./helpers.ts";

const PR = { number: 1, head: { sha: "a".repeat(40) }, base: { repo: { full_name: "juninmd/private" } } };
const gh = (over: Record<string, unknown>): any => ({ getCombinedStatus: async () => ({ statuses: [] }), getCheckRuns: async () => [], ...over });
const autonomy = new AutonomyPolicy("", "juninmd").forRepository("juninmd/private");
const evaluate = (status: any) => new MergePolicy().evaluate({ status, autonomy });
const refused = { id: 9, name: "build", status: "completed", conclusion: "failure", output: { summary: null, annotations_count: 1 } };

test("a job refused by the Actions budget is billing, not a code failure", async () => {
  const s = await checkPipelineStatus(gh({ getCheckRuns: async () => [refused], paginate: async () => [{ message: "The job was not started because an Actions budget is preventing further use." }] }), PR);
  expect(isBillingBlocked(s)).toBe(true);
  expect(evaluate(s).action).toBe("merge");
});
test("a real failure in the same shape still blocks the merge", async () => {
  const s = await checkPipelineStatus(gh({ getCheckRuns: async () => [refused], paginate: async () => [{ message: "Process completed with exit code 1." }] }), PR);
  expect(evaluate(s)).toMatchObject({ action: "blocked", reasons: ["checks_failed"] });
});
test("a missing App permission blocks with its own reason; other read errors stay retryable", async () => {
  const fail = (e: Error) => checkPipelineStatus(gh({ getCheckRuns: async () => { throw e; } }), PR);
  expect(evaluate(await fail(new GithubError(403, "403 Resource not accessible by integration")))).toEqual({ action: "blocked", reasons: ["checks_forbidden"] });
  expect(evaluate(await fail(new GithubError(403, "403 API rate limit exceeded"))).action).toBe("wait");
  expect(evaluate(await fail(new Error("socket closed"))).action).toBe("wait");
});
test("the owner is alerted only when permission is what blocks", async () => {
  const sent: string[] = [], tg = { sendMessage: async (t: string) => { sent.push(t); return true; } };
  await alertChecksForbidden({ blocked: [{ reason: "checks_failed" }] }, tg);
  expect(sent).toEqual([]);
  await alertChecksForbidden({ blocked: [{ reason: "checks_forbidden" }, { reason: "checks_forbidden" }] }, tg);
  expect(sent.length).toBe(1);
});

test("a PR opened a minute ago is re-checked when it reaches the minimum age, without spending retries", async () => {
  const results: any = { merged: [], blocked: [], skipped: [], pipeline_failures: [] };
  const pr = { ...PR, title: "t", created_at: new Date(Date.now() - 60_000).toISOString() };
  expect(skipYoung({ minPrAgeMinutes: 10, recordSkip } as any, pr, results, "juninmd/private")).toBe(true);
  const s = newStore(), [id] = s.enqueue("pr", "juninmd/private#1", {}, { now: 0, max_attempts: 1 });
  const handler = makePrHandler(await testSettings({ AUTOMATION_MODE: "autonomous" }), async () => results, async () => "tok");
  await new QueueWorker(s, handler, { clock: () => 1000 }).runOnce();
  const job = getJob(s, id);
  expect(job).toMatchObject({ status: "pending", attempts: 0, decision: "pr_too_young" });
  expect(job.next_run_at - 1000).toBeGreaterThan(530);
  expect(job.next_run_at - 1000).toBeLessThanOrEqual(540);
});

test("one long job does not hold back jobs that arrive later", async () => {
  const s = newStore(), started: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  s.enqueue("pr", "o/r#1", {}, { now: 0 });
  const w = new QueueWorker(s, async (j) => { started.push(j.key); if (j.key === "o/r#1") await gate; return { status: "succeeded" }; }, { limit: 2 });
  const loop = w.run(0.005);
  const until = async (n: number) => { for (let i = 0; i < 200 && started.length < n; i++) await Bun.sleep(5); };
  await until(1);
  s.enqueue("pr", "o/r#2", {}, { now: 0 });
  await until(2);
  expect(started).toEqual(["o/r#1", "o/r#2"]);
  w.stop(); release(); await loop;
  expect(s.list({}).every((j: any) => j.status === "succeeded")).toBe(true);
});
test("the loop never exceeds the concurrency limit", async () => {
  const s = newStore();
  for (const n of [1, 2, 3, 4, 5]) s.enqueue("pr", `o/r#${n}`, {}, { now: 0 });
  let active = 0, peak = 0, done = 0;
  const w = new QueueWorker(s, async () => { peak = Math.max(peak, ++active); await Bun.sleep(20); active--; done++; return { status: "succeeded" }; }, { limit: 2 });
  const loop = w.run(0.002);
  for (let i = 0; i < 200 && done < 5; i++) await Bun.sleep(5);
  w.stop(); await loop;
  expect(done).toBe(5); expect(peak).toBe(2);
});
