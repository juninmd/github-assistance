import { expect, test } from "bun:test";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { PRAssistantAgent } from "../src/agents/pr_assistant/agent.ts";
import { ReviewRunner } from "../src/agents/pr_assistant/review-runner.ts";
import * as rv from "../src/agents/pr_assistant/review-verdict.ts";
import { approvalState } from "../src/agents/pr_assistant/review-approval.ts";
import { makePrHandler } from "../src/webhooks/dispatcher.ts";
import { RepositoryAllowlist } from "../src/config/allowlist.ts";
import { fakePr, makeFakeGithub } from "./overhaul-helpers.ts";
import { testSettings, tmp } from "./helpers.ts";

const results = () => ({ merged: [] as any[], pipeline_failures: [] as any[], skipped: [] as any[], blocked: [] as any[] });
function agent(gh: any, o: any = {}) {
  const pol = join(tmp(), "a.json");
  writeFileSync(pol, JSON.stringify({ defaults: { mode: "merge", merge: true, require_evidence: true } }));
  const tg: any = { sendMessage: async () => true, sendPrNotification: async () => {} };
  return new PRAssistantAgent({
    githubClient: gh, allowlist: new RepositoryAllowlist("/nonexistent.json"), telegram: tg,
    autonomyPolicyPath: pol, aiClient: null, opencodeReviewActive: true, requireReview: true,
    localChecks: async () => [true, "stub"], ...o,
  });
}

test("eligible green PR with a zero-finding REQUEST_CHANGES verdict is normalized, labeled once and squash-merged", async () => {
  const p = fakePr({ user: { login: "juninmd-bot[bot]" } });
  const gh = makeFakeGithub([p]);
  const a = agent(gh);
  const raw = rv.mkVerdict({ verdict: rv.REQUEST_CHANGES, summary: "Encontrei pontos a corrigir.", findings: [] });
  a.reviews = new ReviewRunner({
    gh, log: () => {}, forRepository: (r) => a.autonomy.forRepository(r), active: true, budget: 5, waitSeconds: 0,
    reviewers: a.reviewers, review: async () => raw,
  });
  const r = results();
  await a.processPr(p, r);
  expect(r.merged).toHaveLength(1);
  expect(gh.mergeCalls).toEqual([{ number: 1, method: "squash", sha: p.head.sha }]);
  expect(gh.labelEvents).toEqual([{ pr: 1, action: "add", label: rv.LABEL_APPROVED }]);
  expect(p.labels.map((l: any) => l.name)).toEqual([rv.LABEL_APPROVED]);
  const reviewComment = gh.comments.get(1)?.find((c: any) => c.body.includes(rv.REVIEW_MARKER));
  expect(reviewComment?.body).toContain("**Veredito:** `APPROVE`");
  expect(reviewComment?.body).not.toContain("Nenhum detalhe adicional informado.");
  expect(gh.apiCounts.get("getCombinedStatus")).toBe(1); // status reused from processPr, not re-fetched in tryMerge
  expect(gh.apiCounts.get("getIssueComments")).toBe(1); // approval read from the fresh in-memory comment list
  expect(a.isTrusted("juninmd-bot[bot]")).toBe(true);
  expect(a.isTrusted("evil")).toBe(false);
});

test("legacy advisory REQUEST_CHANGES review comment is not blocking and stale label is healed on merge", async () => {
  const sha = "c".repeat(40);
  const legacy = rv.buildReviewComment(rv.mkVerdict({ verdict: rv.REQUEST_CHANGES, summary: "Encontrei pontos a corrigir.", findings: [] }), sha);
  expect(legacy).toContain("Comentário consultivo — não bloqueia o merge.");
  expect(approvalState([{ user: { login: "juninmd-bot[bot]" }, body: legacy }], sha, ["juninmd-bot[bot]"])).toBe("approved");
  const p = fakePr({ sha, labels: [{ name: rv.LABEL_CHANGES }] });
  const gh = makeFakeGithub([p], { comments: { 1: [{ user: { login: "juninmd-bot[bot]" }, body: legacy, created_at: "2026-12-19T16:07:49Z" }] } });
  const a = agent(gh);
  a.reviews = new ReviewRunner({
    gh, log: () => {}, forRepository: (r) => a.autonomy.forRepository(r), active: true, budget: 5, waitSeconds: 0,
    reviewers: a.reviewers, review: async () => { throw new Error("must not re-review an approved comment"); },
  });
  const r = results();
  await a.processPr(p, r);
  expect(r.merged).toHaveLength(1);
  expect(gh.labelEvents).toEqual([
    { pr: 1, action: "add", label: rv.LABEL_APPROVED },
    { pr: 1, action: "remove", label: rv.LABEL_CHANGES },
  ]);
  expect(p.labels.map((l: any) => l.name)).toEqual([rv.LABEL_APPROVED]);
});

