#!/usr/bin/env bun
/**
 * Reproducible overhaul benchmark:
 *   bun scripts/overhaul-benchmark.ts --out after.json --label after
 *   bun scripts/overhaul-benchmark.ts --compare before.json after.json
 * Only imports public modules that exist on baseline master and on the overhaul, so the same file runs on both trees.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { PRAssistantAgent } from "../src/agents/pr_assistant/agent.ts";
import { ReviewRunner } from "../src/agents/pr_assistant/review-runner.ts";
import { handlePipelineAndSkip } from "../src/agents/pr_assistant/agent-gates.ts";
import { buildMarker } from "../src/agents/pr_assistant/pipeline-fixer.ts";
import * as rv from "../src/agents/pr_assistant/review-verdict.ts";
import { extractPrRefs } from "../src/webhooks/dispatcher.ts";
import { RepositoryAllowlist } from "../src/config/allowlist.ts";

const GATE_CONTEXT = "github-assistance/review";
type LabelEv = { pr: number; action: "add" | "remove"; label: string };
const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;
const noop = () => {};

function makePr(n: number, repo: string, sha: string, o: Record<string, any> = {}) {
  return {
    number: n, title: `PR #${n}`, html_url: `https://github.com/${repo}/pull/${n}`, state: "open", draft: false,
    mergeable: true, mergeable_state: "clean", created_at: "2020-01-01T00:00:00Z", updated_at: new Date().toISOString(),
    labels: [], assignees: [{ login: "juninmd" }], requested_reviewers: [{ login: "juninmd" }], user: { login: "juninmd" },
    additions: 2, deletions: 1, head: { sha, ref: "feature", repo: { full_name: repo } },
    base: { ref: "main", sha: "b".repeat(40), repo: { full_name: repo } }, ...o,
  };
}

function fakeGithub(prs: any[], o: { latencyMs: number; comments?: Record<number, any[]>; failed?: boolean }) {
  const deadline = { ms: 0 };
  const labelEvents: LabelEv[] = [], mergeCalls: number[] = [], calls: Record<string, number> = {};
  const comments = new Map<number, any[]>();
  for (const p of prs) comments.set(p.number, [...(o.comments?.[p.number] ?? [])]);
  const repoLabels = new Map<string, Set<string>>();
  const byNumber = new Map(prs.map((p) => [p.number, p]));
  const call = async <T>(name: string, fn: () => T): Promise<T> => {
    calls[name] = (calls[name] ?? 0) + 1;
    if (o.latencyMs) await Bun.sleep(o.latencyMs);
    return fn();
  };
  const addLabel = (pr: any, label: string) => {
    labelEvents.push({ pr: pr.number, action: "add", label });
    if (!pr.labels.some((l: any) => (l.name ?? l).toLowerCase() === label.toLowerCase())) pr.labels.push({ name: label });
  };
  const gh: any = {
    labelEvents, mergeCalls, calls, comments,
    getPull: (_repo: string, n: number) => call("getPull", () => { const p = byNumber.get(n); if (!p) throw new Error("404"); return p; }),
    getIssueComments: (_repo: string, n: number) => call("getIssueComments", () => comments.get(n) ?? []),
    commentOnPr: (pr: any, body: string) => call("commentOnPr", () => {
      const list = comments.get(pr.number) ?? [];
      list.push({ user: { login: "juninmd-bot[bot]" }, body, created_at: new Date().toISOString() });
      comments.set(pr.number, list); return {};
    }),
    createReview: () => call("createReview", () => ({})),
    getReviewComments: () => call("getReviewComments", () => []),
    getCombinedStatus: () => call("getCombinedStatus", () => ({ statuses: o.failed ? [{ state: "failure", context: "ci", description: "boom" }] : [] })),
    getCheckRuns: () => call("getCheckRuns", () => (o.failed ? [] : [{ name: "ci", status: "completed", conclusion: "success" }])),
    getLabels: (repo: string) => call("getLabels", () => [...(repoLabels.get(repo) ?? [])].map((name) => ({ name }))),
    createLabel: (repo: string, x: { name: string }) => call("createLabel", () => { const s = repoLabels.get(repo) ?? new Set(); s.add(x.name); repoLabels.set(repo, s); return {}; }),
    addLabelToPr: (pr: any, label: string) => call("addLabelToPr", () => { addLabel(pr, label); return [true, "ok"]; }),
    addLabelsToPr: (pr: any, labels: string[]) => call("addLabelsToPr", () => { for (const l of labels) addLabel(pr, l); return [true, "ok"]; }),
    removeLabel: (pr: any, label: string) => call("removeLabel", () => {
      labelEvents.push({ pr: pr.number, action: "remove", label });
      pr.labels = pr.labels.filter((l: any) => (l.name ?? l).toLowerCase() !== label.toLowerCase());
    }),
    createStatus: () => call("createStatus", () => ({})),
    setDraft: (pr: any, d: boolean) => call("setDraft", () => { pr.draft = d; return {}; }),
    pathExists: () => call("pathExists", () => true),
    getFiles: () => call("getFiles", () => [{ filename: "a.ts", status: "modified", patch: "@@ -1 +1 @@\n-old\n+new" }]),
    getContents: () => call("getContents", () => null),
    getCommits: () => call("getCommits", () => [{ sha: prs[0]?.head.sha ?? "a", commit: { committer: { date: "2020-01-01T00:00:00Z" } } }]),
    compare: () => call("compare", () => ({ behind_by: 0 })),
    acceptReviewSuggestions: () => call("acceptReviewSuggestions", () => [true, "none", 0]),
    addAssigneeToPr: () => call("addAssigneeToPr", () => [true, "ok"]),
    requestReviewerOnPr: () => call("requestReviewerOnPr", () => [true, "ok"]),
    updatePrBranch: () => call("updatePrBranch", () => [false, "not behind", ""]),
    mergePr: (pr: any, method = "squash") => call("mergePr", () => {
      mergeCalls.push(pr.number);
      if (pr.merged) return [false, "405 already merged"];
      pr.merged = true; pr.merged_at = new Date().toISOString(); return [true, "Merged successfully"];
    }),
    paginate: () => call("paginate", () => []),
  };
  void deadline;
  return gh;
}

function makeAgent(gh: any, opts: { review?: (pr: any) => Promise<any>; requireReview?: boolean } = {}) {
  const tg: any = { sendMessage: async () => true, sendPrNotification: async () => {} };
  const a = new PRAssistantAgent({
    githubClient: gh, allowlist: new RepositoryAllowlist("/nonexistent.json"), telegram: tg, targetOwner: "juninmd",
    autonomyPolicyPath: "", aiClient: null, opencodeReviewActive: true, requireReview: opts.requireReview ?? true,
    minPrAgeMinutes: 0, localChecks: async () => [true, "stub"],
  });
  if (opts.review) {
    a.reviews = new ReviewRunner({
      gh, log: noop, forRepository: () => a.autonomy.forRepository("juninmd/bench") as any, active: true,
      budget: 100, waitSeconds: 0, concurrency: 4, reviewers: a.reviewers, review: async (_g: any, pr: any) => opts.review!(pr),
    });
  }
  return a;
}

const totalCalls = (calls: Record<string, number>) => Object.values(calls).reduce((a, b) => a + b, 0);
function flipFlops(events: LabelEv[]): number {
  const last = new Map<string, "add" | "remove">();
  let flips = 0;
  for (const e of events) {
    const k = `${e.pr}:${e.label.toLowerCase()}`;
    if (e.action === "add" && last.get(k) === "remove") flips++;
    last.set(k, e.action);
  }
  return flips;
}

async function mainScenario(latencyMs: number) {
  const prs: any[] = [], comments: Record<number, any[]> = {};
  let n = 100;
  for (let repoIdx = 0; repoIdx < 4; repoIdx++) {
    const repo = `juninmd/bench-${repoIdx}`;
    for (let k = 0; k < 2; k++) {
      const num = ++n, sha = (num.toString(16).padStart(40, "a")).slice(0, 40);
      prs.push({ kind: "malformed", pr: makePr(num, repo, sha, { review_comments: 0, comments: 0 }) });
    }
    const num = ++n, sha = (num.toString(16).padStart(40, "b")).slice(0, 40);
    const approvedBody = rv.buildReviewComment(rv.mkVerdict({ verdict: rv.APPROVE, summary: "ok" }), sha);
    comments[num] = [{ user: { login: "juninmd-bot[bot]" }, body: approvedBody, created_at: "2026-12-19T00:00:00Z" }];
    prs.push({ kind: "approved", pr: makePr(num, repo, sha, { labels: [{ name: rv.LABEL_APPROVED }], review_comments: 0, comments: 0 }) });
  }
  const list = prs.map((p) => p.pr);
  const gh = fakeGithub(list, { latencyMs, comments });
  const malformed = rv.mkVerdict({ verdict: rv.REQUEST_CHANGES, summary: "Encontrei pontos a corrigir.", findings: [] });
  const a = makeAgent(gh, { review: async () => malformed });
  const results = { merged: [] as any[], pipeline_failures: [] as any[], skipped: [] as any[], blocked: [] as any[] };
  const t0 = performance.now();
  const queue = [...list];
  const worker = async () => { for (let p = queue.shift(); p; p = queue.shift()) await a.processPr(p, results); };
  await Promise.all(Array.from({ length: 5 }, worker));
  const wall = performance.now() - t0;
  const eligible = prs.length, merged = results.merged.length;
  return {
    prs: eligible, eligible_prs: eligible, merged, eligible_merged: merged,
    label_mutations: gh.labelEvents.length, flip_flops: flipFlops(gh.labelEvents),
    api_calls: totalCalls(gh.calls), api_calls_by_method: gh.calls, api_calls_per_pr: round(totalCalls(gh.calls) / eligible, 2), wall_ms: round(wall),
  };
}

async function loopScenario(latencyMs: number) {
  const list = Array.from({ length: 4 }, (_, i) => makePr(500 + i, "juninmd/loop", String(i + 1).padStart(40, "c")));
  const gh = fakeGithub(list, { latencyMs });
  const blocked = rv.mkVerdict({ verdict: rv.REQUEST_CHANGES, summary: "bug", findings: [rv.mkFinding({ file: "a.ts", line: 1, severity: "error", issue: "real bug", evidence: "new" })] });
  const t0 = performance.now();
  for (const pr of list) {
    const rr = new ReviewRunner({
      gh, log: noop, forRepository: () => ({ mode: "merge", merge: true, max_attempts: 3, require_evidence: true, required_checks: [], allowed_paths: [] }) as any,
      active: true, budget: 30, waitSeconds: 0, reviewers: ["juninmd-bot[bot]", "juninmd"], review: async () => blocked,
    });
    for (let i = 0; i < 5; i++) await rr.runOpencodeReview(pr, [], { force: true });
  }
  const wall = performance.now() - t0;
  return {
    prs: list.length, evaluations: list.length * 5, label_mutations: gh.labelEvents.length,
    flip_flops: flipFlops(gh.labelEvents), api_calls: totalCalls(gh.calls), wall_ms: round(wall),
  };
}

function webhookScenario() {
  const perPr = 3; // bot events that create self-trigger loops on baseline
  let loopTriggers = 0, events = 0;
  for (let i = 0; i < 12; i++) {
    const repo = `juninmd/bench-${i % 4}`;
    const payloads: [string, any][] = [
      ["pull_request", { action: "ready_for_review", repository: { full_name: repo }, pull_request: { number: 100 + i }, sender: { type: "Bot", login: "juninmd-bot[bot]" } }],
      ["pull_request_review", { action: "submitted", repository: { full_name: repo }, pull_request: { number: 100 + i }, sender: { type: "Bot", login: "juninmd-bot[bot]" }, review: { body: "<!-- opencode-review -->", state: "commented" } }],
      ["issue_comment", { action: "created", repository: { full_name: repo }, issue: { number: 100 + i, pull_request: {} }, sender: { type: "User", login: "juninmd" }, comment: { body: "<!-- pr-merged -->\nok" } }],
    ];
    for (const [ev, payload] of payloads) {
      events++;
      if (extractPrRefs(ev, payload).length) loopTriggers++;
    }
  }
  let legitCheckRun = 0;
  for (let i = 0; i < 4; i++) {
    if (extractPrRefs("check_run", { action: "completed", repository: { full_name: `juninmd/bench-${i}` }, check_run: { pull_requests: [{ number: 100 + i }] }, sender: { type: "User", login: "juninmd" } }).length) legitCheckRun++;
  }
  return { events, per_pr: perPr, bot_loop_triggers: loopTriggers, legit_check_run_events_accepted: legitCheckRun };
}

async function pipelineScenario(latencyMs: number) {
  const prevEnabled = process.env.PIPELINE_FIX_ENABLED, prevMax = process.env.PIPELINE_FIX_MAX_ATTEMPTS;
  process.env.PIPELINE_FIX_ENABLED = "true";
  process.env.PIPELINE_FIX_MAX_ATTEMPTS = "1";
  try {
    const list = [makePr(900, "juninmd/fail", "d".repeat(40)), makePr(901, "juninmd/fail", "e".repeat(40))];
    const comments: Record<number, any[]> = { 900: [{ body: buildMarker(1, list[0]!.head.sha) }], 901: [{ body: buildMarker(1, list[1]!.head.sha) }] };
    const gh = fakeGithub(list, { latencyMs, comments, failed: true });
    const pr = list[0]!;
    const pr2 = list[1]!;
    const makeFakeGh = () => gh;
    const agents = list.map(() => {
      const a: any = {
        githubClient: makeFakeGh(), simulationMode: false, log: noop,
        recordSkip: (r: any, num: number, title: string, repo: string, reason: string) => r.skipped.push({ pr: num, title, repository: repo, reason }),
      };
      return a;
    });
    const status = { state: "failure", failed_checks: [{ context: "ci", description: "boom" }] };
    const t0 = performance.now();
    for (let i = 0; i < 3; i++) {
      for (const [idx, target] of [pr, pr2].entries()) {
        const r = { merged: [], pipeline_failures: [], skipped: [], blocked: [] } as any;
        await handlePipelineAndSkip(agents[idx], target, r, comments[target.number] ?? [], status);
      }
    }
    const wall = performance.now() - t0;
    return {
      runs: 6, failing_prs: 2, label_mutations: gh.labelEvents.length,
      busy_label_mutations: gh.labelEvents.filter((e: LabelEv) => e.label === "bot/busy").length,
      flip_flops: flipFlops(gh.labelEvents), api_calls: totalCalls(gh.calls), wall_ms: round(wall),
    };
  } finally {
    if (prevEnabled === undefined) delete process.env.PIPELINE_FIX_ENABLED; else process.env.PIPELINE_FIX_ENABLED = prevEnabled;
    if (prevMax === undefined) delete process.env.PIPELINE_FIX_MAX_ATTEMPTS; else process.env.PIPELINE_FIX_MAX_ATTEMPTS = prevMax;
  }
}

const { values, positionals } = parseArgs({ allowPositionals: true, options: { out: { type: "string" }, label: { type: "string", default: "run" }, "latency-ms": { type: "string", default: "2" }, compare: { type: "string", multiple: true } } });
const cmp = values.compare?.length === 2 ? values.compare : values.compare?.length === 1 && positionals.length === 1 ? [values.compare[0]!, positionals[0]!] : positionals.length === 2 ? positionals : null;
if (cmp) {
  const b = JSON.parse(readFileSync(cmp[0]!, "utf8")), a = JSON.parse(readFileSync(cmp[1]!, "utf8"));
  const rows: [string, string, string][] = [
    ["Label mutations (total, all scenarios)", String(b.totals.label_mutations), String(a.totals.label_mutations)],
    ["Loop / flip-flop count", String(b.totals.loop_flip_flop_count), String(a.totals.loop_flip_flop_count)],
    ["Eligible PRs merged", `${b.totals.eligible_prs_merged}/${b.totals.eligible_prs_total}`, `${a.totals.eligible_prs_merged}/${a.totals.eligible_prs_total}`],
    ["API calls (main run)", String(b.totals.api_calls_main), String(a.totals.api_calls_main)],
    ["API calls per PR", String(b.totals.api_calls_per_pr), String(a.totals.api_calls_per_pr)],
    ["Wall-clock ms (main run)", String(b.totals.wall_ms_main), String(a.totals.wall_ms_main)],
    ["Wall-clock ms (all scenarios)", String(b.totals.wall_ms_total), String(a.totals.wall_ms_total)],
  ];
  console.log("| Metric | Before | After |\n|---|---:|---:|");
  for (const [m, bv, av] of rows) console.log(`| ${m} | ${bv} | ${av} |`);
} else {
  const tmp = mkdtempSync(join(tmpdir(), "overhaul-bench-"));
  try {
    void tmp;
    const latency = Math.max(0, Number(values["latency-ms"] ?? "2"));
    const mains = [await mainScenario(latency), await mainScenario(latency), await mainScenario(latency)].sort((x, y) => x.wall_ms - y.wall_ms);
    const main = mains[1]!;
    const loop = await loopScenario(latency);
    const webhook = webhookScenario();
    const pipeline = await pipelineScenario(latency);
    const totals = {
      label_mutations: main.label_mutations + loop.label_mutations + pipeline.label_mutations,
      loop_flip_flop_count: loop.flip_flops + webhook.bot_loop_triggers,
      eligible_prs_merged: main.eligible_merged,
      eligible_prs_total: main.eligible_prs,
      api_calls_main: main.api_calls,
      api_calls_per_pr: main.api_calls_per_pr,
      wall_ms_main: main.wall_ms,
      wall_ms_total: round(main.wall_ms + loop.wall_ms + pipeline.wall_ms),
    };
    const report = { label: values.label, bun: Bun.version, latency_ms_per_api_call: latency, generated_at: new Date().toISOString(), main, loop, webhook, pipeline, totals };
    const text = JSON.stringify(report, null, 2) + "\n";
    if (values.out) writeFileSync(values.out, text, "utf8");
    console.log(text);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}
