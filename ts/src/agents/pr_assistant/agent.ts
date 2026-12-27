/** PR Assistant Agent - auto-merges PRs (SHA-locked, MergePolicy-gated) and manages pipelines, conflicts and advisory reviews. */
import { isPaused } from "../../insight/pause.ts";
import { AutonomyPolicy } from "../../config/autonomy.ts";
import type { PR } from "../../github/client.ts";
import { GitHubRateBudgetExhausted } from "../../github/ratelimit.ts";
import { BaseAgent } from "../base-agent.ts";
import { TelegramNotifier } from "../../notifications/telegram.ts";
import type { AgentOpts } from "../agent-types.ts";
import { makeAi } from "../agent-types.ts";
import { mapLimit } from "../core/utils.ts";
import * as billing from "./billing-gate.ts";
import { MergePolicy } from "./merge-policy.ts";
import * as mergeFlow from "./merge-flow.ts";
import * as processFlow from "./process-flow.ts";
import * as gates from "./agent-gates.ts";
import { isTrustedAuthor } from "./agent-gates.ts";
export { ALLOWED_AUTHORS, BOT_REVIEWS, isTrustedAuthor } from "./agent-gates.ts";
import { opencodeReviewEnabled } from "./opencode-reviewer.ts";
import { enabled as flagEnabled } from "./review-flags.ts";
import { botAuthActive, botLogin } from "../../github/bot-auth.ts";
import { reviewerLogins } from "./bot-identity.ts";
import { runLocalChecks, type LocalChecks } from "./local-checks.ts";
import { type OwnerCommands } from "./owner-commands.ts";
import { ReviewRunner, type ReviewOutcome } from "./review-runner.ts";
import { PrTelegramActions } from "./telegram-actions.ts";
import { alertChecksForbidden, alertRateLimited, buildAndSendSummary } from "./telegram-summary.ts";
import { checkPipelineStatus } from "./pipeline.ts";
import { makeMemo } from "../core/memo.ts";

const envInt = (name: string, def: number, min = 0) => { const n = parseInt(process.env[name] || "", 10); return Number.isNaN(n) ? def : Math.max(min, n); };

export type Results = { merged: any[]; pipeline_failures: any[]; skipped: any[]; blocked: any[]; timestamp?: string };
const emptyResults = (): Results => ({ merged: [], pipeline_failures: [], skipped: [], blocked: [] });
const KEYS = ["merged", "pipeline_failures", "skipped", "blocked"] as const;

export class PRAssistantAgent extends BaseAgent {
  targetOwner: string; minPrAgeMinutes: number; prRef: string | null; simulationMode: boolean; commentAiEnabled: boolean;
  autonomy: AutonomyPolicy; mergePolicy = new MergePolicy(); aiClient: { generate(p: string): Promise<string> } | null = null;
  reviews: ReviewRunner; requireReview: boolean; localChecks: LocalChecks;
  /** Authors whose review comments count as the verdict (see bot-identity.ts); the live App login is added at run start. */
  readonly reviewerList: string[];
  get reviewers() { return this.reviewerList; }
  /** Per-run memo for immutable reads (pipeline status per SHA, repo labels/AGENTS.md, file lists). */
  memo = makeMemo();
  readonly runCache: Map<string, any> = new Map();
  isTrusted = (login: string) => {
    if (isTrustedAuthor(login)) return true;
    const norm = (s: string) => s.trim().toLowerCase().replace(/\[bot\]$/, "");
    return this.reviewers.some((r) => norm(r) === norm(login));
  };
  mergeableWaitMs = 250;
  /** The App's live login (`GET /app`), one of the authors whose PRs may be merged. */
  liveBotLogin: string | null = null;
  tgActions: PrTelegramActions;

  constructor(o: AgentOpts) {
    super("pr_assistant", { ...o, enforceRepositoryAllowlist: false });
    this.targetOwner = o.targetOwner ?? "juninmd";
    this.minPrAgeMinutes = o.minPrAgeMinutes ?? 10;
    this.prRef = o.prRef ?? null;
    this.commentAiEnabled = o.commentAiEnabled ?? true;
    this.simulationMode = o.simulationMode ?? false;
    this.requireReview = o.requireReview ?? flagEnabled("MERGE_REQUIRE_REVIEW", true);
    this.reviewerList = reviewerLogins(this.targetOwner, null, botAuthActive());
    this.localChecks = o.localChecks ?? runLocalChecks;
    this.autonomy = new AutonomyPolicy(o.autonomyPolicyPath ?? process.env.AUTONOMY_POLICY_PATH ?? "");
    if (o.aiClient !== undefined) this.aiClient = o.aiClient;
    else if (this.commentAiEnabled) this.aiClient = makeAi(o.ai).client;
    const approvers = (process.env.TELEGRAM_APPROVER_IDS ?? "").split(",").map((x) => x.trim()).filter(Boolean);
    this.tgActions = new PrTelegramActions(this.githubClient, { token: this.telegram.botToken, chatId: this.telegram.chatId, approverIds: approvers }, this.log);
    const active = o.opencodeReviewActive ?? opencodeReviewEnabled();
    this.reviews = new ReviewRunner({
      gh: this.githubClient, log: this.log, forRepository: (r) => this.autonomy.forRepository(r),
      active, budget: envInt("OPENCODE_REVIEW_MAX_PER_RUN", 8), concurrency: envInt("OPENCODE_REVIEW_CONCURRENCY", 2), waitSeconds: envInt("OPENCODE_REVIEW_WAIT_SECONDS", 120), reviewers: this.reviewers, telegram: this.telegram, buttons: (pr) => this.tgActions.keyboard(pr),
    });
  }
  get persona() { return this.getInstructionsSection("## Persona"); }
  get mission() { return this.getInstructionsSection("## Mission"); }
  usesRepositoryAllowlist() { return false; }