test("blocked PRs skip with structured reasons and never merge", async () => {
  const old = process.env.PIPELINE_FIX_ENABLED;
  process.env.PIPELINE_FIX_ENABLED = "false";
  try {
    // Failing CI
    const fail = fakePr();
    const failGh = makeFakeGithub([fail], { checkRuns: () => [{ name: "ci", status: "completed", conclusion: "failure", output: { summary: "tests failed" } }] });
    const rf = results(); await agent(failGh).processPr(fail, rf);
    expect(failGh.mergeCalls).toHaveLength(0);
    expect(rf.pipeline_failures).toHaveLength(1);
    expect(rf.skipped.at(-1).reason).toBe("pipeline_failure");

    // Merge conflict
    const conflict = fakePr({ mergeable: false });
    const conflictGh = makeFakeGithub([conflict]);
    const rc = results(); await agent(conflictGh).processPr(conflict, rc);
    expect(conflictGh.mergeCalls).toHaveLength(0);
    expect(rc.skipped[0].reason).toBe("has_conflicts");
    expect(conflictGh.labelEvents).toEqual([{ pr: 1, action: "add", label: "needs-manual-conflict-resolution" }]);

    // Owner hold label: skipped before any API mutation
    const held = fakePr({ labels: [{ name: "do-not-merge" }] });
    const heldGh = makeFakeGithub([held]);
    const rh = results(); await agent(heldGh).processPr(held, rh);
    expect(heldGh.mergeCalls).toHaveLength(0);
    expect(rh.skipped[0].reason).toBe("merge_block_label: do-not-merge");
    expect(heldGh.labelEvents).toEqual([]);

    // Missing review
    const noReview = fakePr();
    const noReviewGh = makeFakeGithub([noReview]);
    const a = agent(noReviewGh);
    a.reviews.runOpencodeReview = async () => "unreviewed";
    const rn = results(); await a.processPr(noReview, rn);
    expect(noReviewGh.mergeCalls).toHaveLength(0);
    expect(rn.skipped[0].reason).toBe("review_unavailable");
  } finally {
    if (old === undefined) delete process.env.PIPELINE_FIX_ENABLED; else process.env.PIPELINE_FIX_ENABLED = old;
  }
});

test("finalizeVerdict enforces verdict/findings coherence at every boundary", () => {
  const zero = rv.mkVerdict({ verdict: rv.REQUEST_CHANGES, summary: "Encontrei pontos a corrigir.", findings: [] });
  expect(rv.finalizeVerdict(zero).verdict).toBe(rv.APPROVE);
  const warn = rv.mkVerdict({ verdict: rv.REQUEST_CHANGES, summary: "s", findings: [rv.mkFinding({ severity: "warn", issue: "w" })] });
  expect(rv.finalizeVerdict(warn).verdict).toBe(rv.APPROVE);
  const err = rv.mkVerdict({ verdict: rv.APPROVE, summary: "ok", findings: [rv.mkFinding({ severity: "error", issue: "e" })] });
  expect(rv.finalizeVerdict(err).verdict).toBe(rv.REQUEST_CHANGES);
  const blocked = rv.mkVerdict({ verdict: rv.REQUEST_CHANGES, summary: "s", findings: [rv.mkFinding({ severity: "error", issue: "e" })] });
  expect(rv.finalizeVerdict(blocked)).toBe(blocked);
});

test("dispatcher queue classifies transient PR waits for retry", async () => {
  const s = await testSettings({ AUTOMATION_MODE: "autonomous" });
  const job: any = { key: "a/b#1", payload: {} };
  const run = (result: any) => makePrHandler(s, async () => result, async () => "tok")(job);
  expect(await run({ skipped: [{ reason: "checks_pending" }] })).toMatchObject({ status: "failed", next_action: "retry" });
  expect(await run({ skipped: [{ reason: "pipeline_pending" }] })).toMatchObject({ status: "failed", next_action: "retry" });
  expect(await run({ blocked: [{ reason: "checks_pending|no_evidence" }] })).toMatchObject({ status: "failed", next_action: "retry" });
  expect(await run({ skipped: [{ reason: "has_conflicts" }] })).toMatchObject({ status: "succeeded", decision: "succeeded" });
});
