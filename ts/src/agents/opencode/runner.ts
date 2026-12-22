/** OpenCode runner for agent-based repository automation (clone, run, guard, push, PR, audit). */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { semanticMessage } from "../core/commit-message.ts";
import { assignOwner, buildPrBody, requestReviewOwner, setupGitConfig } from "../core/utils.ts";
import { taskModel } from "./models.ts";
import { run, type RunResult } from "../../utils/proc.ts";
import { redactText, scanClone } from "../../utils/secret-scan.ts";
import { authConfigArgs, disableHooks, gitGuardEnv, githubCloneUrl, redactCmd, redactSecrets, scrubEnv } from "../../utils/secure-git.ts";
import type { RepositoryAllowlist } from "../../config/allowlist.ts";
import type { GithubClient } from "../../github/client.ts";
import { TelegramNotifier } from "../../notifications/telegram.ts";
import { ensureContract } from "../core/agent-contract.ts";
import { createAgentPull, DEFAULT_PR_OPTIONS, type PrOptions } from "../core/pr-options.ts";

type Log = (m: string, level?: string) => void;
const envInt = (n: string, d: number, min = 1) => { const v = parseInt(process.env[n] ?? "", 10); return Number.isNaN(v) ? d : Math.max(min, v); };

export class OpencodeRunner {
  cloneTimeout = envInt("OPENCODE_CLONE_TIMEOUT_SECONDS", 120);
  warmupTimeout = envInt("OPENCODE_WARMUP_TIMEOUT_SECONDS", 180); runTimeout = envInt("OPENCODE_RUN_TIMEOUT_SECONDS", 1200);
  pushTimeout = envInt("OPENCODE_PUSH_TIMEOUT_SECONDS", 120); maxAttempts = envInt("OPENCODE_RUN_MAX_ATTEMPTS", 3);
  telegram: TelegramNotifier;
  constructor(private allowlist: RepositoryAllowlist, private log: Log, private gh: GithubClient, telegram?: TelegramNotifier | null, private targetOwner?: string | null, private simulationMode = false) { this.telegram = telegram ?? new TelegramNotifier(); }
  private get sim() { return this.simulationMode || ["1", "true", "yes", "on"].includes((process.env.SIMULATION_MODE ?? "").trim().toLowerCase()); }

  /** Run with scrubbed env and timeout; returns [result, error]. */
  async safeRun(cmd: string[], timeoutSeconds: number, cwd?: string): Promise<[RunResult | null, string | null]> {
    const env = gitGuardEnv(scrubEnv()); env.NODE_OPTIONS ??= "--max-old-space-size=2048"; env.NODE_ENV ??= "production";
    const guarded = disableHooks(cmd);
    const r = await run(guarded, { cwd, env, timeoutMs: timeoutSeconds * 1000 });
    if (r.timedOut) return [null, redactCmd([`Command timed out after ${timeoutSeconds}s:`, ...guarded])];
    if (r.code === 127 && /ENOENT|not found|No such file/i.test(r.stderr)) return [null, `Command not found: ${cmd[0]}`];
    return [r, null];
  }

  private audit(emoji: string, status: string, repository: string, title: string, detail = ""): Promise<boolean> {
    // Progress notices (iniciando/no_changes/…) are info and fold into the digest;
    // real failures are alerts and send immediately (deduped by the gate).
    const priority = ["iniciando", "no_changes"].includes(status) ? "info" : "critical";
    const esc = TelegramNotifier.escapeHtml;
    let text = `${emoji} <b>github-assistance audit</b>\n──────────────────────\n📦 <b>Repo:</b> <code>${esc(repository)}</code>\n🏷 <b>Tarefa:</b> ${esc(title)}\n📊 <b>Status:</b> <code>${esc(status)}</code>`;
    if (detail) text += `\n⚠️ <pre>${esc(detail.slice(0, 300))}</pre>`;
    return this.telegram.sendMessage(text, "HTML", undefined, priority);
  }

