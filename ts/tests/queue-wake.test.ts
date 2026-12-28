/** Webhook events wake a PR that is scheduled for later, without going around clock waits or widening who gets merged. */
import { createHmac } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "bun:test";
import { PRAssistantAgent } from "../src/agents/pr_assistant/agent.ts";
import { RepositoryAllowlist } from "../src/config/allowlist.ts";
import { RECHECK_SETTLE_SECONDS } from "../src/queue/store.ts";
import { QueueWorker, type Outcome } from "../src/queue/worker.ts";
import { makePrHandler } from "../src/webhooks/dispatcher.ts";
import { createApp } from "../src/webhooks/server.ts";
import { fakePr, makeFakeGithub } from "./overhaul-helpers.ts";
import { testSettings, tmp } from "./helpers.ts";

const REF = "juninmd/demo#1", SECRET = "shh";
const wait = (decision: string, seconds: number): Outcome => ({ status: "waiting", decision, next_action: "wait", retry_after_seconds: seconds });
const CHECKS = wait("checks_pending", 120), QUOTA = wait("rate_limited", 2400), YOUNG = wait("pr_too_young", 540);
const FAILED: Outcome = { status: "failed", decision: "failed", next_action: "retry", error: "model offline" };

const on = { repository: { full_name: "juninmd/demo" }, sender: { type: "User", login: "juninmd" } };
const pulls = { pull_requests: [{ number: 1 }] };
const EVENTS: Record<string, any> = {
  pull_request: { ...on, action: "synchronize", pull_request: { number: 1 } },
  issue_comment: { ...on, action: "created", issue: { number: 1, pull_request: {} }, comment: { body: "/merge" } },
  check_suite: { ...on, action: "completed", check_suite: pulls }, workflow_run: { ...on, action: "completed", workflow_run: pulls },
  check_run: { ...on, action: "completed", check_run: pulls }, status: { ...on, state: "success", ...pulls },
};
let delivery = 0;

/** App with one PR job driven through the real webhook endpoint; `t` counts seconds from now on the worker's clock. */
async function setup() {
  const dir = tmp(), base = Date.now() / 1000;
  const s = await testSettings({ WEBHOOK_DATABASE_PATH: join(dir, "w.db"), GITHUB_WEBHOOK_SECRET: SECRET, WORKER_ENABLED: "false", AUTOMATION_MODE: "autonomous", PRIORITIES_PATH: join(dir, "none.json") });
  const app = createApp(s);
  app.store.initialize();
  const jobs = app.store.jobs;
  const send = async (event: string, id = `w${++delivery}`) => {
    const body = JSON.stringify(EVENTS[event]);
    const r = await app.fetch(new Request("http://x/webhooks/github", { method: "POST", body, headers: { "x-github-delivery": id, "x-github-event": event, "x-hub-signature-256": "sha256=" + createHmac("sha256", SECRET).update(body).digest("hex") } }));
    expect(r.status).toBe(200);
  };
  const run = (handler: (job: any) => any, t: number) => new QueueWorker(jobs, handler, { clock: () => base + t }).runOnce();
  const job = () => jobs.list({ key: REF })[0]!;
  return { s, send, run, job, dueIn: () => job().next_run_at - Date.now() / 1000 };
}
/** Enqueues the PR and runs it once, so it ends up scheduled for later by `first`. */
async function scheduled(first: Outcome) {
  const q = await setup();
  await q.send("pull_request");
  expect(await q.run(() => first, 1)).toHaveLength(1);
  expect(q.dueIn()).toBeGreaterThan(55);
  return q;
}

test("a push or a person's comment runs a waiting PR now, with a fresh retry budget", async () => {
  for (const event of ["pull_request", "issue_comment"]) for (const first of [CHECKS, FAILED]) {
    const q = await scheduled(first);
    await q.send(event);
    expect(q.dueIn()).toBeLessThanOrEqual(0);
    expect(q.job().attempts).toBe(0);
  }
});

test("a finished CI run ends the wait for checks; a single job or status does not", async () => {
  for (const event of ["check_suite", "workflow_run"]) {
    const q = await scheduled(CHECKS);
    await q.send(event);
    expect(q.dueIn()).toBeLessThanOrEqual(RECHECK_SETTLE_SECONDS);
  }
  for (const event of ["check_run", "status"]) {
    const q = await scheduled(CHECKS);
    await q.send(event);
    expect(q.dueIn()).toBeGreaterThan(100);
  }
});

