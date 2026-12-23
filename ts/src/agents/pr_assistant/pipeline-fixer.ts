/**
 * Autonomous GitHub Actions pipeline fixing: clone the head branch, feed the real error logs to opencode, validate the edit
 * (checks + independent review) and push. Attempts are tracked across runs via a marker comment.
 */
import { closeSync, existsSync, mkdtempSync, openSync, readSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PR } from "../../github/client.ts";
import { run } from "../../utils/proc.ts";
import { scanClone } from "../../utils/secret-scan.ts";
import { findingsInChanged } from "./stuck-guards.ts";
import { authConfigArgs, disableHooks, gitGuardEnv, githubCloneUrl, scrubEnv } from "../../utils/secure-git.ts";
import { semanticMessage } from "../core/commit-message.ts";
import { gateEnv, runProjectChecks } from "./build-check.ts";
import { churnReason } from "./fix-churn.ts";
import { deletionReason } from "./fix-deletions.ts";
import { literalReason } from "./fix-literals.ts";
import { forbiddenPaths, generatedPaths, isForbiddenPath, pruneUntrackedForbidden } from "./forbidden-paths.ts";
import { gitIdentity } from "./bot-identity.ts";
import { GitCommandError, pythonBin, redact, runGit, safeCmd } from "./git.ts";
import { opencodeCmd } from "./review-workspace.ts";
import { verifyPendingFix } from "./review-flow.ts";
import type { GithubClient } from "../../github/client.ts";
import { buildPrompt, fixModels, fixTimeout } from "./pipeline-fixer-config.ts";
export { DEFAULT_MAX_ATTEMPTS, DEFAULT_FIX_TIMEOUT, MANUAL_PIPELINE_LABEL, fixTimeout, fixModels, pipelineFixEnabled, maxAttempts, buildMarker, readAttemptState, previousAttemptFailures, buildPrompt } from "./pipeline-fixer-config.ts";