  async runOnRepo(repository: string, instructions: string, title: string, agentName = "agent", prOptions: PrOptions = DEFAULT_PR_OPTIONS): Promise<Record<string, any>> {
    if (!this.allowlist.isAllowed(repository)) throw new Error(`opencode denied: Repository ${repository} is not in allowlist`);
    if (this.sim) { this.log(`[SIMULATION] would run opencode on ${repository}: ${title}`, "INFO"); return { status: "simulation", simulation: true }; }
    const model = taskModel();
    const stamp = new Date().toISOString().replace(/\D/g, "").slice(0, 12);
    const branch = "agent/" + title.toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 60) + "-" + stamp;
    await this.audit("🚀", "iniciando", repository, title);
    await ensureContract(this.log);
    const tmp = mkdtempSync(join(tmpdir(), "oc-"));
    let runResult: RunResult | null = null;
    try {
      const [clone, cloneErr] = await this.safeRun(["git", ...authConfigArgs(), "clone", "--depth=1", githubCloneUrl(repository), tmp], this.cloneTimeout);
      const cloneFail = cloneErr ?? (clone && clone.code !== 0 ? redactSecrets(clone.stderr) : null);
      if (cloneFail !== null) { this.log(`[${title}] git clone failed: ${cloneFail}`, "ERROR"); await this.audit("❌", "clone_failed", repository, title, cloneFail.slice(0, 300)); return { status: "clone_failed", error: cloneFail.slice(0, 300) }; }
      await setupGitConfig(tmp);
      const [checkout, checkoutErr] = await this.safeRun(["git", "checkout", "-b", branch], this.cloneTimeout, tmp);
      const checkoutFail = checkoutErr ?? (checkout && checkout.code !== 0 ? redactSecrets(checkout.stderr || checkout.stdout) : null);
      if (checkoutFail !== null) {
        const err = checkoutFail.slice(0, 300);
        this.log(`[${title}] git checkout failed: ${err}`, "ERROR"); await this.audit("❌", "checkout_failed", repository, title, err);
        return { status: "checkout_failed", error: err };
      }
      this.log(`[${title}] Warming up opencode...`);
      const [, warmErr] = await this.safeRun(["opencode", "run", "--model", model, "ping"], this.warmupTimeout, tmp);
      if (warmErr) this.log(`[${title}] warmup skipped: ${warmErr}`, "WARNING");
      let lastStatus = "opencode_failed", lastError = "Unknown opencode error";
      for (let attempt = 0; attempt < this.maxAttempts; attempt++) {
        this.log(`[${title}] Running opencode on ${repository} (attempt ${attempt + 1}/${this.maxAttempts}; model: ${model})...`);
        const [res, err] = await this.safeRun(["opencode", "run", "--model", model, instructions], this.runTimeout, tmp);
        if (err) { lastError = err; lastStatus = err.startsWith("Command timed out") ? "opencode_timeout" : "opencode_unavailable"; this.log(`[${title}] opencode execution error: ${err}`, "WARNING"); }
        else if (res && res.code === 0) { runResult = res; break; }
        else { lastError = redactSecrets(res?.stderr || res?.stdout || `opencode returned exit code ${res?.code}`).slice(0, 300); lastStatus = "opencode_failed"; this.log(`[${title}] opencode failed (rc=${res?.code}): ${lastError}`, "WARNING"); }
      }
      if (!runResult) { const e = lastError.slice(0, 300); await this.audit("❌", lastStatus, repository, title, e); return { status: lastStatus, error: e, stderr: e, model }; }
      const [added, addErr] = await this.safeRun(["git", "add", "-A"], 120, tmp);
      if (addErr || (added && added.code !== 0)) { const err = redactSecrets(addErr ?? added?.stderr ?? "git add failed").slice(0, 300); this.log(`[${title}] git add failed: ${err}`, "ERROR"); return { status: "commit_failed", error: err }; }
      const [stagedRes, stagedErr] = await this.safeRun(["git", "status", "--porcelain"], 120, tmp);
      const staged = stagedRes ?? { code: 1, stdout: "", stderr: stagedErr ?? "", timedOut: false };
      if (staged.code === 0 && !staged.stdout.trim()) { this.log(`[${title}] opencode made no changes.`); await this.audit("ℹ️", "no_changes", repository, title); return { status: "no_changes" }; }
      const findings = await scanClone(tmp);
      if (findings.length) {
        const detail = findings.slice(0, 8).map((h) => `${h.file}:${h.line} -> ${h.rule_id}`).join("; ");
        this.log(`[${title}] Push blocked: secret found in generated content: ${detail}`, "ERROR");
        await this.audit("⛔", "push_blocked_secret", repository, title, detail);
        return { status: "push_blocked_secret", error: `secret found: ${detail}`, findings: detail };
      }
      const [commit, commitErr] = await this.safeRun(["git", "commit", "-m", semanticMessage("feat", agentName, title, `Applied by github-assistance agent \`${agentName}\` via opencode (${model}).`)], 120, tmp);
      if (commitErr || !commit || commit.code !== 0) {
        const err = redactSecrets(commitErr || commit?.stderr || commit?.stdout || "git commit failed").slice(0, 300);
        this.log(`[${title}] git commit failed: ${err}`, "ERROR"); await this.audit("❌", "commit_failed", repository, title, err);
        return { status: "commit_failed", error: err };
      }
      const [push, pushErr] = await this.safeRun(["git", ...authConfigArgs(), "push", "origin", branch], this.pushTimeout, tmp);
      const pushFail = pushErr ?? (push && push.code !== 0 ? redactSecrets(push.stderr) : null);
      if (pushFail !== null) { this.log(`[${title}] git push failed: ${pushFail}`, "ERROR"); await this.audit("❌", "push_failed", repository, title, pushFail.slice(0, 300)); return { status: "push_failed", error: pushFail.slice(0, 300) }; }
    } finally { rmSync(tmp, { recursive: true, force: true }); }
    try {
      const prUrl = await this.openPullRequest(repository, branch, title, (runResult as RunResult | null)?.stdout ?? "", agentName, model, prOptions);
      this.log(`[${title}] PR opened: ${prUrl}`);
      await this.audit("✅", "pr_aberto", repository, title, prUrl);
      return { status: "success", branch, pr_url: prUrl, model, agent: agentName };
    } catch (e: any) {
      const err = redactSecrets(String(e?.message ?? e)).slice(0, 300);
      this.log(`[${title}] openPullRequest failed: ${err}`, "ERROR");
      await this.audit("❌", "pr_failed", repository, title, err);
      return { status: "pr_failed", error: err, branch, model, agent: agentName };
    }
  }

  async openPullRequest(repository: string, branch: string, title: string, output: string, agentName = "agent", model = "opencode", prOptions: PrOptions = DEFAULT_PR_OPTIONS): Promise<string> {
    if (this.sim) { this.log(`[SIMULATION] would open PR for ${repository}: ${title}`, "INFO"); return ""; }
    const repo = await this.gh.getRepo(repository);
    const pr = await createAgentPull(this.gh, repository, { title: `[agent/${agentName}] ${title}`, body: buildPrBody(agentName, title, redactText(output), model), head: branch, base: repo.default_branch }, prOptions, this.log);
    await assignOwner(this.gh, pr, this.targetOwner, this.log);
    await requestReviewOwner(this.gh, pr, this.targetOwner, this.log);
    return pr.html_url;
  }
}