test("a burst of events becomes one run and cannot postpone it", async () => {
  const q = await scheduled(CHECKS);
  await q.send("check_suite");
  const due = q.job().next_run_at;
  for (let i = 0; i < 40; i++) await q.send(i % 2 ? "check_suite" : "workflow_run");
  expect(q.job().next_run_at).toBe(due);
  let runs = 0;
  const handler = () => { runs++; return CHECKS; };
  await q.run(handler, 22);
  await q.run(handler, 23);
  expect(runs).toBe(1);
});

test("a CI event does not cut the backoff of a failed run, so it cannot burn the retry budget", async () => {
  const q = await scheduled(FAILED);
  for (let i = 0; i < 10; i++) await q.send("check_suite");
  expect(q.dueIn()).toBeGreaterThan(55);
  expect(q.job()).toMatchObject({ status: "pending", attempts: 1 });
});

test("no event shortens a quota pause or the minimum age", async () => {
  for (const first of [QUOTA, YOUNG]) {
    const q = await scheduled(first), due = q.job().next_run_at;
    for (const event of Object.keys(EVENTS)) await q.send(event);
    expect(q.job().next_run_at).toBe(due);
    expect(await q.run(() => { throw new Error("must not run"); }, 500)).toEqual([]);
  }
});

test("an event during a run causes exactly one more run", async () => {
  const q = await setup();
  await q.send("pull_request");
  let runs = 0;
  const handler = async () => { if (++runs === 1) for (let i = 0; i < 10; i++) await q.send("check_suite"); return CHECKS; };
  await q.run(handler, 1);
  expect(q.dueIn()).toBeLessThanOrEqual(1);
  await q.run(handler, 2);
  expect(q.dueIn()).toBeGreaterThan(100);
  await q.run(handler, 3);
  expect(runs).toBe(2);
});

test("an event during a run that hits the quota does not cancel the pause", async () => {
  const q = await setup();
  await q.send("pull_request");
  await q.run(async () => { await q.send("pull_request"); return QUOTA; }, 1);
  expect(q.dueIn()).toBeGreaterThan(2300);
  expect(q.job().reprocess_pending).toBe(false);
});

test("a redelivered event does not wake the PR again", async () => {
  const q = await setup();
  await q.send("pull_request", "same");
  await q.run(() => CHECKS, 1);
  await q.send("pull_request", "same");
  expect(q.dueIn()).toBeGreaterThan(100);
});

/** Real PR Assistant over a simulated GitHub: by default CI is pending on the first run and green when the event arrives. */
async function wokenPr(over: Record<string, any>, first = "pending", comments: any[] = []) {
  const q = await setup(), dir = tmp(), pr = fakePr(over);
  let green = false, runs = 0;
  const gh = makeFakeGithub([pr], { checkRuns: () => !green && first === "unregistered" ? [] : [{ name: "ci", status: green ? "completed" : "in_progress", conclusion: green ? "success" : null, started_at: new Date().toISOString() }], comments: { 1: comments } });
  gh.getCommits = async () => [{ sha: pr.head.sha, commit: { committer: { date: new Date().toISOString() } } }];
  writeFileSync(join(dir, "a.json"), JSON.stringify({ defaults: { mode: "merge", merge: true, require_evidence: true } }));
  const handler = makePrHandler(q.s, async (_name, _s, o) => {
    runs++;
    return new PRAssistantAgent({
      githubClient: gh, allowlist: new RepositoryAllowlist("/nonexistent.json"), telegram: { sendMessage: async () => true, sendPrNotification: async () => {} } as any,
      autonomyPolicyPath: join(dir, "a.json"), aiClient: null, opencodeReviewActive: false, requireReview: false, localChecks: async () => [true, "stub"], prRef: o.prRef,
    }).run();
  }, async () => "tok");
  await q.send("pull_request");
  await q.run(handler, 1);
  const mergedBeforeCi = gh.mergeCalls.length;
  green = true; pr.updated_at = new Date(Date.now() - 600_000).toISOString();
  await q.send("check_suite");
  await q.run(handler, 22);
  return { mergedBeforeCi, merged: gh.mergeCalls.length, runs };
}

test("the owner's and the bot's PRs merge right after CI finishes", async () => {
  for (const login of ["juninmd", "juninmd-bot[bot]"]) expect(await wokenPr({ user: { login } })).toEqual({ mergedBeforeCi: 0, merged: 1, runs: 2 });
});

test("a push whose checks GitHub has not registered yet is not taken for a repository without CI", async () => {
  expect(await wokenPr({ updated_at: new Date().toISOString() }, "unregistered")).toEqual({ mergedBeforeCi: 0, merged: 1, runs: 2 });
});

