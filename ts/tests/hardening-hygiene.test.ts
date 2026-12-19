import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const ROOT = join(import.meta.dir, "..", "..");
import { createHash } from "node:crypto";
import { disableHooks, gitGuardEnv, hasEmbeddedCreds, redactSecrets, scrubEnv } from "../src/utils/secure-git.ts";
import { knownSecrets } from "../src/utils/secret-scan.ts";
import { StructuredLogger, getCorrelationId, withCorrelationId } from "../src/utils/logger.ts";
import { defaultSender, resetDefaultSender, SafeSender } from "../src/notifications/telegram-throttle.ts";
import { TelegramNotifier } from "../src/notifications/telegram.ts";
import { pauseStore } from "../src/insight/pause.ts";
import { buildReport } from "../src/insight/weekly-report.ts";
import { MergeDecisions } from "../src/insight/decisions.ts";
import { renderConditionals, loadTaskInstructions } from "../src/agents/core/utils.ts";
import { IntelligenceStandardizerAgent } from "../src/agents/intelligence_standardizer/agent.ts";
import { BranchCleanerAgent } from "../src/agents/branch_cleaner/agent.ts";
import { BaseAgent } from "../src/agents/base-agent.ts";
import { RepositoryAllowlist } from "../src/config/allowlist.ts";
import { AutonomyPolicy } from "../src/config/autonomy.ts";
import { createAgent } from "../src/agents/registry.ts";
import { AuthThrottle } from "../src/webhooks/throttle.ts";
import { ensureGitleaksInstalled, scanRepository } from "../src/agents/security_scanner/scanner.ts";
import { explainPr } from "../src/insight/explain.ts";
import { fakeExecutable, installFakeWhich, prependPath, restorePathEnv, testSettings, tmp } from "./helpers.ts";

const ENV_KEYS = ["GITHUB_TOKEN", "GH_PAT", "WEBHOOK_DATABASE_PATH", "SIMULATION_MODE", "AI_USAGE_LOG"];
const saved: Record<string, string | undefined> = {};
for (const k of ENV_KEYS) saved[k] = process.env[k];
const restoreEnv = () => { for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } };
afterEach(restoreEnv);

