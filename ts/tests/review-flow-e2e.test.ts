import { afterEach, beforeEach, expect, test } from "bun:test";
import { ReviewInfraError } from "../src/agents/pr_assistant/review-errors.ts";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { runReview, verifyPendingFix } from "../src/agents/pr_assistant/review-flow.ts";
import { resetModelCache } from "../src/agents/pr_assistant/review-models.ts";
import { clonePrHead, cleanupStaleReviewDirs, litellmBase, localDiff, resetTrace, lastTrace, reviewEnv, reviewModel, reviewTimeout, runOpencode } from "../src/agents/pr_assistant/review-workspace.ts";
import { REQUEST_CHANGES } from "../src/agents/pr_assistant/review-verdict.ts";
import { DEFAULT_LITELLM_API_BASE } from "../src/config/settings.ts";
import { fakeExecutable, installFakeWhich, prependPath, resetFakeWhich, tmp } from "./helpers.ts";
import { existsSync, readFileSync, utimesSync } from "node:fs";

const saved = { ...process.env };
// The fake-opencode e2e cases pass a large prompt as a single argv; through a
// `.cmd` shim cmd.exe mangles quotes/newlines in it (exit 127). They run on Linux CI.
const WIN32 = process.platform === "win32";
beforeEach(() => resetModelCache());
afterEach(() => { for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]; Object.assign(process.env, saved); resetModelCache(); resetTrace(); resetFakeWhich(); });
const sh = async (cwd: string, ...args: string[]) => { const p = Bun.spawn(args, { cwd, stdout: "pipe", stderr: "pipe" }); const out = await new Response(p.stdout).text(); await p.exited; return out.trim(); };

