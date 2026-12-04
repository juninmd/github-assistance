import { afterEach, expect, mock, test } from "bun:test";
import * as proc from "../src/utils/proc.ts";

// Real subprocess for everything else (sync spawn: the module under mock cannot call itself).
const realRun = (cmd: string[], o: { cwd?: string } = {}) => {
  const p = Bun.spawnSync(cmd, { cwd: o.cwd, stdout: "pipe", stderr: "pipe" });
  return { code: p.exitCode ?? 1, stdout: p.stdout.toString(), stderr: p.stderr.toString(), timedOut: false };
};

// Captured before mock.module: the namespace object is mutated by the mock, so read the
// original functions once (a call-time `proc.run` would recurse into the mock).
const realProcRun = proc.run;
const realProcRunChecked = proc.runChecked;

// The mock is process-wide: delegate to the real proc unless this test is running, so the
// remaining suites keep the timeout/kill semantics they assert on.
let active = false;
let failStatus = false;
mock.module("../src/utils/proc.ts", () => ({
  run: async (cmd: string[], o: any = {}) => {
    if (!active) return realProcRun(cmd, o);
    if (failStatus && cmd[0] === "git" && cmd[1] === "status") return { code: 128, stdout: "", stderr: "fatal: not a git repository", timedOut: false };
    if (cmd.includes("clone")) return realRun(["git", "init", "-q", cmd[cmd.length - 1]], {});
    if (cmd[0] === "opencode" || cmd.includes("--model")) return { code: 0, stdout: "", stderr: "", timedOut: false };
    return realRun(cmd, o);
  },
  runChecked: realProcRunChecked,
}));

const { runOpencodeTask } = await import("../src/agents/opencode/local.ts");

afterEach(() => { active = false; failStatus = false; });

test("a git status failure is reported as failed, not as a successful no_changes run", async () => {
  failStatus = true;
  active = true;
  const prev = process.env.GITHUB_TOKEN;
  process.env.GITHUB_TOKEN = "test-token";
  try {
    const gh: any = { getPulls: async () => [], createPull: async () => { throw new Error("must not open a PR"); } };
    const out = await runOpencodeTask({ githubClient: gh, repository: "acme/app", instructions: "do it", title: "t", baseBranch: "main", log: () => {} });
    expect(out.status).toBe("failed");
  } finally {
    if (prev === undefined) delete process.env.GITHUB_TOKEN; else process.env.GITHUB_TOKEN = prev;
  }
});
