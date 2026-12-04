import { afterEach, expect, mock, test } from "bun:test";

// Real subprocess for everything else (sync spawn: the module under mock cannot call itself).
const realRun = (cmd: string[], o: { cwd?: string } = {}) => {
  const p = Bun.spawnSync(cmd, { cwd: o.cwd, stdout: "pipe", stderr: "pipe" });
  return { code: p.exitCode ?? 1, stdout: p.stdout.toString(), stderr: p.stderr.toString(), timedOut: false };
};

// Fail only the `git status` probe of the local opencode run; everything else runs for real on a local repo.
let failStatus = false;
mock.module("../src/utils/proc.ts", () => ({
  run: async (cmd: string[], o: any = {}) => {
    if (failStatus && cmd[0] === "git" && cmd[1] === "status") return { code: 128, stdout: "", stderr: "fatal: not a git repository", timedOut: false };
    if (cmd.includes("clone")) return realRun(["git", "init", "-q", cmd[cmd.length - 1]], {});
    if (cmd[0] === "opencode" || cmd.includes("--model")) return { code: 0, stdout: "", stderr: "", timedOut: false };
    return realRun(cmd, o);
  },
  runChecked: realRun,
}));

const { runOpencodeTask } = await import("../src/agents/opencode/local.ts");

afterEach(() => { failStatus = false; });

test("a git status failure is reported as failed, not as a successful no_changes run", async () => {
  failStatus = true;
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
