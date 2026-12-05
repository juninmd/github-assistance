import { describe, expect, test } from "bun:test";
import { BranchCleanerAgent } from "../src/agents/branch_cleaner/agent.ts";
import { RepositoryAllowlist } from "../src/config/allowlist.ts";
import { parseBool, settingsFromEnv } from "../src/config/settings.ts";
import { evaluateCommentsWithLlm } from "../src/agents/pr_assistant/merge-decision.ts";
import { addedLinesOf } from "../src/agents/pr_assistant/billing-gate.ts";
import { normalizeSeverity } from "../src/agents/pr_assistant/review-verdict.ts";
import { nextStatus } from "../src/queue/outcome.ts";
import { redactSecrets, scrubEnv } from "../src/utils/secure-git.ts";
import { run, runChecked } from "../src/utils/proc.ts";
import { nextModel } from "../src/agents/opencode/models.ts";

describe("secrets never leak", () => {
  test("auth header in a failed command is redacted from the error", async () => {
    const token = "ghs_" + "a".repeat(36);
    const header = `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`;
    const err = await runChecked(["sh", "-c", "exit 3", "git", "-c", `http.https://github.com/.extraheader=${header}`]).catch((e) => String(e.message));
    expect(err).not.toContain(Buffer.from(`x-access-token:${token}`).toString("base64"));
  });
  test("redacts quoted JSON keys and prefixed env names", () => {
    expect(redactSecrets('{"password": "hunter2hunter2"}')).not.toContain("hunter2");
    expect(redactSecrets("DB_PASSWORD=supersecret123")).not.toContain("supersecret123");
  });
  test("scrubEnv is case-insensitive", () => {
    expect(scrubEnv({ telegram_bot_token: "x".repeat(30), PATH: "/bin" })).toEqual({ PATH: "/bin" });
  });
});

describe("config fails closed", () => {
  test("parseBool: invalid text uses the fail-closed value", () => {
    expect(parseBool("ture", false, true)).toBe(true);
    expect(parseBool("", true)).toBe(true);
  });
  test("blank GITHUB_APP_* from .env.example does not crash startup", async () => {
    const s = await settingsFromEnv({ GITHUB_TOKEN: "t", GITHUB_APP_ID: "", GITHUB_INSTALLATION_ID: "", GITHUB_APP_PRIVATE_KEY_PATH: "" });
    expect(s.githubAppId).toBeNull();
  });
  test("SIMULATION_MODE typo stays a dry run", async () => {
    expect((await settingsFromEnv({ GITHUB_TOKEN: "t", SIMULATION_MODE: "enabled" })).simulationMode).toBe(true);
  });
});

describe("pr assistant gates", () => {
  const owner = { login: "me" }, c = (body: string) => ({ user: owner, body, author_association: "OWNER" });
  test("owner objection survives a later non-command comment", async () => {
    const r = await evaluateCommentsWithLlm(null, [c("não mergeia ainda"), c("ok, valeu")] as any, () => false, "me");
    expect(r.decision).toBe("blocked");
  });
  test("added line starting with ++ is still scanned", () => {
    expect(addedLinesOf("+++secret\n+ok")).toBe("++secret\nok");
    expect(addedLinesOf("+++ b/file.ts\n+x")).toBe("x");
  });
  test("unknown severity is not demoted to nit", () => {
    expect(normalizeSeverity("high")).toBe("error");
    expect(normalizeSeverity("weird")).toBe("warn");
  });
});

describe("queue", () => {
  test("last failed attempt with a newer event is re-run, not blocked", () => {
    expect(nextStatus("failed", 2, 3, 1)).toEqual(["pending", true]);
    expect(nextStatus("failed", 2, 3, 0)).toEqual(["blocked", false]);
  });
});

describe("misc", () => {
  test("opencode fallback reaches cloud after free models", () => {
    expect(nextModel(["a", "b"], "a", 1)).toBe("b");
    expect(nextModel(["a", "b"], "a", 2)).toContain("litellm");
  });
  test("run() returns after timeout even if output pipe stays open", async () => {
    const t0 = Date.now();
    // Portable long-lived process with a pipe-holding grandchild (no `sh`/`sleep` on Windows).
    const hold = 'const { spawn } = require("node:child_process"); spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "inherit" }); setInterval(() => {}, 1000);';
    const r = await run([process.execPath, "-e", hold], { timeoutMs: 300 });
    expect(r.timedOut).toBe(true);
    expect(Date.now() - t0).toBeLessThan(8000);
  });
  test("branch cleaner keeps branches used by open PRs", async () => {
    const del: string[] = [];
    const gh: any = {
      getUserRepos: async () => [{ owner: { login: "me" }, full_name: "me/r" }], getRepo: async () => ({ default_branch: "main" }),
      getBranches: async () => [{ name: "stack-base" }], compare: async () => ({ ahead_by: 0 }),
      getPulls: async () => [{ head: { ref: "feat" }, base: { ref: "stack-base" } }], deleteBranch: async (_r: string, b: string) => { del.push(b); },
    };
    const telegram: any = { sendMessage: async () => true };
    await new BranchCleanerAgent({ githubClient: gh, allowlist: new RepositoryAllowlist("/nonexistent.json"), telegram, targetOwner: "me" } as any).run();
    expect(del).toEqual([]);
  });
});

describe("telegram + cron policy", () => {
  test("split never cuts inside a tag or entity", async () => {
    const { TelegramNotifier } = await import("../src/notifications/telegram.ts");
    const s = "a".repeat(4040) + "<code>x</code> &amp; tail";
    const cut = TelegramNotifier.safeCut(s, 4045);
    expect(cut).toBe(4040);
    expect(TelegramNotifier.safeCut("a".repeat(10) + "&amp;", 12)).toBe(10);
  });
  test("flow-style cron is detected", async () => {
    const { scanWorkflowText } = await import("../src/agents/security_scanner/workflow-policy.ts");
    const v = scanWorkflowText("on: { schedule: [{ cron: '0 3 * * *' }] }\n# cron: 1 1 * * *\n", "w.yml");
    expect(v).toEqual([{ file: "w.yml", line: 1, cron: "0 3 * * *" }]);
  });
});

describe("autonomy without config file", () => {
  test("owner's repos may merge, other owners stay observe-only", async () => {
    const { AutonomyPolicy } = await import("../src/config/autonomy.ts");
    const p = new AutonomyPolicy("/missing.json", "juninmd");
    expect(p.allowMerge("juninmd/app")).toBe(true);
    expect(p.allowMerge("JuninMD/App")).toBe(true);
    expect(p.allowMerge("other/app")).toBe(false);
  });
});
