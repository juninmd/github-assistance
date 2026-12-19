import { afterEach, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { join } from "node:path";
import { reconcileLabels, desiredReviewLabels } from "../src/agents/core/label-reconcile.ts";
import { applyGate } from "../src/agents/pr_assistant/review-gate.ts";
import { handlePipelineAndSkip } from "../src/agents/pr_assistant/agent-gates.ts";
import { buildMarker } from "../src/agents/pr_assistant/pipeline-fixer.ts";
import * as rv from "../src/agents/pr_assistant/review-verdict.ts";
import { extractPrRefs, GATE_CONTEXT } from "../src/webhooks/dispatcher.ts";
import { createApp } from "../src/webhooks/server.ts";
import { fakePr, makeFakeGithub } from "./overhaul-helpers.ts";
import { testSettings, tmp } from "./helpers.ts";

const LABELS = { approved: rv.LABEL_APPROVED, changes: rv.LABEL_CHANGES, critical: rv.LABEL_CRITICAL };
const OWNED = [rv.LABEL_APPROVED, rv.LABEL_CHANGES, rv.LABEL_CRITICAL];
const saved = { ...process.env };
afterEach(() => { for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]; Object.assign(process.env, saved); });

test("desired-state labels converge once: repeated blocked/approved evaluations produce 0 extra writes and no flip-flops", async () => {
  const p = fakePr({ labels: [{ name: rv.LABEL_CHANGES }] });
  const gh = makeFakeGithub([p]);
  const blocked = rv.mkVerdict({ verdict: rv.REQUEST_CHANGES, summary: "x", findings: [rv.mkFinding({ severity: "error", issue: "bad" })] });
  const approved = rv.mkVerdict({ verdict: rv.APPROVE, summary: "ok" });
  for (let i = 0; i < 6; i++) {
    await reconcileLabels(gh, p, desiredReviewLabels(false, true, LABELS), OWNED, rv.LABEL_COLORS);
    await applyGate(p, gh, blocked, true, () => {});
  }
  expect(gh.labelEvents).toEqual([{ pr: 1, action: "add", label: rv.LABEL_CRITICAL }]);
  const sinceBlocked = gh.labelEvents.length;
  for (let i = 0; i < 6; i++) {
    await reconcileLabels(gh, p, desiredReviewLabels(true, false, LABELS), OWNED, rv.LABEL_COLORS);
    await applyGate(p, gh, approved, true, () => {});
  }
  expect(gh.labelEvents.slice(sinceBlocked)).toEqual([
    { pr: 1, action: "add", label: rv.LABEL_APPROVED },
    { pr: 1, action: "remove", label: rv.LABEL_CHANGES },
    { pr: 1, action: "remove", label: rv.LABEL_CRITICAL },
  ]);
  const settled = gh.labelEvents.length;
  for (let i = 0; i < 4; i++) {
    await reconcileLabels(gh, p, [rv.LABEL_APPROVED], OWNED, rv.LABEL_COLORS);
    await applyGate(p, gh, approved, true, () => {});
  }
  expect(gh.labelEvents.length).toBe(settled);
  expect(p.labels.map((l: any) => l.name)).toEqual([rv.LABEL_APPROVED]);
});

test("concurrent label reconciliation from parallel runs is serialized and idempotent", async () => {
  const p = fakePr({ labels: [{ name: rv.LABEL_CHANGES }, { name: rv.LABEL_CRITICAL }] });
  const gh = makeFakeGithub([p]);
  const run = () => reconcileLabels(gh, p, [rv.LABEL_APPROVED], OWNED, rv.LABEL_COLORS);
  await Promise.all(Array.from({ length: 12 }, run));
  expect(gh.labelEvents).toEqual([
    { pr: 1, action: "add", label: rv.LABEL_APPROVED },
    { pr: 1, action: "remove", label: rv.LABEL_CHANGES },
    { pr: 1, action: "remove", label: rv.LABEL_CRITICAL },
  ]);
  await Promise.all(Array.from({ length: 12 }, run));
  expect(gh.labelEvents).toHaveLength(3);
  expect(p.labels.map((l: any) => l.name)).toEqual([rv.LABEL_APPROVED]);
});

