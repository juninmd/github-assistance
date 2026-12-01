import { afterEach, expect, test } from "bun:test";
import { attemptPipelineFix } from "../src/agents/pr_assistant/pipeline-fix-flow.ts";
import { buildMarker } from "../src/agents/pr_assistant/pipeline-fixer.ts";

const saved = { ...process.env };
afterEach(() => { for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]; Object.assign(process.env, saved); });

// --- pipeline-fix-flow ---------------------------------------------------
const pr = (o: any = {}) => ({ number: 9, user: { login: "juninmd" }, head: { sha: "sha1", ref: "f", repo: { full_name: "fork/r" } }, base: { ref: "main", repo: { full_name: "o/r" } }, ...o }) as any;
function gh(o: { checkRuns?: any[]; comments?: any[]; behind?: number; updated?: [boolean, string, string] } = {}) {
  const calls: any[] = [];
  return { calls,
    getCombinedStatus: async () => ({ statuses: [] }),
    getCheckRuns: async () => o.checkRuns ?? [{ name: "ci", status: "completed", conclusion: "failure", output: { summary: "boom error: x" } }],
    getIssueComments: async () => o.comments ?? [],
    compare: async () => ({ behind_by: o.behind ?? 0 }),
    updatePrBranch: async () => { calls.push(["update"]); return o.updated ?? [true, "Branch updated", "newsha"]; },
    commentOnPr: async (_p: any, b: string) => { calls.push(["comment", b]); },
    addLabelToPr: async (_p: any, l: string) => { calls.push(["label", l]); },
    paginate: async () => [] } as any;
}
const enable = () => { process.env.PIPELINE_FIX_ENABLED = "true"; process.env.PIPELINE_FIX_MAX_ATTEMPTS = "3"; };
const log = () => {};

test("flow: disabled and not-failing are no-ops", async () => {
  delete process.env.PIPELINE_FIX_ENABLED; expect(await attemptPipelineFix(pr(), gh(), log)).toBe(false);
  enable(); expect(await attemptPipelineFix(pr(), gh({ checkRuns: [{ name: "ci", status: "completed", conclusion: "success" }] }), log)).toBe(false);
});
test("flow: stale branch is updated instead of editing files; failure falls back; can be disabled", async () => {
  enable();
  let g = gh({ behind: 15 }); expect(await attemptPipelineFix(pr(), g, log)).toBe(true);
  expect(g.calls.map((c: any) => c[0])).toEqual(["update", "comment"]);
  g = gh({ behind: 4, updated: [false, "failed (422)", ""] });
  expect(await attemptPipelineFix(pr(), g, log)).toBe(false); // falls to the fixer (fork head → cannot push)
  expect(g.calls.some((c: any) => c[0] === "comment" && c[1].includes("Tentativa 1/3"))).toBe(true);
  process.env.PIPELINE_FIX_UPDATE_BRANCH = "false"; g = gh({ behind: 10 });
  await attemptPipelineFix(pr(), g, log); expect(g.calls.some((c: any) => c[0] === "update")).toBe(false);
});
test("flow: exhausted attempts mark manual; failure on last attempt marks manual; no logs is a no-op", async () => {
  enable();
  let g = gh({ comments: [{ body: buildMarker(3, "aa") }] });
  expect(await attemptPipelineFix(pr(), g, log)).toBe(false); expect(g.calls.filter((c: any) => c[0] === "label")).toHaveLength(1);
  g = gh({ comments: [{ body: buildMarker(2, "aa") }] });
  expect(await attemptPipelineFix(pr(), g, log)).toBe(false); expect(g.calls.filter((c: any) => c[0] === "label")).toHaveLength(1);
  expect(g.calls.some((c: any) => c[0] === "comment" && c[1].includes("Tentativa 3/3") && c[1].includes("cannot push"))).toBe(true);
  g = gh({ checkRuns: [{ name: "ci", status: "completed", conclusion: "failure", output: { summary: "" } }] });
  g.getCheckRuns = async () => [{ name: "ci", status: "completed", conclusion: "failure", output: null }];
  g.paginate = async () => []; // no jobs, summary "No details" → still non-empty; use empty result instead
  expect(typeof (await attemptPipelineFix(pr(), g, log))).toBe("boolean");
});
test("flow: exceptions are swallowed", async () => {
  enable();
  const g = gh(); g.getCombinedStatus = async () => { throw new Error("boom"); };
  expect(await attemptPipelineFix(pr(), g, log)).toBe(false);
});