  // --- run loop -------------------------------------------------------------
  async run(): Promise<Results> {
    this.runCache?.clear();
    this.log("Starting PR Assistant workflow");
    this.memo?.clear();
    await this.resolveBotLogin();
    await this.tgActions.collect();
    const results: Results = { ...emptyResults(), timestamp: new Date().toISOString() };
    if (isPaused()) { this.log("Bot paused: skipping this PR Assistant round"); return results; }
    let prs: PR[];
    try { prs = await this.getPrsToProcess(); }
    catch (e) {
      if (!(e instanceof GitHubRateBudgetExhausted)) throw e;
      const ref = /^(.+)#(\d+)$/.exec(this.prRef ?? "");
      if (ref) this.recordSkip(results, Number(ref[2]), "", ref[1]!, "rate_limited", e.retryAfterSeconds);
      else await alertRateLimited(this.telegram);
      this.log(`GitHub quota exhausted before the round started; resets in ~${e.retryAfterSeconds}s`, "WARNING");
      return results;
    }
    const queue = [...prs];
    const retry: PR[] = [];
    // A review that could not run is parked and revisited once the other PRs are done, never retried back to back.
    const RETRY_LATER = new Set(["review_pending", "review_unavailable"]);
    const worker = async (second: boolean) => {
      for (let pr = queue.shift(); pr; pr = queue.shift()) {
        const local = emptyResults();
        if (this.deferIfLimited(pr, local)) { results.skipped.push(...local.skipped); continue; }
        try { await this.processPr(pr, local); }
        catch (e: any) {
          if (this.deferIfLimited(pr, local, e)) { results.skipped.push(...local.skipped); continue; }
          this.log(`Error processing PR #${pr.number}: ${e}`, "ERROR");
          local.skipped.push({ pr: pr.number, title: pr.title ?? "Unknown Title", reason: "error", error: String(e?.message ?? e) });
          try {
            const esc = TelegramNotifier.escapeHtml;
            await this.telegram.sendMessage(`❌ <b>PR ASSISTANT — ERRO</b>\n──────────────────────\n📦 <b>Repo:</b> <code>${esc(pr.base?.repo?.full_name ?? "unknown")}</code>  PR: <code>#${pr.number}</code>\n<pre>${esc(String(e?.message ?? e).slice(0, 300))}</pre>`, "HTML");
          } catch { /* best-effort */ }
        }
        // Inner steps swallow API errors, so a verdict reached while limited is not evidence: only a merge stands.
        if (!local.merged.length && this.deferIfLimited(pr, local)) { results.skipped.push(...local.skipped); continue; }
        if (!second && local.skipped.some((x) => RETRY_LATER.has(String(x.reason)))) { retry.push(pr); continue; }
        for (const k of KEYS) results[k].push(...local[k]);
      }
    };
    await Promise.all(Array.from({ length: Math.min(5, prs.length) }, () => worker(false)));
    if (retry.length) {
      this.log(`Revisiting ${retry.length} PR(s) whose review failed, after the rest of the round`);
      queue.push(...retry);
      await Promise.all(Array.from({ length: Math.min(5, retry.length) }, () => worker(true)));
    }
    const limited = results.skipped.some((x) => x.reason === "rate_limited");
    // Webhook job: the queue brings this PR back after the reset, so one message per PR would only be noise.
    if (limited && this.prRef) return results;
    if (limited) await alertRateLimited(this.telegram);
    await buildAndSendSummary(results as any, this.telegram, this.targetOwner);
    await alertChecksForbidden(results, this.telegram);
    return results;
  }
  /** With the quota spent, replaces the PR's outcome with a wait until the reset. */
  private deferIfLimited(pr: PR, local: Results, error?: unknown): boolean {
    const wait = error instanceof GitHubRateBudgetExhausted ? error.retryAfterSeconds : (this.githubClient?.rateLimitedFor?.() ?? 0);
    if (wait <= 0) return false;
    local.skipped = [];
    this.recordSkip(local, pr.number, pr.title ?? "", pr.base?.repo?.full_name ?? "", "rate_limited", wait);
    return true;
  }
  /** Read the App's real login (`<slug>[bot]`) so an App rename can never silently stop approvals from counting. */
  async resolveBotLogin(): Promise<void> {
    try {
      const live = await botLogin();
      if (live) this.liveBotLogin = live;
      if (live && !this.reviewerList.map((r) => r.toLowerCase()).includes(live.toLowerCase())) { this.reviewerList.unshift(live); this.log(`Bot login resolved: ${live}`); }
    } catch (e) { this.log(`Could not resolve the App login (${e}); using configured reviewers`, "WARNING"); }
  }
  async getPrsToProcess(): Promise<PR[]> {
    if (this.prRef) {
      try {
        const i = this.prRef.lastIndexOf("#");
        const num = parseInt(this.prRef.slice(i + 1), 10);
        if (i <= 0 || !Number.isInteger(num) || num <= 0) throw new Error(`invalid PR ref: ${this.prRef}`);
        return [await this.githubClient.getPull(this.prRef.slice(0, i), num)];
      } catch (e) { if (e instanceof GitHubRateBudgetExhausted) throw e; this.log(`Could not resolve PR ref ${this.prRef}: ${e}`, "ERROR"); return []; }
    }
    const issues = await this.githubClient.searchPrs(`is:open is:pr archived:false user:${this.targetOwner}`);
    const resolved = await mapLimit(issues, 8, async (issue) => {
      try { return await this.githubClient.getPrFromIssue(issue); } catch (e) { if (e instanceof GitHubRateBudgetExhausted) throw e; this.log(`Could not resolve PR from issue: ${e}`, "WARNING"); return null; }
    });
    return resolved.filter((p): p is PR => p !== null);
  }
  processPr(pr: PR, results: Results): Promise<void> { return processFlow.processPr(this, pr, results); }
  /** `fresh` skips the per-run memo: a check can register or fail while a long review runs. */
  pipelineStatus(pr: PR, fresh = false): Promise<Record<string, any>> {
    if (fresh) return checkPipelineStatus(this.githubClient, pr);
    const repo = pr.base.repo.full_name;
    return this.memo(`pipeline:${repo}#${pr.number}@${pr.head?.sha ?? ""}`, () => checkPipelineStatus(this.githubClient, pr));
  }

