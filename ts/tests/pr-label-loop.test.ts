import { expect, test } from "bun:test";
import { join } from "node:path";
import { extractPrRefs } from "../src/webhooks/dispatcher.ts";
import { createApp } from "../src/webhooks/server.ts";
import { applyGate } from "../src/agents/pr_assistant/review-gate.ts";
import { ReviewRunner } from "../src/agents/pr_assistant/review-runner.ts";
import { acquirePrLock, BUSY_LABEL, releasePrLock } from "../src/agents/pr_assistant/pr-lock.ts";
import { tagNoCi } from "../src/agents/pr_assistant/agent-gates.ts";
import * as rv from "../src/agents/pr_assistant/review-verdict.ts";
import { testSettings, tmp } from "./helpers.ts";

const repo = "o/r";
const cleanPr = (labels: string[] = [], draft = false) => ({
  number: 7, title: "t", draft, mergeable: true, mergeable_state: "clean",
  created_at: "2020-01-01T00:00:00Z", updated_at: new Date().toISOString(),
  labels: labels.map((name) => ({ name })), user: { login: "juninmd" },
  head: { sha: "abc", ref: "f", repo: { full_name: repo } },
  base: { ref: "main", repo: { full_name: repo } },
}) as any;

/** Stateful fake GithubClient: records label writes and mutates the PR label set. */
function labelGh(pr: any) {
  const calls: string[] = [];
  const gh: any = {
    calls, pr,
    getPull: async () => pr,
    getLabels: async () => [],
    createLabel: async () => {},
    addLabelToPr: async (_p: any, l: string) => { calls.push(`add:${l}`); if (!pr.labels.some((x: any) => x.name === l)) pr.labels.push({ name: l }); return [true, "ok"]; },
    removeLabel: async (_p: any, l: string) => { calls.push(`remove:${l}`); pr.labels = pr.labels.filter((x: any) => x.name !== l); },
    createStatus: async () => {},
    setDraft: async () => {},
  };
  return gh;
}

test("webhook: bot label/assignee metadata events never re-enqueue PR jobs", async () => {
  const prPayload = { action: "labeled", repository: { full_name: repo }, pull_request: { number: 7 }, sender: { type: "Bot" } };
  for (const action of ["labeled", "unlabeled", "assigned", "review_requested", "edited", "converted_to_draft"]) {
    expect(extractPrRefs("pull_request", { ...prPayload, action })).toEqual([]);
  }
  for (const action of ["opened", "reopened", "synchronize"]) {
    expect(extractPrRefs("pull_request", { ...prPayload, action })).toEqual([`${repo}#7`]);
  }
  // A human marking a draft ready still enqueues; the bot's own ready_for_review does not self-trigger.
  expect(extractPrRefs("pull_request", { ...prPayload, action: "ready_for_review", sender: { type: "User", login: "juninmd" } })).toEqual([`${repo}#7`]);
  expect(extractPrRefs("pull_request", { ...prPayload, action: "ready_for_review" })).toEqual([]);
  const dir = tmp();
  const s = await testSettings({
    WEBHOOK_DATABASE_PATH: join(dir, "w.db"), GITHUB_WEBHOOK_SECRET: "shh",
    ADMIN_API_TOKEN: "tok", WORKER_ENABLED: "false", PRIORITIES_PATH: join(dir, "none.json"),
  });
  const app = createApp(s);
  app.store.initialize();
  const { createHmac } = await import("node:crypto");
  let n = 0;
  for (const action of ["labeled", "unlabeled", "labeled", "unlabeled", "labeled"]) {
    const body = JSON.stringify({ ...prPayload, action });
    const r = await app.fetch(new Request("http://x/webhooks/github", {
      method: "POST", body,
      headers: {
        "x-github-delivery": `d${++n}`, "x-github-event": "pull_request",
        "x-hub-signature-256": "sha256=" + createHmac("sha256", "shh").update(body).digest("hex"),
      },
    }));
    expect((await r.json()).pr_refs).toEqual([]);
  }
  expect(app.store.jobs.count()).toBe(0);
});

