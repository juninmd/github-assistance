import { afterEach, expect, mock, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import * as proc from "../src/utils/proc.ts";

const realRun = proc.run, realRunChecked = proc.runChecked;
const ok = { code: 0, stdout: "", stderr: "", timedOut: false };
let active = false, attempt = 0, allTimeout = false;
const logs: string[] = [], calls: { cmd: string[]; o: any }[] = [];
mock.module("../src/utils/proc.ts", () => ({
  run: async (cmd: string[], o: any = {}) => {
    if (!active) return realRun(cmd, o);
    calls.push({ cmd, o });
    const exe = String(cmd[0]);
    if (exe.endsWith("opencode")) {
      if (cmd.includes("models")) return { ...ok, stdout: "opencode/one-free\nopencode/two-free\n" };
      attempt++;
      if (allTimeout || attempt === 1) return { code: 124, stdout: "", stderr: "", timedOut: true };
      writeFileSync(join(o.cwd, "change.txt"), "x\n");
      return ok;
    }
    if (cmd.includes("clone")) return realRun(["git", "init", "-q", cmd[cmd.length - 1]], {});
    if (cmd.includes("push")) return ok;
    return realRun(cmd, o);
  },
  runChecked: realRunChecked,
}));

const { runOpencodeTask } = await import("../src/agents/opencode/local.ts");
const { resetModelsCache } = await import("../src/agents/opencode/models.ts");
const savedToken = process.env.GITHUB_TOKEN, savedAttempts = process.env.OPENCODE_RUN_MAX_ATTEMPTS;
const savedGitleaks = process.env.PUSH_GUARD_GITLEAKS, savedSast = process.env.PUSH_GUARD_SAST;

afterEach(() => {
  active = false; attempt = 0; allTimeout = false; logs.length = 0; calls.length = 0;
  for (const [k, v] of [["GITHUB_TOKEN", savedToken], ["OPENCODE_RUN_MAX_ATTEMPTS", savedAttempts], ["PUSH_GUARD_GITLEAKS", savedGitleaks], ["PUSH_GUARD_SAST", savedSast]] as const) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

const fakeGh = (): any => ({
  getPulls: async () => [],
  createPull: async () => ({ number: 4, html_url: "https://github.com/me/r/pull/4", assignees: [], requested_reviewers: [], user: { login: "me" } }),
  addAssigneeToPr: async () => [true, ""],
  requestReviewerOnPr: async () => [true, ""],
});

test("a timed-out opencode attempt continues to the next model instead of aborting", async () => {
  process.env.GITHUB_TOKEN = "test-token";
  process.env.OPENCODE_RUN_MAX_ATTEMPTS = "2";
  process.env.PUSH_GUARD_GITLEAKS = "off";
  process.env.PUSH_GUARD_SAST = "off";
  resetModelsCache();
  active = true;
  const out = await runOpencodeTask({ githubClient: fakeGh(), repository: "me/r", instructions: "do", title: "timeout recovery", baseBranch: "main", log: (m) => logs.push(m) });
  expect(out.status).toBe("task_created");
  expect(attempt).toBe(2);
  expect(logs.join("\n")).toContain("timed out");
});

test("when every attempt times out the task reports opencode_timeout", async () => {
  process.env.GITHUB_TOKEN = "test-token";
  process.env.OPENCODE_RUN_MAX_ATTEMPTS = "2";
  process.env.PUSH_GUARD_GITLEAKS = "off";
  process.env.PUSH_GUARD_SAST = "off";
  resetModelsCache();
  allTimeout = true;
  active = true;
  const out = await runOpencodeTask({ githubClient: fakeGh(), repository: "me/r", instructions: "do", title: "all timeout", baseBranch: "main", log: (m) => logs.push(m) });
  expect(out.status).toBe("opencode_timeout");
  expect(out.timedOut).toBe(true);
  expect(attempt).toBe(2);
});