  reviewForced(cmds: OwnerCommands, comments: any[]): boolean { return gates.reviewForced(this, cmds, comments); }
  ownerMerge(pr: PR, results: Results, comments: any[], status: Record<string, any>) { return gates.ownerMerge(this, pr, results, comments, status); }
  recordSkip(results: Results, n: number, title: string, repo: string, reason: string, retryAfter?: number) { return gates.recordSkip(results, n, title, repo, reason, retryAfter); }
  isOldEnough(pr: PR): boolean { return gates.isOldEnough(this, pr); }
  skipYoung(pr: PR, r: Results, repo: string) { return gates.skipYoung(this, pr, r, repo); }
  skipLabeled(pr: PR, r: Results, repo: string) { return gates.skipLabeled(this, pr, r, repo); }
  skipUntrusted(pr: PR, r: Results, repo: string) { return gates.skipUntrusted(this, pr, r, repo); }
  tagNoCi(pr: PR) { return gates.tagNoCi(this, pr); }
  tryAcceptSuggestions(pr: PR) { return gates.tryAcceptSuggestions(this, pr); }
  warnExposedSecrets(pr: PR, comments: any[]) { return gates.warnExposedSecrets(this, pr, comments); }
  handlePipelineAndSkip(pr: PR, results: Results, comments: any[], status?: Record<string, any>): Promise<boolean> { return gates.handlePipelineAndSkip(this, pr, results, comments, status); }
  warnPipelineFailure(pr: PR, status: Record<string, any>, results: Results, comments: any[]) { return gates.warnPipelineFailure(this, pr, status, results, comments); }
  resolveMergeable(pr: PR, repo: string): Promise<PR | null> { return gates.resolveMergeable(this, pr, repo); }
  recordBlocked(results: Results, pr: PR, repo: string, reason: string, sha?: string) { return gates.recordBlocked(results, pr, repo, reason, sha); }
  evaluateComments(pr: PR, comments?: any[]): Promise<[boolean, string]> { return gates.evaluateComments(this, pr, comments); }
  handleConflicts(pr: PR, results: Results, comments: any[] = []) { return gates.handleConflicts(this, pr, results, comments); }
  tryMerge(pr: PR, results: Results, comments: any[], reviewExempt = false, waived = false, opts: mergeFlow.MergeOpts = {}): Promise<void> { return mergeFlow.tryMerge(this, pr, results, comments, reviewExempt, waived, opts); }
  reviewApproved(pr: PR, comments?: any[]): Promise<boolean> { return mergeFlow.reviewApproved(this, pr, comments); }
}