describe("P0 security hardening", () => {
  test("scrubEnv removes new secret suffixes, embedded-URL credentials and keeps overrides", () => {
    const env = scrubEnv({
      MY_PASSWORD: "p", DB_PASSWD: "p", SSH_PASS: "p", API_AUTH: "p", GOOGLE_CREDENTIALS: "p",
      DATABASE_URL: "postgres://user:secret@db.example/app", REDIS_URL: "redis://:secret@cache:6379",
      PATH: "/bin", HOME: "/home/me", GITHUB_TOKEN: "tok", LITELLM_API_KEY: "keep",
    });
    expect(env).toEqual({ PATH: "/bin", HOME: "/home/me", LITELLM_API_KEY: "keep" });
    expect(scrubEnv({ DATABASE_URL: "postgres://user:secret@db.example/app" }, { extraKeep: ["DATABASE_URL"] })).toEqual({ DATABASE_URL: "postgres://user:secret@db.example/app" });
    expect(hasEmbeddedCreds("mysql://a:b@host/db")).toBe(true);
    expect(hasEmbeddedCreds("https://github.com/a/b")).toBe(false);
  });

  test("redaction and knownSecrets cover URL credentials", () => {
    const url = "postgres://admin:s3cr3tpass@db.example.com/prod";
    expect(knownSecrets({ DATABASE_URL: url })).toEqual([url]);
    expect(redactSecrets(`failed for ${url}`)).not.toContain("s3cr3tpass");
    expect(redactSecrets("token ghs_" + "a".repeat(36))).toContain("REDACTED");
  });

  test("git guard env and args disable hooks and strip credentials", () => {
    expect(disableHooks(["git", "commit", "-m", "x"])).toEqual(["git", "-c", "core.hooksPath=/dev/null", "commit", "-m", "x"]);
    const env = gitGuardEnv(scrubEnv({ GITHUB_TOKEN: "tok", HOME: "/home/me" }));
    expect(env.GITHUB_TOKEN).toBeUndefined();
    expect(env.GIT_CONFIG_NOSYSTEM).toBe("1");
    expect(env.GIT_CONFIG_VALUE_0).toBe("/dev/null");
  });

  test("a commit through runGit never executes a repo pre-commit hook", async () => {
    const dir = tmp();
    const git = (args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe" }).toString();
    git(["init", "-q"]); git(["config", "user.email", "t@example.invalid"]); git(["config", "user.name", "t"]);
    mkdirSync(join(dir, ".git", "hooks"), { recursive: true });
    const marker = join(dir, "hook-ran");
    writeFileSync(join(dir, ".git", "hooks", "pre-commit"), `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o755 });
    writeFileSync(join(dir, "a.txt"), "x\n");
    const { runGit } = await import("../src/agents/pr_assistant/git.ts");
    await runGit(["git", "add", "a.txt"], dir);
    await runGit(["git", "commit", "-m", "test"], dir);
    expect(existsSync(marker)).toBe(false);
  });
});

describe("P1 functional fixes", () => {
  test("SIMULATION_MODE propagates to all agents and blocks writes", async () => {
    const s = await testSettings({ SIMULATION_MODE: "true" });
    const a: any = await createAgent("branch-cleaner", s);
    expect(a.simulationMode).toBe(true);
    const deleted: string[] = [], logs: string[] = [];
    const gh: any = {
      getUserRepos: async () => [{ owner: { login: "me" }, full_name: "me/r" }],
      getRepo: async () => ({ default_branch: "main" }), getBranches: async () => [{ name: "merged" }],
      compare: async () => ({ ahead_by: 0, status: "behind" }), getPulls: async () => [],
      deleteBranch: async (_r: string, b: string) => { deleted.push(b); },
    };
    const b = new BranchCleanerAgent({ githubClient: gh, allowlist: new RepositoryAllowlist("/nonexistent.json"), telegram: { sendMessage: async () => true } as any, targetOwner: "me", simulationMode: true } as any);
    (b as any).log = (m: string) => logs.push(m);
    await b.run();
    expect(deleted).toEqual([]);
    expect(logs.some((l) => l.includes("[SIMULATION]"))).toBe(true);

    class Probe extends BaseAgent {
      readonly persona = ""; readonly mission = "";
      writes: string[] = [];
      async run() { return {}; }
    }
    const probe = new Probe("probe", { githubClient: { createPull: async () => { throw new Error("write"); } } as any, allowlist: { isAllowed: () => true } as any, targetOwner: "me", simulationMode: true });
    const plogs: string[] = []; (probe as any).log = (m: string) => plogs.push(m);
    expect((await probe.openPullRequest("me/r", "b", "t", "o")).valueOf()).toBe("");
    expect((await probe.createOpencodeTask("me/r", "i", "t")).status).toBe("simulation");
    expect((await probe.runOpencodeOnRepo("me/r", "i", "t")).status).toBe("simulation");
    expect(plogs.every((l) => l.includes("[SIMULATION]"))).toBe(true);
  });

  test("telegram dedupe is recorded only after a successful send", async () => {
    const sent: string[] = [];
    const s = new SafeSender({ config: { minIntervalMs: 0, burstMax: 0, burstWindowMs: 60_000, dedupeTtlMs: 60_000, quietMs: 0 }, sleep: async () => {} });
    expect(await s.send("❌ failure", "critical", async (t) => { sent.push(t); return false; })).toBe(false);
    expect(await s.send("❌ failure", "critical", async (t) => { sent.push(t); return true; })).toBe(true);
    expect(sent.length).toBe(2);
    s.close();
  });

  test("failed digest delivery restores items and paused flush consumes nothing", async () => {
    process.env.WEBHOOK_DATABASE_PATH = join(tmp(), "w.db");
    const cfg = { minIntervalMs: 0, burstMax: 0, burstWindowMs: 60_000, dedupeTtlMs: 60_000, quietMs: 60_000 };
    const s = new SafeSender({ config: cfg, statePath: ":memory:", sleep: async () => {} });
    await s.send("✅ info one", "info");
    await s.send("✅ info two", "info");
    expect(s.pendingDigest).toBe(2);
    expect(await s.flushDigest(async () => false)).toBe(false);
    expect(s.pendingDigest).toBe(2);
    pauseStore().pause(1);
    let posted = 0;
    expect(await s.flushDigest(async () => { posted++; return true; })).toBe(false);
    expect(posted).toBe(0);
    expect(s.pendingDigest).toBe(2);
    pauseStore().resume();
    expect(await s.flushDigest(async () => { posted++; return true; })).toBe(true);
    expect(posted).toBe(1);
    expect(s.pendingDigest).toBe(0);
    s.close();
  });

  test("unconfigured TelegramNotifier.flushDigest returns false without sending or consuming the digest", async () => {
    process.env.WEBHOOK_DATABASE_PATH = join(tmp(), "w.db");
    delete process.env.TELEGRAM_STATE_PATH;
    resetDefaultSender();
    const sender = defaultSender();
    await sender.send("✅ pending info", "info");
    expect(sender.pendingDigest).toBe(1);
    let fetched = 0;
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => { fetched++; return Response.json({ ok: true }); }) as any;
    try {
      const tg = new TelegramNotifier(null, null);
      expect(tg.enabled).toBe(false);
      expect(await tg.flushDigest()).toBe(false);
      expect(fetched).toBe(0);
      expect(sender.pendingDigest).toBe(1);
    } finally {
      globalThis.fetch = realFetch;
      resetDefaultSender();
    }
  });

  test("buildReport closes the default MergeDecisions it creates", async () => {
    process.env.WEBHOOK_DATABASE_PATH = join(tmp(), "w.db");
    const close = spyOn(MergeDecisions.prototype, "close");
    try {
      const store = (await import("./helpers.ts")).newStore();
      buildReport({ hours: 24, queuePath: store.path });
      expect(close).toHaveBeenCalled();
    } finally { close.mockRestore(); }
  });

  test("template conditionals keep true blocks and remove false ones before variable substitution", () => {
    expect(renderConditionals("A{{#if x}}X{{/if}}B{{#if y}}Y{{/if}}C", { x: true, y: false })).toBe("AXBC");
    expect(renderConditionals("{{#if outer}}O{{#if inner}}I{{/if}}{{/if}}", { outer: true, inner: false })).toBe("O");
    const out = loadTaskInstructions("intelligence_standardizer", "task-instructions.md", { repository_name: "me/r", missing_agents_md: true, missing_contributing: false, missing_license: false });
    expect(out).toContain("missing the root `AGENTS.md`");
    expect(out).not.toContain("missing `CONTRIBUTING.md`");
    expect(out).not.toContain("{{#if");
    expect(out).not.toContain("missing_standard_workflow");
    expect(readFileSync(join(ROOT, "ts/src/agents/project_creator/task-instructions.md"), "utf8")).not.toContain(".github/workflows/ci.yml");
    expect(readFileSync(join(ROOT, "ts/src/agents/intelligence_standardizer/task-instructions.md"), "utf8")).not.toContain(".github/workflows/standard.yml");
  });

  test("intelligence standardizer checks no longer include missing_standard_workflow", async () => {
    const gh: any = { pathExists: async () => false };
    const a = new IntelligenceStandardizerAgent({ githubClient: gh, allowlist: new RepositoryAllowlist("/nonexistent.json"), telegram: { sendMessage: async () => true } as any } as any);
    const out = await a.analyzeIntelligence({ full_name: "me/r" });
    expect(out).not.toHaveProperty("missing_standard_workflow");
    expect(out.missing_agents_md).toBe(true);
  });

  test("invalid existing autonomy policy fails closed for owner repos; missing file keeps defaults", () => {
    const bad = join(tmp(), "a.json");
    writeFileSync(bad, "{broken");
    const p = new AutonomyPolicy(bad, "me");
    expect(p.allowMerge("me/r")).toBe(false);
    expect(p.forRepository("me/r")).toMatchObject({ mode: "observe", merge: false });
    expect(new AutonomyPolicy("/nonexistent-autonomy.json", "me").allowMerge("me/r")).toBe(true);
  });

  test("gitleaks commands redact secrets and missing binary is a clear error without download", async () => {
    const root = tmp(), bin = join(root, "bin"), argsFile = join(root, "args.txt");
    mkdirSync(bin);
    fakeExecutable(bin, "git", '#!/bin/sh\nfor last; do :; done\nmkdir -p "$last"\nexit 0\n',
      'import { mkdirSync } from "node:fs";\nmkdirSync(process.argv.at(-1), { recursive: true });\n');
    fakeExecutable(bin, "gitleaks", `#!/bin/sh\nprintf '%s\\n' "$@" > '${argsFile}'\nexit 1\n`,
      `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(argsFile)}, process.argv.slice(2).join("\\n"));\nprocess.exit(1);\n`);
    const savedPath = prependPath(bin); process.env.GITHUB_TOKEN = "test-token";
    try {
      const r = await scanRepository("o/r", "main", () => {});
      expect(r.scanned).toBe(false);
      expect(readFileSync(argsFile, "utf8").split("\n")).toContain("--redact");
    } finally { restorePathEnv(savedPath); }
    const restore = installFakeWhich({});
    const origWhich = Bun.which;
    (Bun as any).which = () => undefined;
    const logs: string[] = [];
    try { expect(await ensureGitleaksInstalled((m) => logs.push(m))).toBe(false); }
    finally { (Bun as any).which = origWhich; restore(); }
    expect(logs.join("\n")).toMatch(/Docker image/i);
  });
});

describe("P2 hygiene", () => {
  test("logger redacts the main message and correlation ids stay isolated concurrently", async () => {
    const lines: string[] = [];
    const orig = console.log;
    console.log = (...a: unknown[]) => { lines.push(a.join(" ")); };
    try {
      new StructuredLogger("test").info("leak ghp_" + "a".repeat(36));
      await Promise.all([
        withCorrelationId("cid-aaa", async () => { await Bun.sleep(5); new StructuredLogger("c").info("one"); return getCorrelationId(); }),
        withCorrelationId("cid-bbb", async () => { await Bun.sleep(1); new StructuredLogger("c").info("two"); return getCorrelationId(); }),
      ]);
    } finally { console.log = orig; }
    expect(lines.join("\n")).not.toContain("ghp_aaaaaaaa");
    expect(lines.find((l) => l.includes("one"))).toContain("cid:cid-aaa");
    expect(lines.find((l) => l.includes("two"))).toContain("cid:cid-bbb");
  });

  test("AuthThrottle prunes expired entries when new failures arrive", () => {
    let clock = 0;
    const th = new AuthThrottle(2, 10, () => clock);
    for (let i = 0; i < 100; i++) th.recordFailure("ip-" + i);
    expect((th as any).failures.size).toBe(100);
    clock = 20;
    th.recordFailure("fresh");
    expect((th as any).failures.size).toBe(1);
    expect(th.retryAfter("ip-1")).toBe(0);
  });

  test("CLI --limit rejects 0, negatives, empty and non-integers before running", () => {
    const queueCli = "ts/src/cli/queue.ts", insightCli = "ts/src/cli/insight.ts";
    for (const [cli, cmd] of [[queueCli, "list"], [insightCli, "history"]] as const) {
      for (const bad of ["0", "-1", "", "abc", "1.5"]) {
        const r = Bun.spawnSync(["bun", cli, cmd, `--limit=${bad}`], { cwd: ROOT, env: { ...process.env, GITHUB_TOKEN: "t", FEATURES_FILE: "/nonexistent.toml" } });
        expect(r.exitCode).not.toBe(0);
        expect(r.stderr.toString()).toContain("--limit");
      }
    }
  });

  test("explainPr treats empty/zero parts as invalid refs", async () => {
    const s = await testSettings({ WEBHOOK_DATABASE_PATH: join(tmp(), "w.db"), AUTONOMY_POLICY_PATH: "/nonexistent.json" });
    for (const bad of ["", "o/r#", "#1", "o/r#0"]) expect((await explainPr(s, bad)).reasons).toEqual(["invalid_pr_ref"]);
  });

  test("repo hygiene: pre-commit, release-drafter, Dockerfile, env and docs", () => {
    const pre = readFileSync(join(ROOT, ".pre-commit-config.yaml"), "utf8");
    expect(pre).not.toMatch(/ruff|bandit|astral-sh|PyCQA/);
    expect(pre).toMatch(/id: gitleaks[\s\S]*language: system/);
    expect(pre).toContain("no-cron-workflows");
    const rd = readFileSync(join(ROOT, ".github/release-drafter.yml"));
    expect(rd[0]).not.toBe(0xef);
    const rdText = rd.toString("utf8");
    expect(rdText).toContain("🚀"); expect(rdText).toContain("🐛"); expect(rdText).not.toContain("ðŸ");
    expect(existsSync(join(ROOT, ".python-version"))).toBe(false);
    const docker = readFileSync(join(ROOT, "Dockerfile"), "utf8");
    expect(docker).toContain("git-filter-repo");
    expect(docker).not.toMatch(/replaces \.\/Dockerfile at cutover|Python image|sast_scan\.py/);
    const env = readFileSync(join(ROOT, ".env.example"), "utf8");
    for (const k of ["GITHUB_RATE_LIMIT_BUDGET", "GITHUB_RATE_LIMIT_WINDOW_SECONDS", "GITHUB_RATE_LIMIT_MAX_WAIT_SECONDS", "REDIS_PORT", "REDIS_DB", "TELEGRAM_QUIET_HOUR", "NODE_ENV", "NODE_OPTIONS"]) {
      expect(env).toContain(`${k}=`);
    }
    expect(readFileSync(join(ROOT, "SECURITY.md"), "utf8")).not.toMatch(/CodeQL|ruff|pyright|pip-audit|python:3\.14|PyGithub|check_no_cron_workflows\.py/);
    expect(readFileSync(join(ROOT, "docs/PROJECT_HEALTH.md"), "utf8")).not.toMatch(/repository-allowlist\.ts|added a dedicated Project Health workflow|Dependabot: Already present/);
    expect(readFileSync(join(ROOT, "docs/ARCHITECTURE.md"), "utf8")).not.toMatch(/merge_policy\.ts|pipeline-logs\.ts|admin_api\.ts|batch_runner\.ts/);
    expect(readFileSync(join(ROOT, "docs/BENCHMARK.md"), "utf8")).not.toMatch(/lazy_import\.ts|PyGithub\/FastAPI|src\.run_agent/);
    expect(readFileSync(join(ROOT, "ts/README.md"), "utf8")).not.toMatch(/17\/17|review_git\.py|~200 testes/);
    expect(readFileSync(join(ROOT, "ts/scripts/README.md"), "utf8")).not.toMatch(/lint\.sh|ruff|pyright|uv sync|benchmark\.py|seed_demo_queue\.py/);
  });
});

test("http intParam: treats missing or empty query value as default and rejects non-integers/out-of-range", async () => {
  const { intParam } = await import("../src/webhooks/http.ts");
  expect(intParam(new URL("http://x/api/jobs"), "limit", 50, 1, 200)).toBe(50);
  expect(intParam(new URL("http://x/api/jobs?limit="), "limit", 50, 1, 200)).toBe(50);
  expect(intParam(new URL("http://x/api/jobs?limit=%20%20"), "limit", 50, 1, 200)).toBe(50);
  expect(intParam(new URL("http://x/api/jobs?limit=25"), "limit", 50, 1, 200)).toBe(25);
  expect(intParam(new URL("http://x/api/jobs?limit=0"), "limit", 50, 1, 200)).toBeNull();
  expect(intParam(new URL("http://x/api/jobs?limit=-1"), "limit", 50, 1, 200)).toBeNull();
  expect(intParam(new URL("http://x/api/jobs?limit=abc"), "limit", 50, 1, 200)).toBeNull();
});