test("review labels: repeated/concurrent evaluations are idempotent, only present labels are touched", async () => {
  const pr = cleanPr(["REVIEW/needs-changes", "review/critical"]);
  const gh = labelGh(pr);
  const rr = new ReviewRunner({ gh, log: () => {}, forRepository: () => ({}) as any, active: true, budget: 1, waitSeconds: 0 });
  await rr.applyLabel(pr, rv.LABEL_APPROVED);
  await rr.applyLabel(pr, rv.LABEL_APPROVED);
  await Promise.all([rr.applyLabel(pr, rv.LABEL_APPROVED), rr.applyLabel(pr, rv.LABEL_APPROVED)]);
  expect(gh.calls).toEqual(["add:review/approved", "remove:review/needs-changes", "remove:review/critical"]);
  expect(pr.labels.map((l: any) => l.name)).toEqual(["review/approved"]);

  const empty = cleanPr([]), gh2 = labelGh(empty);
  const rr2 = new ReviewRunner({ gh: gh2, log: () => {}, forRepository: () => ({}) as any, active: true, budget: 1, waitSeconds: 0 });
  await rr2.applyLabel(empty, rv.LABEL_APPROVED);
  await rr2.applyLabel(empty, rv.LABEL_APPROVED);
  expect(gh2.calls).toEqual(["add:review/approved"]); // absent stale labels never get DELETE calls
});

test("review gate: repeated blocking/approving evaluations do not flip labels", async () => {
  const blocked = rv.mkVerdict({ verdict: rv.REQUEST_CHANGES, summary: "x", findings: [rv.mkFinding({ severity: "error", issue: "bad" })] });
  const approved = rv.mkVerdict({ verdict: rv.APPROVE, summary: "ok" });
  const p = cleanPr(["review/critical"]), gh = labelGh(p);
  await applyGate(p, gh, blocked, true, () => {});
  await applyGate(p, gh, blocked, true, () => {});
  expect(gh.calls).toEqual([]); // already draft+labeled, no new label event
  p.draft = true;
  const p2 = cleanPr(["review/critical"]), gh2 = labelGh(p2);
  await applyGate(p2, gh2, approved, true, () => {});
  await applyGate(p2, gh2, approved, true, () => {});
  expect(gh2.calls).toEqual(["remove:review/critical"]);
});

test("sem-ci and PR lease labels are only written when state changes", async () => {
  const p = cleanPr(["sem-ci"]), gh = labelGh(p);
  const agent: any = { githubClient: gh, log: () => {} };
  await tagNoCi(agent, p);
  await tagNoCi(agent, p);
  expect(gh.calls).toEqual([]);

  const busy = cleanPr([BUSY_LABEL]);
  busy.updated_at = new Date(Date.now() - 60_000).toISOString();
  const ghBusy = labelGh(busy);
  expect(await acquirePrLock(ghBusy, busy)).toBe(false);
  const stale = cleanPr([BUSY_LABEL]);
  stale.updated_at = new Date(Date.now() - 2 * 60 * 60_000).toISOString();
  const ghStale = labelGh(stale);
  expect(await acquirePrLock(ghStale, stale)).toBe(true);
  expect(ghStale.calls).toEqual([]); // stale takeover keeps the existing label
  const free = cleanPr([]), gh2 = labelGh(free);
  expect(await acquirePrLock(gh2, free)).toBe(true);
  expect(await acquirePrLock(gh2, free)).toBe(false);
  expect(gh2.calls).toEqual([`add:${BUSY_LABEL}`]);
  await releasePrLock(gh2, free);
  expect(gh2.calls).toEqual([`add:${BUSY_LABEL}`, `remove:${BUSY_LABEL}`]);
});