/** Local bare "GitHub" (https://github.com/o/r.git → file://…), a fake `opencode` on PATH and an isolated HOME. */
async function world(mode: { reviewVerdict: string; fixReview?: string }) {
  const root = tmp(), remote = join(root, "r.git"), seedDir = join(root, "seed"), bin = join(root, "bin"), home = join(root, "home");
  mkdirSync(bin); mkdirSync(home);
  await sh(root, "git", "init", "-q", "--bare", remote);
  await sh(root, "git", "clone", "-q", remote, seedDir);
  await sh(seedDir, "git", "config", "user.email", "t@t"); await sh(seedDir, "git", "config", "user.name", "t");
  writeFileSync(join(seedDir, "a.txt"), "1\n"); await sh(seedDir, "git", "add", "-A"); await sh(seedDir, "git", "commit", "-qm", "base"); await sh(seedDir, "git", "push", "-q", "origin", "HEAD:main");
  await sh(seedDir, "git", "checkout", "-q", "-b", "feature"); writeFileSync(join(seedDir, "a.txt"), "1\nbug\n"); await sh(seedDir, "git", "commit", "-qam", "feat"); await sh(seedDir, "git", "push", "-q", "origin", "feature");
  // Forward-slash file URL: backslashes in a gitconfig value are escape characters.
  writeFileSync(join(root, "gitconfig"), `[url "${pathToFileURL(remote).href}"]\n\tinsteadOf = https://github.com/o/r.git\n`);
  const replies = { review: mode.reviewVerdict, fixReview: mode.fixReview ?? '{"verdict":"APPROVE","summary":"fix ok"}' };
  for (const [k, v] of Object.entries(replies)) writeFileSync(join(bin, k + ".txt"), v);
  const exe = fakeExecutable(bin, "opencode", `#!/bin/sh
D="$(dirname "$0")"
case "$1" in
  models) echo opencode/x-free; exit 0;;
  --version) echo 2.3.0; exit 0;;
esac
case "$7" in
  *"CORREÇÃO AUTOMÁTICA"*) cat "$D/fixReview.txt";;
  *) cat "$D/review.txt";;
esac
`, `import { readFileSync } from "node:fs";
import { join } from "node:path";
const args = process.argv.slice(2);
if (args[0] === "models") { console.log("opencode/x-free"); process.exit(0); }
if (args[0] === "--version") { console.log("2.3.0"); process.exit(0); }
const prompt = args.some((a) => a.includes("CORREÇÃO AUTOMÁTICA"));
process.stdout.write(readFileSync(join(import.meta.dir, prompt ? "fixReview.txt" : "review.txt"), "utf8"));
`);
  installFakeWhich({ opencode: exe });
  prependPath(bin);
  Object.assign(process.env, { HOME: home, GIT_CONFIG_GLOBAL: join(root, "gitconfig"), GITHUB_TOKEN: "tok", GITHUB_OWNER: "juninmd", OPENCODE_REVIEW_MAX_FREE_MODELS: "1" });
  const headSha = await sh(seedDir, "git", "rev-parse", "HEAD");
  const pr = { number: 5, title: "Titulo", body: "### Evidências\nSaída dos testes: 10 passed, 0 failed", user: { login: "juninmd" }, head: { ref: "feature", sha: headSha, repo: { full_name: "o/r" } }, base: { ref: "main", repo: { full_name: "o/r" } } } as any;
  const gh = { getFiles: async () => [{ filename: "a.txt", patch: "@@ -1 +1,2 @@\n 1\n+bug" }] } as any;
  return { root, remote, pr, gh, bin };
}
test.skipIf(WIN32)("e2e: approve path — clone, opencode review, no push", async () => {
  const w = await world({ reviewVerdict: '{"verdict":"APPROVE","summary":"ok"}' });
  const before = await sh(w.remote, "git", "rev-parse", "feature");
  const v = await runReview(w.gh, w.pr);
  expect(v?.verdict).toBe("APPROVE"); expect(v?.model).toBe("opencode/x-free");
  expect(await sh(w.remote, "git", "rev-parse", "feature")).toBe(before);
});
test.skipIf(WIN32)("e2e: a blocker whose quoted code does not exist is cleared — no block", async () => {
  const fake = '{"verdict":"REQUEST_CHANGES","summary":"Diff expõe credenciais","findings":[{"file":"a.txt","line":1,"severity":"error","evidence":"rcon_password = admin123","issue":"Credenciais expostas"},{"file":"other/gone.txt","severity":"error","issue":"arquivo removido"}]}';
  const w = await world({ reviewVerdict: fake });
  const before = await sh(w.remote, "git", "rev-parse", "feature");
  const v = await runReview(w.gh, w.pr);
  expect(v!.verdict).toBe("APPROVE"); expect(v!.findings).toEqual([]);
  expect(v!.summary).not.toContain("credenciais"); expect(v!.summary).toContain("2 alegação");
  expect(v!.harness).toStartWith("opencode");
  expect(await sh(w.remote, "git", "rev-parse", "feature")).toBe(before);
});
test.skipIf(WIN32)("e2e: a real blocker keeps its block and gets the line of the quoted code", async () => {
  const real = '{"verdict":"APPROVE","summary":"ok","findings":[{"file":"a.txt","line":40,"severity":"error","issue":"x"},{"file":"a.txt","line":40,"severity":"error","evidence":"+bug   ","issue":"linha bug quebra o parser: entrada 1 gera saída inválida"}]}';
  const w = await world({ reviewVerdict: real });
  const v = await runReview(w.gh, w.pr);
  // no quote → capped at warn (and line 40 is not in the diff); the quoted one is grounded at line 2 and overrides the model's APPROVE
  expect(v!.verdict).toBe(REQUEST_CHANGES);
  expect(v!.findings.map((f) => [f.line, f.severity])).toEqual([[0, "warn"], [2, "error"]]);
});
test.skipIf(WIN32)("e2e: the prompt names the branches and carries no diff", async () => {
  const w = await world({ reviewVerdict: '{"verdict":"APPROVE","summary":"ok"}' });
  const dir = join(w.root, "more"); await sh(w.root, "git", "clone", "-q", "--branch", "feature", w.remote, dir);
  await sh(dir, "git", "config", "user.email", "t@t"); await sh(dir, "git", "config", "user.name", "t");
  writeFileSync(join(dir, "x.mocks.dart"), "// Mocks generated by Mockito\nSECRET_IN_MOCK\n"); writeFileSync(join(dir, "bun.lock"), "LOCK_BODY\n");
  await sh(dir, "git", "add", "-A"); await sh(dir, "git", "commit", "-qm", "gen"); await sh(dir, "git", "push", "-q", "origin", "feature");
  writeFileSync(join(w.bin, "opencode"), `#!/bin/sh\nD="$(dirname "$0")"\ncase "$1" in models) echo opencode/x-free; exit 0;; --version) echo 2.3.0; exit 0;; esac\nprintf '%s' "$7" >> "$D/prompt.txt"\ncat "$D/review.txt"\n`); chmodSync(join(w.bin, "opencode"), 0o755);
  const gh = { getFiles: async () => [{ filename: "a.txt", patch: "@@ -1 +1,2 @@\n 1\n+bug" }, { filename: "x.mocks.dart", patch: "" }, { filename: "bun.lock", patch: "" }] } as any;
  const v = await runReview(gh, { ...w.pr, head: { ...w.pr.head, sha: await sh(dir, "git", "rev-parse", "HEAD") } });
  const prompt = readFileSync(join(w.bin, "prompt.txt"), "utf8");
  expect(prompt).toContain("Branches deste PR"); expect(prompt).toContain("git diff origin/main HEAD");
  expect(prompt).not.toContain("+bug"); expect(prompt).not.toContain("SECRET_IN_MOCK"); expect(prompt).not.toContain("LOCK_BODY");
  expect(v!.verdict).toBe("APPROVE");
});
test("workspace: a PR behind its base is diffed against the merge-base, not the base tip", async () => {
  const w = await world({ reviewVerdict: "x" });
  const mergeBase = await sh(w.remote, "git", "rev-parse", "main");
  const dir = join(w.root, "adv"); await sh(w.root, "git", "clone", "-q", "--branch", "main", w.remote, dir);
  await sh(dir, "git", "config", "user.email", "t@t"); await sh(dir, "git", "config", "user.name", "t");
  writeFileSync(join(dir, "b.txt"), "base moved\n"); await sh(dir, "git", "add", "-A"); await sh(dir, "git", "commit", "-qm", "base moves"); await sh(dir, "git", "push", "-q", "origin", "main");
  const stale = await localDiff(await clonePrHead(w.pr, tmp(), "tok"), "main", 1e6);
  expect(stale).toContain("b.txt"); // the old behaviour: the base's new file looks deleted by the PR
  const exact = await localDiff(await clonePrHead(w.pr, tmp(), "tok", mergeBase), "main", 1e6);
  expect(exact).toContain("+bug"); expect(exact).not.toContain("b.txt");
  const fallback = await localDiff(await clonePrHead(w.pr, tmp(), "tok", "0".repeat(40)), "main", 1e6);
  expect(fallback).toContain("+bug"); // unknown merge-base → base tip, never a failed review
}, 30_000);
test.skipIf(WIN32)("run-review: dependency bots are not asked for evidence", async () => {
  const w = await world({ reviewVerdict: '{"verdict":"APPROVE","summary":"ok"}' });
  const bot = await runReview(w.gh, { ...w.pr, body: "Bumps x", user: { login: "dependabot[bot]" } });
  expect(bot!.findings).toEqual([]);
});
test("run-review: without token it is an infra error (deferred, never waived into a merge)", async () => {
  const w = await world({ reviewVerdict: "x" });
  delete process.env.GITHUB_TOKEN; delete process.env.GH_PAT;
  expect(runReview(w.gh, w.pr)).rejects.toBeInstanceOf(ReviewInfraError);
}, 30_000);
test.skipIf(WIN32)("run-review: evidence warning is appended when the PR body has none", async () => {
  const w = await world({ reviewVerdict: '{"verdict":"APPROVE","summary":"ok"}' });
  const v = await runReview(w.gh, { ...w.pr, body: "sem nada" });
  expect(v!.findings.some((f) => f.file === "(descrição do PR)" && f.severity === "warn")).toBe(true);
});
test.skipIf(WIN32)("verifyPendingFix: approved / rejected / unavailable honours PIPELINE_FIX_REQUIRE_REVIEW", async () => {
  const w = await world({ reviewVerdict: "x" });
  const dir = join(w.root, "work"); await sh(w.root, "git", "clone", "-q", "--branch", "feature", w.remote, dir);
  await sh(dir, "git", "fetch", "-q", "origin", "main:refs/remotes/origin/main");
  writeFileSync(join(dir, "a.txt"), "1\nchanged\n"); writeFileSync(join(dir, "new.txt"), "n\n");
  const [ok, msg] = await verifyPendingFix(w.gh, dir, w.pr);
  expect(ok).toBe(true); expect(msg).toContain("fix review approved");
  writeFileSync(join(w.bin, "fixReview.txt"), '{"verdict":"REQUEST_CHANGES","summary":"no","findings":[{"file":"a.txt","severity":"error","issue":"regression"}]}');
  const [ok2, msg2] = await verifyPendingFix(w.gh, dir, w.pr);
  expect(ok2).toBe(false); expect(msg2).toContain("fix review rejected"); expect(msg2).toContain("regression");
  writeFileSync(join(w.bin, "fixReview.txt"), "not json");
  expect((await verifyPendingFix(w.gh, dir, w.pr))[0]).toBe(true);
  process.env.PIPELINE_FIX_REQUIRE_REVIEW = "true";
  const [ok3, msg3] = await verifyPendingFix(w.gh, dir, w.pr); expect(ok3).toBe(false); expect(msg3).toContain("unavailable");
});