test("bot-originated webhook events never re-trigger PR jobs across all supported triggers", async () => {
  const repo = "o/r";
  const base = { repository: { full_name: repo }, pull_request: { number: 7 }, issue: { number: 7, pull_request: {} } };
  expect(extractPrRefs("pull_request", { ...base, action: "ready_for_review", sender: { type: "Bot", login: "juninmd-bot[bot]" } })).toEqual([]);
  expect(extractPrRefs("pull_request_review", { ...base, action: "submitted", sender: { type: "Bot" }, review: { body: "<!-- opencode-review -->" } })).toEqual([]);
  expect(extractPrRefs("issue_comment", { ...base, action: "created", sender: { type: "User", login: "juninmd" }, comment: { body: "<!-- pr-merged -->\n🎉" } })).toEqual([]);
  expect(extractPrRefs("status", { ...base, context: GATE_CONTEXT, state: "success", sender: { type: "Bot" }, pull_requests: [{ number: 7 }] })).toEqual([]);
  expect(extractPrRefs("check_run", { ...base, action: "in_progress", check_run: { pull_requests: [{ number: 7 }] } })).toEqual([]);
  expect(extractPrRefs("check_run", { ...base, action: "completed", check_run: { pull_requests: [{ number: 7 }] } })).toEqual([`${repo}#7`]);
  expect(extractPrRefs("collector", {} as any)).toEqual([]);

  const dir = tmp();
  const s = await testSettings({ WEBHOOK_DATABASE_PATH: join(dir, "w.db"), GITHUB_WEBHOOK_SECRET: "shh", WORKER_ENABLED: "false", PRIORITIES_PATH: join(dir, "p.json") });
  const app = createApp(s); app.store.initialize();
  const sign = (b: string) => "sha256=" + createHmac("sha256", "shh").update(b).digest("hex");
  let n = 0;
  const post = async (event: string, payload: any) => {
    const body = JSON.stringify(payload);
    const r = await app.fetch(new Request("http://x/webhooks/github", { method: "POST", body, headers: { "x-github-delivery": `d${++n}`, "x-github-event": event, "x-hub-signature-256": sign(body) } }));
    return r.json() as Promise<any>;
  };
  for (let i = 0; i < 12; i++) {
    await post("pull_request", { ...base, action: i % 2 ? "labeled" : "unlabeled", sender: { type: "Bot" }, label: { name: "bot/busy" } });
    await post("pull_request", { ...base, action: "ready_for_review", sender: { type: "Bot" } });
    await post("pull_request_review", { ...base, action: "submitted", sender: { type: "Bot" }, review: { body: "<!-- opencode-review -->" } });
    await post("issue_comment", { ...base, action: "created", sender: { type: "User", login: "juninmd" }, comment: { body: "<!-- pipeline-pending -->" } });
    await post("status", { ...base, context: GATE_CONTEXT, state: "success", sender: { type: "Bot" }, pull_requests: [{ number: 7 }] });
  }
  expect(app.store.jobs.count()).toBe(0);
  const human = await post("check_run", { ...base, action: "completed", sender: { type: "User", login: "juninmd" }, check_run: { pull_requests: [{ number: 7 }] } });
  expect(human.pr_refs).toEqual([`${repo}#7`]);
  expect(app.store.jobs.count()).toBe(1);
});

test("pipeline lease no longer churns bot/busy labels", async () => {
  process.env.PIPELINE_FIX_ENABLED = "true";
  process.env.PIPELINE_FIX_MAX_ATTEMPTS = "1";
  const p = fakePr({});
  const sha = p.head.sha;
  const gh = makeFakeGithub([p], { comments: { 1: [{ body: buildMarker(1, sha) }] } });
  const a: any = { githubClient: gh, simulationMode: false, log: () => {}, recordSkip: (r: any, n: number, t: string, repo: string, reason: string) => r.skipped.push({ pr: n, title: t, repository: repo, reason }) };
  const r = { merged: [], pipeline_failures: [], skipped: [], blocked: [] } as any;
  const skipped = await handlePipelineAndSkip(a, p, r, [{ body: buildMarker(1, sha) }], { state: "failure", failed_checks: [{ context: "ci", description: "boom" }] });
  expect(skipped).toBe(true);
  expect(r.skipped[0].reason).toBe("pipeline_failure");
  expect(gh.labelEvents.some((e: any) => e.label === "bot/busy")).toBe(false);
});
