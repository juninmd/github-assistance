import { describe, expect, test } from "bun:test";
import { PRSLAAgent } from "../src/agents/pr_sla/agent.ts";
import { BranchCleanerAgent } from "../src/agents/branch_cleaner/agent.ts";
import { CIHealthAgent } from "../src/agents/ci_health/agent.ts";
import { RepositoryAllowlist } from "../src/config/allowlist.ts";
import { GithubError } from "../src/github/client.ts";

const sent: string[] = [];
const telegram: any = { sendMessage: async (m: string) => { sent.push(m); return true; } };
const base = (gh: any) => ({ githubClient: gh, allowlist: new RepositoryAllowlist("/nonexistent.json"), telegram, targetOwner: "me" });
const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();

describe("pr_sla", () => {
  const pr = (n: number, h: number) => ({ number: n, title: "t", html_url: `u${n}`, updated_at: hoursAgo(h), base: { repo: { full_name: "me/r" } } });
  test("nudges stale PRs once and dedupes", async () => {
    const comments: string[] = [];
    const gh: any = {
      searchPrs: async () => [1, 2], getPrFromIssue: async (i: number) => pr(i, i === 1 ? 30 : 2),
      getIssueComments: async () => comments.map((body) => ({ body })),
      commentOnPr: async (_p: any, body: string) => { comments.push(body); return { html_url: "c" }; },
    };
    const a = new PRSLAAgent(base(gh));
    const r = await a.run();
    expect(r.count).toBe(1); expect(r.nudged).toEqual(["c"]);
    expect(comments[0]).toContain("SLA Alert");
    expect((await a.run()).nudged).toEqual([]);
  });
});

describe("branch_cleaner", () => {
  test("deletes only merged, non-default, non-protected", async () => {
    const del: string[] = [];
    const gh: any = {
      getUserRepos: async () => [{ owner: { login: "me" }, full_name: "me/r" }], getRepo: async () => ({ default_branch: "main" }),
      getBranches: async () => [{ name: "main" }, { name: "prot", protected: true }, { name: "merged" }, { name: "wip" }],
      compare: async (_r: string, _b: string, h: string) => ({ ahead_by: h === "merged" ? 0 : 3 }),
      deleteBranch: async (_r: string, b: string) => { del.push(b); }, getPulls: async () => [],
    };
    const r = await new BranchCleanerAgent(base(gh)).run();
    expect(del).toEqual(["merged"]); expect(r.deleted_branches).toEqual(["me/r#merged"]);
  });
  test("records failed deletions", async () => {
    const gh: any = {
      getUserRepos: async () => [{ owner: { login: "me" }, full_name: "me/r" }], getRepo: async () => ({ default_branch: "main" }),
      getBranches: async () => [{ name: "b" }], compare: async () => ({ ahead_by: 0 }),
      deleteBranch: async () => { throw new GithubError(500, "boom"); }, getPulls: async () => [],
    };
    expect((await new BranchCleanerAgent(base(gh)).run()).failed_branches).toEqual(["me/r#b"]);
  });
});

describe("ci_health", () => {
  const run = (name: string, conclusion: string, h: number, over: any = {}) => ({ name, workflow_id: name, event: "push", path: `.github/workflows/${name}.yml`, head_sha: name + h, conclusion, created_at: hoursAgo(h), html_url: "u", head_branch: "main", ...over });
  const workflows = (...names: string[]) => ({
    listContents: async () => names.map((n) => ({ path: `.github/workflows/${n}.yml` })), getCheckRuns: async () => [],
    getWorkflows: async () => names.map((n) => ({ id: n, path: `.github/workflows/${n}.yml`, state: "active" })),
  });
  const watch = async (repos: Record<string, any[] | Error>) => {
    sent.length = 0;
    const gh: any = {
      getUserRepos: async () => Object.keys(repos).map((n) => ({ owner: { login: "me" }, full_name: `me/${n}` })), getRepo: async (n: string) => ({ full_name: n, private: true, default_branch: "main" }),
      getRateLimit: async () => ({ resources: { core: { remaining: 5000, limit: 5000, reset: 0 } } }), ...workflows("ci"),
      getWorkflowRuns: async (n: string) => { const r = repos[n.slice(3)]!; if (r instanceof Error) throw r; return r; },
    };
    return { r: await new CIHealthAgent({ ...base(gh), remediate: false }).run(), text: sent.at(-1)! };
  };
  test("Telegram lists only what is still broken on the default branch, however old, newest first", async () => {
    const { r, text } = await watch({
      fixed: [run("ci", "success", 1), run("ci", "failure", 2)], pr: [run("ci", "failure", 1, { event: "pull_request" }), run("ci", "success", 9)],
      old: [run("ci", "failure", 75)], today: [run("ci", "timed_out", 3)],
    });
    expect(r.failures.map((f: any) => f.repo)).toEqual(["me/old", "me/today"]);
    expect(text).toContain("Workflows quebrados na branch principal:</b> <code>2</code>");
    expect(text.split("\n").filter((l) => l.includes("<a href")).map((l) => l.replace(/<[^>]+>/g, ""))).toEqual(["⏱️ me/today — ci (nas últimas 24 h)", "❌ me/old — ci (há 3 dias)"]);
    expect(text).not.toContain("não verificados");
  });
  test("a repository that could not be read is counted, not silently healthy; a long list says how many are left", async () => {
    const { r, text } = await watch({ gone: new Error("403"), ...Object.fromEntries(Array.from({ length: 18 }, (_, i) => [`r${i}`, [run("ci", "failure", i + 1)]])) });
    expect(r).toMatchObject({ count: 18, unchecked: 1 });
    expect(text).toContain("… e mais 3 workflow(s).");
    expect(text).toContain("Repositórios não verificados:</b> <code>1</code>");
  });
  test("collects failures and remediates public repos only", async () => {
    const tasks: string[] = [];
    const gh: any = {
      getUserRepos: async () => [{ owner: { login: "me" }, full_name: "me/pub" }, { owner: { login: "me" }, full_name: "me/priv" }],
      getRepo: async (n: string) => ({ full_name: n, private: n.endsWith("priv"), default_branch: "main" }),
      getRateLimit: async () => ({ resources: { core: { remaining: 5000, limit: 5000, reset: 0 } } }),
      getWorkflowRuns: async () => [run("ci", "failure", 1), run("ok", "success", 1), run("fixed", "success", 1), run("fixed", "failure", 2)],
      ...workflows("ci", "ok", "fixed"),
    };
    const a = new CIHealthAgent(base(gh));
    (a as any).createOpencodeTask = async (repo: string) => { tasks.push(repo); return { status: "task_created", task_id: "1", task_url: "tu" }; };
    const r = await a.run();
    expect(r.count).toBe(2); expect(tasks).toEqual(["me/pub"]); expect(r.fix_actions).toHaveLength(1);
  });
});