/** Clone deep enough to have a merge base, with the bot identity for the fix commit. */
async function setupCloneEnvironment(tmp: string, headClone: string): Promise<string> {
  const dir = join(tmp, "repo");
  await runGit(["git", ...authConfigArgs(), "clone", "--depth=100", "--no-single-branch", headClone, dir], tmp);
  const who = gitIdentity();
  await runGit(["git", "config", "user.email", who.email], dir);
  await runGit(["git", "config", "user.name", who.name], dir);
  return dir;
}
async function gitLines(dir: string, args: string[]): Promise<string[]> {
  const r = await run(disableHooks(["git", ...args]), { cwd: dir, timeoutMs: 30_000, env: gitGuardEnv() });
  return r.stdout.split(/\r?\n/).map((f) => f.trim()).filter(Boolean);
}
/** Modified tracked files plus new untracked ones (a fix may only add a file). */
export async function changedFiles(dir: string): Promise<string[]> {
  // Untracked deps/env files are pruned before staging, so they must not veto the fix; tracked ones still do.
  const untracked = (await gitLines(dir, ["ls-files", "--others", "--exclude-standard"])).filter((f) => !isForbiddenPath(f));
  const all = [...new Set([...(await gitLines(dir, ["diff", "--name-only"])), ...untracked])];
  return all;
}
async function discardChanges(dir: string) {
  await run(disableHooks(["git", "reset", "--hard", "HEAD"]), { cwd: dir, timeoutMs: 60_000, env: gitGuardEnv() });
  await run(disableHooks(["git", "clean", "-fd"]), { cwd: dir, timeoutMs: 60_000, env: gitGuardEnv() });
}
export function summarizeOpencodeOutput(text?: string): string {
  const lines = (text ?? "").replace(/\x1b\[[0-9;]*m/g, "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return lines.slice(-6).join(" | ").slice(0, 500);
}
export type Accept = (dir: string) => Promise<[boolean, string]>;
/** Run opencode agentically; [model used, error]. A model only counts when it changed files and `accept` approves. */
export async function runOpencodeFix(dir: string, prompt: string, accept?: Accept): Promise<[string, string]> {
  let lastError = "";
  const env: Record<string, string | undefined> = scrubEnv();
  env.NODE_OPTIONS ??= "--max-old-space-size=2048";
  env.NODE_ENV ??= "production";
  let feedback = "";
  for (const model of fixModels()) {
    try {
      const r = await run([opencodeCmd(), "run", "--model", model, prompt + feedback], { cwd: dir, env, timeoutMs: fixTimeout() * 1000 });
      if (r.code === 0) {
        if (!(await changedFiles(dir)).length) { lastError = `${model} made no file changes`; continue; }
        if (!accept) return [`opencode/${model}`, ""];
        const [ok, reason] = await accept(dir);
        if (ok) return [`opencode/${model}`, ""];
        lastError = `${model} edit rejected: ${reason}`;
        feedback = `\n\nA PREVIOUS ATTEMPT WAS REJECTED. Fix this and try again:\n${reason.slice(0, 1500)}`;
        await discardChanges(dir);
        continue;
      }
      const timedOut = r.timedOut || r.code === 124;
      // A timeout often leaves a finished edit behind; the full gate below decides whether it is good enough to push.
      if (timedOut && accept && (await changedFiles(dir)).length) {
        const [ok, reason] = await accept(dir);
        if (ok) return [`opencode/${model}`, ""];
        lastError = `${model} timed out and its partial edit was rejected: ${reason}`;
        feedback = `\n\nA PREVIOUS ATTEMPT RAN OUT OF TIME AND WAS REJECTED. Make a smaller edit:\n${reason.slice(0, 1500)}`;
      } else lastError = timedOut ? `${model} timed out after ${fixTimeout()}s without a usable edit` : `${model} exited ${r.code}: ${summarizeOpencodeOutput((r.stderr || "") + "\n" + (r.stdout || ""))}`;
      await discardChanges(dir);
    } catch (e) { lastError = `${model} failed to execute: ${(e as Error).name}`; await discardChanges(dir); }
  }
  return ["", lastError];
}
const fixLimit = (name: string, fallback: number) => {
  const n = parseInt(process.env[name] || "", 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

/** Lightweight sanity checks on the opencode edit before pushing. */
export async function validateChanges(dir: string, changed: string[], pr?: PR | null): Promise<[boolean, string]> {
  // Tetos do auto-fix (#180): um fix pequeno e revisável, nunca uma avalanche.
  const maxFiles = fixLimit("REVIEW_FIX_MAX_FILES", 10);
  if (changed.length > maxFiles) return [false, `Automated fix rejected: ${changed.length} files changed (limit ${maxFiles})`];
  const maxBytes = fixLimit("REVIEW_FIX_MAX_BYTES", 200_000);
  let totalBytes = 0;
  const binary: string[] = [];
  for (const f of changed) {
    const p = join(dir, f);
    if (!existsSync(p)) continue;
    try {
      const st = statSync(p);
      if (!st.isFile()) continue;
      totalBytes += st.size;
      if (st.size > 0 && binary.length === 0) {
        const fd = openSync(p, "r");
        try {
          const buf = Buffer.alloc(Math.min(8192, st.size));
          const read = readSync(fd, buf, 0, buf.length, 0);
          if (buf.subarray(0, read).includes(0)) binary.push(f);
        } finally { closeSync(fd); }
      }
    } catch { /* arquivo sumiu entre a listagem e a leitura: os outros gates veem */ }
  }
  if (binary.length) return [false, `Automated fix must not commit binary files: ${JSON.stringify(binary.slice(0, 8))}`];
  if (totalBytes > maxBytes) return [false, `Automated fix rejected: ${totalBytes} bytes changed (limit ${maxBytes})`];
  // opencode.json configures the agent tooling (plugins, providers): a fix must not change it, and the gates must see it to reject it.
  if (changed.includes("opencode.json")) return [false, "Automated fix must not change opencode.json (agent tooling config)"];
  if (pr) {
    const author = pr.user?.login ?? "";
    if (author.endsWith("[bot]") || author.toLowerCase().includes("dependabot")) {
      const wf = changed.filter((f) => f.startsWith(".github/workflows/"));
      if (wf.length) return [false, `Automated fix cannot modify workflows for bot PRs: ${JSON.stringify(wf)}`];
    }
  }
  const banned = forbiddenPaths(changed);
  if (banned.length) return [false, `Automated fix must not commit build artifacts, dependencies, env files or agent instructions: ${JSON.stringify(banned.slice(0, 8))}`];
  const generated = generatedPaths(dir, changed);
  if (generated.length) return [false, `Automated fix must not hand-edit generated files (edit the source and regenerate): ${JSON.stringify(generated.slice(0, 8))}`];
  const churn = await churnReason(dir);
  if (churn) return [false, `Automated fix rejected: ${churn}`];
  const deletion = await deletionReason(dir);
  if (deletion) return [false, `Automated fix rejected: ${deletion}`];
  const literal = await literalReason(dir);
  if (literal) return [false, `Automated fix rejected: ${literal}`];
  const chk = await run(disableHooks(["git", "diff", "--check"]), { cwd: dir, timeoutMs: 60_000, env: gitGuardEnv() });
  const out = (chk.stdout || chk.stderr || "").trim();
  // Whitespace nits are not worth a rejected fix; only conflict markers are.
  if (chk.code !== 0 && out.includes("conflict marker")) return [false, `git diff --check failed: ${out.slice(0, 300)}`];
  const py = changed.filter((f) => f.endsWith(".py") && existsSync(join(dir, f)));
  const python = pythonBin();
  if (py.length && python) {
    const c = await run([python, "-m", "py_compile", ...py], { cwd: dir, timeoutMs: 120_000 });
    if (c.code !== 0) return [false, `py_compile failed: ${(c.stderr || c.stdout || "").trim().slice(0, 300)}`];
  }
  return [true, "git diff --check" + (py.length && python ? ", py_compile" : "")];
}
/** One pipeline fix attempt via opencode: [success, message, pushed_sha]. */
export async function fixPipelineAutonomously(gh: GithubClient, pr: PR, errorLogs: string, failedChecks: string[], attempt: number, maxAttemptsValue: number, previous: string[] = []): Promise<[boolean, string, string]> {
  if (!errorLogs.trim()) return [false, "No pipeline error logs available to act on", ""];
  if (pr.head.repo.full_name !== pr.base.repo.full_name) return [false, "PR head is a fork — cannot push fixes", ""];
  const head = pr.head.ref;
  const tmp = mkdtempSync(join(tmpdir(), "pipeline-fix-"));
  try {
    const dir = await setupCloneEnvironment(tmp, githubCloneUrl(pr.head.repo.full_name));
    await runGit(["git", "checkout", head], dir);
    const summary: Record<string, string> = {};
    const acceptFix: Accept = async (d) => {
      const changedNow = await changedFiles(d);
      const [valid, checks] = await validateChanges(d, changedNow, pr);
      if (!valid) return [false, checks];
      const [built, build] = await runProjectChecks(d, gateEnv());
      if (!built) return [false, build];
      const [reviewed, review] = await verifyPendingFix(gh, d, pr);
      if (!reviewed) return [false, review];
      summary.changed = changedNow.join(", "); summary.checks = `${checks}, ${build}, ${review}`;
      return [true, ""];
    };
    const [used, err] = await runOpencodeFix(dir, buildPrompt(errorLogs, failedChecks, previous), acceptFix);
    if (!used) return [false, `opencode did not produce a fix${err ? `: ${err}` : ""}`, ""];
    if (!summary.changed) {
      if (!(await changedFiles(dir)).length) return [false, "opencode made no file changes", ""];
      const [ok, reason] = await acceptFix(dir);
      if (!ok) return [false, `Auto-fix not pushed: ${reason}`, ""];
    }
    await pruneUntrackedForbidden(dir);
    // Stage explícito só do que foi validado (#180) — nada de `git add -A`:
    // revalida o conjunto pós-prune e adiciona exatamente esses caminhos.
    const staged = await changedFiles(dir);
    const [stagedOk, stagedReason] = await validateChanges(dir, staged, pr);
    if (!stagedOk) return [false, `Auto-fix not pushed: ${stagedReason}`, ""];
    if (staged.length) await runGit(["git", "add", "--", ...staged], dir);
    // Only what this fix commits can leak: files already on the remote (fixtures, big assets) must not veto it.
    const findings = findingsInChanged(await scanClone(dir), staged);
    if (findings.length) return [false, `Fix not pushed: secret found in ${findings.slice(0, 8).map((h) => `${h.file}:${h.line} -> ${h.rule_id}`).join("; ")}`, ""];
    await runGit(["git", "commit", "-m", semanticMessage("fix", "ci", "corrige falha de pipeline do PR", `Tentativa ${attempt}/${maxAttemptsValue} via ${used}.`)], dir);
    await runGit(["git", ...authConfigArgs(), "push", "origin", head], dir);
    const sha = (await runGit(["git", "rev-parse", "HEAD"], dir)).stdout.trim();
    const files = summary.changed!.split(", ").map((f) => `\`${f}\``).join(", ");
    return [true, `Pushed pipeline fix (attempt ${attempt}/${maxAttemptsValue})\n**Files:** ${files}\n**Model/Provider:** ${used}\n**Checks:** ${summary.checks}`, sha];
  } catch (e) {
    if (e instanceof GitCommandError) return [false, e.timedOut ? `Pipeline fix timed out: ${safeCmd(e.cmd)}` : `Git command failed: ${safeCmd(e.cmd)} — ${redact(e.stderr || "")}`, ""];
    return [false, "Error fixing pipeline", ""];
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}
