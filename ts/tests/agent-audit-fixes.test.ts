import { describe, expect, mock, test } from "bun:test";
import { runAll } from "../src/agents/batch-runner.ts";
import { isAlertReport, sendExecutionReport } from "../src/agents/core/reporting.ts";
import { fleetStatus } from "../src/agents/fleet.ts";
import { settingsFromEnv } from "../src/config/settings.ts";
import { buildReviewComment } from "../src/agents/pr_assistant/review-verdict.ts";
import { ApprovalGate } from "../src/agents/secret_remover/approval.ts";
import { ReadmeCuratorAgent } from "../src/agents/readme_curator/agent.ts";
import { InterfaceDeveloperAgent } from "../src/agents/interface_developer/agent.ts";
import { SeniorDeveloperAnalyzer } from "../src/agents/senior_developer/analyzers.ts";
import { RepositoryAllowlist } from "../src/config/allowlist.ts";

describe("agent audit fixes", () => {
  test("fleetStatus exposes stages with live toggle status", async () => {
    const st = await settingsFromEnv({ GITHUB_TOKEN: "test-token" });
    const status = fleetStatus(st);
    const guard = status.agents.find((a) => a.name === "secret-guard")!;
    expect(guard.stages.length).toBe(2);
    expect(guard.stages.map((s) => s.name)).toEqual(["scan", "remove"]);
    expect(guard.stages[1].requires_ai).toBe(true);
    const pr = status.agents.find((a) => a.name === "pr-assistant")!;
    expect(pr.stages).toEqual([]);
  });

  test("batch-runner preserves redacted error message on thrown exception", async () => {
    const st = await settingsFromEnv({ GITHUB_TOKEN: "test-token", SECRET_GUARD_ENABLED: "false", PR_ASSISTANT_ENABLED: "false", FLOW_WATCH_ENABLED: "false", DEPENDENCY_MANAGER_ENABLED: "false", REPO_STANDARDS_ENABLED: "false", BUILDER_ENABLED: "false", PROJECT_CREATOR_ENABLED: "false", BRANCH_CLEANER_ENABLED: "true" });
    const res = await runAll(st, async () => { throw new Error("boom in branch-cleaner"); });
    expect(res["branch-cleaner"]?.error).toContain("boom in branch-cleaner");
  });

  test("reporting uses HTML tags (not Markdown) and detects composite stage failures", async () => {
    const sent: string[] = [];
    const tg = { sendMessage: mock(async (text: string) => { sent.push(text); return true; }) } as any;
    await sendExecutionReport(tg, "all", { "branch-cleaner": { error: "timeout" }, "flow-watch": { ok: true } });
    expect(sent[0]).toContain("<b>branch-cleaner</b>");
    expect(sent[0]).toContain("<code>timeout</code>");
    expect(sent[0]).not.toContain("*branch-cleaner*");
    expect(isAlertReport("secret-guard", { stages: { scan: { failed: 2 } } })).toBe(true);
    expect(isAlertReport("flow-watch", { stages: { ci: { failed: [] } } })).toBe(false);
    expect(isAlertReport("branch-cleaner", { error: undefined })).toBe(false);
  });

  test("review-verdict has single horizontal rule before origin block", () => {
    const body = buildReviewComment({ verdict: "APPROVE", summary: "ok", findings: [], improvements: [], harness: "opencode", skills_used: [], skills_checked: false, model: "m" }, "abcdef1234", "fp1");
    expect(body).not.toContain("---\n\n---\n");
    expect(body).toContain("🤖 **Origem Automatizada**");
  });

  test("secret-guard approval issue and close comment include origin block", async () => {
    const created: any[] = [];
    const posted: any[] = [];
    const gh = {
      getOpenIssues: async () => [],
      createIssue: async (_r: string, p: any) => { created.push(p); return { number: 1, html_url: "https://example/1" }; },
      post: async (_p: string, b: any) => { posted.push(b); },
      patch: async () => {},
    } as any;
    const tg = { sendMessage: async () => true } as any;
    const gate = new ApprovalGate(gh, tg, "owner", new Set(), () => {});
    await gate.request("owner/repo", "0123456789", [{ rule_id: "r1", file: "a.env", line: 1 }]);
    expect(created[0].body).toContain("🤖 **Origem Automatizada**");
    await gate.close("owner/repo", 1, "Fechada");
    expect(posted[0].body).toContain("🤖 **Origem Automatizada**");
  });

  test("readme_curator caches getReadme per repo", async () => {
    let calls = 0;
    const gh = {
      getReadme: async () => { calls++; return { path: "README.md", content: "# Hi" }; },
      getPathCommits: async () => [{ commit: { committer: { date: new Date().toISOString() } } }],
    } as any;
    const agent = new ReadmeCuratorAgent({ githubClient: gh, allowlist: new RepositoryAllowlist("/nonexistent.json") } as any);
    await (agent as any).fetchReadme("owner/repo");
    await (agent as any).readmeLastModified({ full_name: "owner/repo", archived: false, fork: false });
    expect(calls).toBe(1);
  });

  test("interface_developer skips issue/DESIGN.md calls on non-frontend repos", async () => {
    let issueCalls = 0;
    const gh = {
      getRepo: async () => ({ full_name: "owner/go-svc", language: "Go" }),
      getOpenIssues: async () => { issueCalls++; return []; },
      pathExists: async () => { issueCalls++; return false; },
    } as any;
    const agent = new InterfaceDeveloperAgent({ githubClient: gh, allowlist: new RepositoryAllowlist("/nonexistent.json") } as any);
    const out = await agent.analyzeUiNeeds("owner/go-svc");
    expect(out.has_ui_work).toBe(false);
    expect(issueCalls).toBe(0);
  });

  test("SeniorDeveloperAnalyzer caches getTree across analyzers for the same repo", async () => {
    let treeCalls = 0;
    const gh = {
      getRepo: async () => ({ full_name: "owner/app", default_branch: "main" }),
      getTree: async () => { treeCalls++; return [{ path: "src/index.ts", size: 100 }]; },
      getContents: async () => null,
    } as any;
    const base = { githubClient: gh, getRepositoryInfo: async () => ({ full_name: "owner/app", default_branch: "main" }), log: () => {} } as any;
    const analyzer = new SeniorDeveloperAnalyzer(base, () => null);
    await analyzer.analyzeTechDebt("owner/app");
    await analyzer.analyzeModernization("owner/app");
    await analyzer.analyzePerformance("owner/app");
    expect(treeCalls).toBe(1);
  });
});