// --- workspace -----------------------------------------------------------
test("workspace: litellmBase falls back to the default on empty or invalid values", () => {
  process.env.LITELLM_API_BASE = "";
  expect(litellmBase()).toBe(DEFAULT_LITELLM_API_BASE);
  delete process.env.LITELLM_API_BASE;
  expect(litellmBase()).toBe(DEFAULT_LITELLM_API_BASE);
  for (const bad of ["   ", '""', "/"]) {
    process.env.LITELLM_API_BASE = bad;
    expect(litellmBase()).toBe(DEFAULT_LITELLM_API_BASE);
  }
  process.env.LITELLM_API_BASE = "http://x:4000";
  expect(litellmBase()).toBe("http://x:4000/v1");
  process.env.LITELLM_API_BASE = "http://x:4000/v1/";
  expect(litellmBase()).toBe("http://x:4000/v1");
});

test("workspace: stale cleanup, base normalisation, defaults, config, diff truncation, clone failure", async () => {
  const root = tmp(); mkdirSync(join(root, "pr-review-old")); mkdirSync(join(root, "pr-review-new"));
  utimesSync(join(root, "pr-review-old"), 0, 0);
  cleanupStaleReviewDirs(root); expect(existsSync(join(root, "pr-review-old"))).toBe(false); expect(existsSync(join(root, "pr-review-new"))).toBe(true);
  process.env.LITELLM_API_BASE = "http://x:4000"; expect(litellmBase()).toBe("http://x:4000/v1");
  process.env.LITELLM_API_BASE = "http://x:4000/v1/"; expect(litellmBase()).toBe("http://x:4000/v1");
  delete process.env.OPENCODE_REVIEW_TIMEOUT; delete process.env.OPENCODE_REVIEW_MODEL;
  expect(reviewTimeout()).toBe(300); expect(reviewModel()).toBe("litellm/cloud/auto");
  process.env.OPENCODE_REVIEW_TIMEOUT = "15"; process.env.OPENCODE_REVIEW_MODEL = "litellm/other"; expect(reviewTimeout()).toBe(15); expect(reviewModel()).toBe("litellm/other");
  process.env.LITELLM_API_BASE = "http://litellm:4000/v1";
  const env = reviewEnv({ LITELLM_API_KEY: "k", LITELLM_API_BASE: "http://litellm:4000/v1", GITHUB_TOKEN: "secret" });
  expect(env.OPENCODE_CONFIG_CONTENT).toContain("cloud/auto");
  expect(env.OPENCODE_CONFIG_CONTENT).toContain("http://litellm:4000/v1");
  expect(env.GITHUB_TOKEN).toBeUndefined();
  const w = await world({ reviewVerdict: "x" });
  const dir = await clonePrHead(w.pr, tmp(), "tok");
  expect((await localDiff(dir, "main", 10)).length).toBe(10);
  expect(await localDiff(dir, "main", 1e6)).toContain("+bug");
  await expect(clonePrHead({ ...w.pr, head: { ...w.pr.head, ref: "nope" } }, tmp(), "tok")).rejects.toThrow("review clone failed");
}, 30_000);
test.skipIf(WIN32)("workspace: runOpencode success records a trace; failure/timeouts → null", async () => {
  const w = await world({ reviewVerdict: '{"verdict":"APPROVE"}' });
  resetTrace(); expect(lastTrace()).toBeNull();
  const out = await runOpencode(w.root, "prompt", "m", 5); expect(out).toContain("APPROVE");
  expect(lastTrace()?.harness).toStartWith("opencode"); expect(lastTrace()?.model).toBe("m");
  const failing = fakeExecutable(w.bin, "opencode", "#!/bin/sh\nexit 1\n", "process.exit(1);\n");
  installFakeWhich({ opencode: failing });
  expect(await runOpencode(w.root, "p", "m", 5)).toBeNull();
  const slow = fakeExecutable(w.bin, "opencode", "#!/bin/sh\nsleep 5\n", "setTimeout(() => {}, 5000);\n");
  installFakeWhich({ opencode: slow });
  expect(await runOpencode(w.root, "p", "m", 0.2)).toBeNull();
});
