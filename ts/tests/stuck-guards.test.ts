import { afterEach, expect, test } from "bun:test";
import { attemptsInBudget, commitLintProblems, findingsInChanged, isHumanCommit, onlyCommitMessageChecks, requiredCheckHint } from "../src/agents/pr_assistant/stuck-guards.ts";
import { attemptPipelineFix } from "../src/agents/pr_assistant/pipeline-fix-flow.ts";
import { buildMarker } from "../src/agents/pr_assistant/pipeline-fixer.ts";

const saved = { ...process.env };
afterEach(() => { for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]; Object.assign(process.env, saved); });
const pr = (o: any = {}) => ({ number: 9, user: { login: "juninmd" }, labels: [], head: { sha: "h2", ref: "f", repo: { full_name: "o/r" } }, base: { ref: "main", repo: { full_name: "o/r" } }, ...o }) as any;
const human = (sha: string) => ({ sha, author: { login: "juninmd" }, parents: [{}] });
const bot = (sha: string) => ({ sha, author: { login: "juninmd-bot[bot]" }, parents: [{}] });
const merge = (sha: string) => ({ sha, author: { login: "juninmd" }, parents: [{}, {}] });

test("isHumanCommit: person yes; bot, update-branch merge and unknown author no", () => {
  expect(isHumanCommit(human("a"))).toBe(true);
  expect(isHumanCommit(bot("a"))).toBe(false);
  expect(isHumanCommit(merge("a"))).toBe(false);
  expect(isHumanCommit({ sha: "a" })).toBe(false);
});

test("attemptsInBudget: a push by a person after the last marker starts a fresh budget", async () => {
  const gh = (commits: any[]) => ({ getCommits: async () => commits });
  expect(await attemptsInBudget(gh([human("h1"), human("h2")]), pr(), 3, "h1")).toBe(0);
  expect(await attemptsInBudget(gh([human("h1"), merge("h2")]), pr(), 3, "h1")).toBe(3); // bot updated the branch
  expect(await attemptsInBudget(gh([human("h1"), bot("h2")]), pr(), 3, "h1")).toBe(3); // the bot's own fix
  expect(await attemptsInBudget(gh([human("h1")]), pr(), 3, "h1")).toBe(3); // nothing new
  expect(await attemptsInBudget(gh([human("x9")]), pr(), 3, "h1")).toBe(0); // history rewritten by a person
  expect(await attemptsInBudget({ getCommits: async () => { throw new Error("x"); } }, pr(), 2, "h1")).toBe(2);
  expect(await attemptsInBudget({} as any, pr(), 2, "h1")).toBe(2);
});

test("commit-message checks are recognised (faxina #212, driverix #91)", () => {
  expect(onlyCommitMessageChecks(["Conventional commits / commit-lint"])).toBe(true);
  expect(onlyCommitMessageChecks(["Conventional commits"])).toBe(true);
  expect(onlyCommitMessageChecks(["Conventional commits", "desktop (rust gates)"])).toBe(false);
  expect(onlyCommitMessageChecks([])).toBe(false);
  const log = "2026-12-18T11:43:34.7373930Z \u001b[31m✖\u001b[39m   body's lines must not be longer than 100 characters \u001b[90m[body-max-line-length]\u001b[39m\n" +
    "2026-12-18T11:43:34.7374623Z \u001b[1m\u001b[31m✖\u001b[39m   found 1 problems, 0 warnings\u001b[22m";
  expect(commitLintProblems(log)).toEqual(["body's lines must not be longer than 100 characters [body-max-line-length]"]);
});

test("push guard ignores findings in files the fix does not touch (ai-session-monitor #125, faxina #213)", () => {
  const found = [
    { file: "crates/collector-copilot/tests/fixtures/hosts.json", line: 2, rule_id: "github-pat" },
    { file: "docs/blackhole.gif", line: 0, rule_id: "file-too-large-unscanned" },
    { file: "src/fix.rs", line: 4, rule_id: "github-pat" },
  ];
  expect(findingsInChanged(found, ["src/fix.rs", "./README.md"])).toEqual([found[2]!]);
  expect(findingsInChanged(found, [])).toEqual([]);
});

test("required-check hint explains a renamed workflow (o-canto-de-silicio #287)", () => {
  const hint = requiredCheckHint('405 Required status check "check" is expected.', ["build", "check / validate", "update_release_draft"])!;
  expect(hint).toContain("`check`");
  expect(hint).toContain("agora `check / validate`");
  expect(hint).toContain("Origem Automatizada");
  expect(requiredCheckHint("409 Head branch was modified", ["x"])).toBeNull();
});

function flowGh(o: { checkName?: string; comments?: any[]; commits?: any[] } = {}) {
  const calls: any[] = [];
  return { calls,
    getCombinedStatus: async () => ({ statuses: [] }),
    getCheckRuns: async () => [{ name: o.checkName ?? "ci", status: "completed", conclusion: "failure", output: { summary: "boom error: x" } }],
    getIssueComments: async () => o.comments ?? [],
    getCommits: async () => o.commits ?? [],
    compare: async () => ({ behind_by: 0 }),
    commentOnPr: async (_p: any, b: string) => { calls.push(["comment", b]); },
    addLabelToPr: async (_p: any, l: string) => { calls.push(["label", l]); },
    removeLabelFromPr: async (_p: any, l: string) => { calls.push(["unlabel", l]); },
    paginate: async () => [] } as any;
}
const enable = () => { process.env.PIPELINE_FIX_ENABLED = "true"; process.env.PIPELINE_FIX_MAX_ATTEMPTS = "3"; };

test("flow: commit-message failure explains once and spends no model attempt", async () => {
  enable();
  const g = flowGh({ checkName: "Conventional commits" });
  expect(await attemptPipelineFix(pr(), g, () => {})).toBe(false);
  expect(g.calls.some((c: any) => c[0] === "comment" && c[1].includes("só a mensagem de commit"))).toBe(true);
  expect(g.calls.some((c: any) => c[0] === "comment" && c[1].includes("Tentativa"))).toBe(false);
  expect(g.calls.some((c: any) => c[0] === "label")).toBe(true);
});

test("flow: exhausted budget is reopened by the owner's new commit", async () => {
  enable();
  let g = flowGh({ comments: [{ body: buildMarker(3, "aa1") }], commits: [human("aa1")] });
  await attemptPipelineFix(pr(), g, () => {});
  expect(g.calls.some((c: any) => c[0] === "comment" && c[1].includes("Tentativa"))).toBe(false); // still parked
  g = flowGh({ comments: [{ body: buildMarker(3, "aa1") }], commits: [human("aa1"), human("bb2")] });
  await attemptPipelineFix(pr({ head: { sha: "bb2", ref: "f", repo: { full_name: "fork/r" } } }), g, () => {});
  expect(g.calls.some((c: any) => c[0] === "comment" && c[1].includes("Tentativa 1/3"))).toBe(true);
});