test("an old /review or /merge does not make a fresh push merge before its checks exist; a new one for this head still counts", async () => {
  const at = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString(), fresh = { updated_at: new Date().toISOString() };
  const said = (body: string, days: number) => ({ body, created_at: at(days), user: { login: "juninmd" }, author_association: "OWNER" });
  const reviewed = { body: "<!-- opencode-review -->", created_at: at(6), user: { login: "juninmd-bot[bot]" } };
  expect(await wokenPr(fresh, "unregistered", [said("/review", 7), reviewed])).toMatchObject({ mergedBeforeCi: 0, merged: 1 });
  expect(await wokenPr(fresh, "unregistered", [said("/merge", 7)])).toMatchObject({ mergedBeforeCi: 0, merged: 1 });
  expect(await wokenPr(fresh, "unregistered", [said("/merge", -0.01)])).toMatchObject({ mergedBeforeCi: 1 });
});

test("while checks run, an answered /review or a /merge for an older head spends no review; a new one still does", async () => {
  const reviews = async (comments: any[]) => {
    const pr = fakePr(), dir = tmp();
    const gh = makeFakeGithub([pr], { checkRuns: () => [{ name: "ci", status: "in_progress", conclusion: null, started_at: new Date().toISOString() }], comments: { 1: comments } });
    gh.getCommits = async () => [{ sha: pr.head.sha, commit: { committer: { date: new Date().toISOString() } } }];
    writeFileSync(join(dir, "a.json"), JSON.stringify({ defaults: { mode: "merge", merge: true, require_evidence: true } }));
    const a = new PRAssistantAgent({
      githubClient: gh, allowlist: new RepositoryAllowlist("/nonexistent.json"), telegram: { sendMessage: async () => true, sendPrNotification: async () => {} } as any,
      autonomyPolicyPath: join(dir, "a.json"), aiClient: null, opencodeReviewActive: false, requireReview: false, localChecks: async () => [true, "stub"],
    });
    let ran = 0;
    a.reviews.runOpencodeReview = async () => { ran++; return "approved"; };
    const r: any = { merged: [], blocked: [], skipped: [], pipeline_failures: [] };
    await a.processPr(pr, r);
    expect(gh.mergeCalls.length).toBe(0);
    return ran;
  };
  const at = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
  const said = (body: string, days: number) => ({ body, created_at: at(days), user: { login: "juninmd" }, author_association: "OWNER" });
  const reviewed = { body: "<!-- opencode-review -->", created_at: at(6), user: { login: "juninmd-bot[bot]" } };
  expect(await reviews([said("/review", 7), reviewed])).toBe(0);
  expect(await reviews([said("/merge", 7)])).toBe(0);
  expect(await reviews([said("/review", 7), reviewed, said("/review", 0)])).toBe(1);
});

test("a check that fails while the review runs blocks the merge", async () => {
  const pr = fakePr(), dir = tmp(), realNow = Date.now;
  let conclusion = "success";
  const gh = makeFakeGithub([pr], { checkRuns: () => [{ name: "ci", status: "completed", conclusion }] });
  writeFileSync(join(dir, "a.json"), JSON.stringify({ defaults: { mode: "merge", merge: true, require_evidence: true } }));
  const a = new PRAssistantAgent({
    githubClient: gh, allowlist: new RepositoryAllowlist("/nonexistent.json"), telegram: { sendMessage: async () => true, sendPrNotification: async () => {} } as any,
    autonomyPolicyPath: join(dir, "a.json"), aiClient: null, opencodeReviewActive: false, requireReview: false, localChecks: async () => [true, "stub"],
  });
  a.reviews.runOpencodeReview = async () => { conclusion = "failure"; Date.now = () => realNow() + 300_000; return "approved"; };
  const r: any = { merged: [], blocked: [], skipped: [], pipeline_failures: [] };
  try { await a.processPr(pr as any, r); } finally { Date.now = realNow; }
  expect([gh.mergeCalls.length, r.blocked[0]?.reason]).toEqual([0, "checks_failed"]);
});

test("waking a PR never merges another author's PR or one held by do-not-merge", async () => {
  for (const login of ["dependabot[bot]", "google-labs-jules[bot]", "juninmd-bot", "rando"]) expect((await wokenPr({ user: { login } })).merged).toBe(0);
  for (const login of ["juninmd", "juninmd-bot[bot]"]) expect((await wokenPr({ user: { login }, labels: [{ name: "do-not-merge" }] })).merged).toBe(0);
});
