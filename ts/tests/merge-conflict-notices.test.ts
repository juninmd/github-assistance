/** Regressions seen when the private backlog was released (2026-12-22). */
import { expect, test } from "bun:test";
import { checkPipelineStatus } from "../src/agents/pr_assistant/pipeline.ts";
import { tryMerge } from "../src/agents/pr_assistant/merge-flow.ts";
import { MergePolicy } from "../src/agents/pr_assistant/merge-policy.ts";
import { BILLING_DISCLAIMER_MARKER } from "../src/agents/pr_assistant/billing-gate.ts";

const PR: any = { number: 1, title: "t", user: { login: "juninmd" }, html_url: "", mergeable: true, mergeable_state: "unstable", labels: [], head: { sha: "a".repeat(40), repo: { full_name: "o/r" } }, base: { ref: "main", repo: { full_name: "o/r" } } };
const run = (conclusion: string, started_at: string, name = "scan") => ({ name, status: "completed", conclusion, started_at, app: { slug: "github-actions" }, output: {} });
const status = (runs: any[]) => checkPipelineStatus({ getCombinedStatus: async () => ({ statuses: [] }), getCheckRuns: async () => runs } as any, PR);
const T1 = "2026-12-22T00:36:04Z", T2 = "2026-12-22T00:36:20Z";

test("a run cancelled by concurrency does not block when the same check ran again", async () => {
  expect((await status([run("success", T2), run("cancelled", T1)])).state).toBe("success");
  expect((await status([run("failure", T2), run("cancelled", T1)])).state).toBe("failure");
});
test("a cancelled run still blocks when it is the newest or the only one", async () => {
  expect((await status([run("success", T1), run("cancelled", T2)])).state).toBe("failure");
  expect((await status([run("success", T2, "other"), run("cancelled", T1)])).state).toBe("failure");
  expect((await status([run("cancelled", T2), run("cancelled", T1)])).state).toBe("failure");
});

async function mergeWith(result: [boolean, string]) {
  const posted: string[] = [];
  const gh: any = { getPull: async () => PR, pathExists: async () => true, getFiles: async () => [], commentOnPr: async (_: any, b: string) => { posted.push(b); }, getIssueComments: async () => [], mergePr: async () => result };
  const a: any = {
    githubClient: gh, autonomy: { forRepository: () => ({ mode: "merge", merge: true, require_evidence: true, required_checks: [] }) }, mergePolicy: new MergePolicy(), requireReview: false, simulationMode: false,
    evaluateComments: async () => [true, ""], localChecks: async () => [true, "stub"], recordBlocked: (r: any, _p: any, _r: string, reason: string) => r.blocked.push(reason), log: () => {}, telegram: { sendMessage: async () => true, sendPrNotification: async () => {} }, runCache: new Map(),
  };
  const s = { state: "success", has_evidence: true, billing_checks: ["build"], _fetchedAt: Date.now() }, results: any = { merged: [], blocked: [], skipped: [] };
  await tryMerge(a, PR, results, [], false, false, { status: s, commentsFresh: true });
  return { results, notice: posted.some((b) => b.includes(BILLING_DISCLAIMER_MARKER)) };
}
test("the 'merged without CI' notice is posted only when the merge happened", async () => {
  const failed = await mergeWith([false, "405 Pull Request has merge conflicts"]);
  expect(failed.results.skipped[0].reason).toBe("merge_failed"); expect(failed.notice).toBe(false);
  const ok = await mergeWith([true, "ok"]);
  expect(ok.results.merged).toHaveLength(1); expect(ok.notice).toBe(true);
});
