import { expect, test } from "bun:test";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { PRAssistantAgent } from "../src/agents/pr_assistant/agent.ts";
import * as rv from "../src/agents/pr_assistant/review-verdict.ts";
import { RepositoryAllowlist } from "../src/config/allowlist.ts";
import { fakePr, makeFakeGithub } from "./overhaul-helpers.ts";
import { tmp } from "./helpers.ts";

const results = () => ({ merged: [] as any[], pipeline_failures: [] as any[], skipped: [] as any[], blocked: [] as any[] });
function agent(gh: any, o: any = {}) {
  const pol = join(tmp(), "a.json");
  writeFileSync(pol, JSON.stringify({ defaults: { mode: "merge", merge: true, require_evidence: true } }));
  const tg: any = { sendMessage: async () => true, sendPrNotification: async () => {} };
  return new PRAssistantAgent({
    githubClient: gh, allowlist: new RepositoryAllowlist("/nonexistent.json"), telegram: tg,
    autonomyPolicyPath: pol, aiClient: null, opencodeReviewActive: false, requireReview: false,
    localChecks: async () => [true, "stub"], ...o,
  });
}

test("concurrent runs on the same PR cannot race labels or double-merge", async () => {
  const p = fakePr({});
  const gh = makeFakeGithub([p], { latencyMs: 1 });
  const a = agent(gh);
  const r1 = results(), r2 = results();
  await Promise.all([a.processPr(p, r1), a.processPr(p, r2)]);
  expect(gh.mergeCalls).toHaveLength(1);
  expect(r1.merged.length + r2.merged.length).toBe(1);
  expect([...r1.skipped, ...r2.skipped].some((x: any) => x.reason === "pr_busy")).toBe(true);
  expect(gh.labelEvents).toEqual([]); // no competing label writes from the duplicate run
});

test("per-run caches deduplicate repo and PR reads without changing merge decisions", async () => {
  const repo = "juninmd/cache-demo";
  const p1 = fakePr({ number: 1, repo, sha: "1".repeat(40) });
  const p2 = fakePr({ number: 2, repo, sha: "2".repeat(40) });
  const approved = (sha: string) => ({ user: { login: "juninmd-bot[bot]" }, body: rv.buildReviewComment(rv.mkVerdict({ verdict: rv.APPROVE, summary: "ok" }), sha), created_at: new Date().toISOString() });
  const gh = makeFakeGithub([p1, p2], { latencyMs: 1, comments: { 1: [approved(p1.head.sha)], 2: [approved(p2.head.sha)] } });
  const a = agent(gh, { requireReview: true, opencodeReviewActive: true });
  const r1 = results(), r2 = results();
  await a.processPr(p1, r1);
  await a.processPr(p2, r2);
  expect(r1.merged).toHaveLength(1);
  expect(r2.merged).toHaveLength(1);
  expect(gh.apiCounts.get("pathExists")).toBe(1); // AGENTS.md checked once per repo per run
  expect(gh.apiCounts.get("getCombinedStatus")).toBe(2); // once per PR, reused by tryMerge
  expect(gh.labelEvents.filter((e: any) => e.label === rv.LABEL_APPROVED)).toHaveLength(2);
});
