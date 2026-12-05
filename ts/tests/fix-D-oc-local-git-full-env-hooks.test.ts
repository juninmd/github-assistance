import { afterEach, expect, mock, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import * as proc from "../src/utils/proc.ts";

// Captured before mock.module: the original run() for every command outside this test (the mock is process-wide).
const realRun = proc.run;
const ok = { code: 0, stdout: "", stderr: "", timedOut: false };
const calls: { cmd: string[]; o: any }[] = [];
let active = false;

// Inside this test: record git calls, make the agent edit a file, stub push so no network is used.
mock.module("../src/utils/proc.ts", () => ({
  run: async (cmd: string[], o: any = {}) => {
    if (!active) return realRun(cmd, o);
    calls.push({ cmd, o });
    if (cmd[0] === "opencode" && o.cwd === undefined) return ok;
    if (cmd.includes("--model")) { writeFileSync(join(o.cwd, "change.txt"), "x\n"); return ok; }
    if (cmd.includes("clone")) return realRun(["git", "init", "-q", cmd[cmd.length - 1]], {});
    if (cmd.includes("push")) return ok;
    return realRun(cmd, o);
  },
  runChecked: proc.runChecked,
}));

const { runOpencodeTask } = await import("../src/agents/opencode/local.ts");

afterEach(() => { active = false; calls.length = 0; });

test("git commit and push never inherit the full process env (token must not reach agent-written hooks)", async () => {
  const saved = { t: process.env.GITHUB_TOKEN, p: process.env.GH_PAT };
  process.env.GITHUB_TOKEN = "test-token";
  process.env.GH_PAT = "test-pat";
  active = true;
  try {
    const gh: any = { getPulls: async () => [], createPull: async () => { throw new Error("stop after push"); } };
    await runOpencodeTask({ githubClient: gh, repository: "acme/app", instructions: "do it", title: "t", baseBranch: "main", log: () => {} });
    const push = calls.find((c) => c.cmd.includes("push"));
    expect(push).toBeDefined();
    expect(push!.o.env).toBeDefined();
    expect(push!.o.env.GITHUB_TOKEN).toBeUndefined();
    expect(push!.o.env.GH_PAT).toBeUndefined();
    expect(push!.cmd).toContain("core.hooksPath=/dev/null");
    const commit = calls.find((c) => c.cmd.includes("commit"));
    expect(commit!.cmd).toContain("core.hooksPath=/dev/null");
    expect(commit!.o.env.GITHUB_TOKEN).toBeUndefined();
  } finally {
    if (saved.t === undefined) delete process.env.GITHUB_TOKEN; else process.env.GITHUB_TOKEN = saved.t;
    if (saved.p === undefined) delete process.env.GH_PAT; else process.env.GH_PAT = saved.p;
  }
}, 60_000);
