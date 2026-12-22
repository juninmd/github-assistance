/** PR reviews (opencode, LiteLLM as gateway) for the PR Assistant. The SHA-pinned verdict comment is what the merge gate reads. */
import type { RepoAutonomy } from "../../config/autonomy.ts";
import { allowsWrite } from "../../config/autonomy.ts";
import type { GithubClient, PR } from "../../github/client.ts";
import { Semaphore } from "../../utils/semaphore.ts";
import { approvalFor } from "./review-approval.ts";
import { prFingerprint } from "./diff-fingerprint.ts";
import { isDependencyBot } from "./dependency-lane.ts";
import { ReviewInfraError } from "./review-errors.ts";
import { notifyReview } from "./notifications.ts";
import { decideWaiver, hasWaiver, pendingComment, pendingSince, waiverComment, waiverEnabled } from "./review-waiver.ts";
import * as flags from "./review-flags.ts";
import { runReview } from "./review-flow.ts";
import type { ReviewVerdict as Verdict } from "./review-verdict.ts";
import { applyGate, gateEnabled, leaveDraft } from "./review-gate.ts";
import { hasLabel } from "../core/pr-options.ts";
import { reconcileLabels, desiredReviewLabels } from "../core/label-reconcile.ts";
import { inlineComments, prLines } from "./review-lines.ts";
import { LABEL_COLORS, LABEL_APPROVED, LABEL_CHANGES, LABEL_CRITICAL, blocks, isApproved, buildReviewComment, verdictLabel, finalizeVerdict, type ReviewVerdict } from "./review-verdict.ts";
const REVIEW_OWNED = [LABEL_APPROVED, LABEL_CHANGES, LABEL_CRITICAL];

const MAX_FAILURES = 3;
type Log = (m: string, level?: string) => void;
/** approved: explicit APPROVE for the current SHA/diff; blocked: REQUEST_CHANGES; deferred: could not run now (infra error, budget, or model outage still young); waived: models failed long enough on a small diff, notice posted, merge may go on; unreviewed: no verdict; skipped: dependency bots take the dependency lane. */
export type ReviewOutcome = "approved" | "blocked" | "deferred" | "unreviewed" | "skipped" | "waived";

export class ReviewRunner {
  active: boolean;
  private slot: Semaphore; // concurrent opencode (Node) reviews: 5 in parallel OOMKilled the pod, so keep it small
  private started = 0;
  private brokenByFailures = false;
  private failures = 0; // consecutive model failures; infra errors (token, clone) never count
  private waived = 0;
  constructor(private o: { gh: GithubClient; log: Log; forRepository: (r: string) => RepoAutonomy; active: boolean; budget: number; waitSeconds: number; concurrency?: number; reviewers?: string[];
    telegram?: { sendMessage(t: string, m?: string, markup?: object): Promise<boolean> }; buttons?: (pr: PR) => object | null; review?: (gh: GithubClient, pr: PR) => Promise<Verdict | null> }) {
    this.active = o.active;
    this.slot = new Semaphore(Math.max(1, o.concurrency ?? 1));
  }

  /** opencode+skills review. Never throws, never affects merge. */
  async runOpencodeReview(pr: PR, comments?: any[], o: { force?: boolean } = {}): Promise<ReviewOutcome> {
    const { gh, log } = this.o;
    if (isDependencyBot(pr.user?.login)) return "skipped";
    if (!this.active && !this.brokenByFailures) return "unreviewed";
    let existing: any[];
    try { existing = comments ?? (await gh.getIssueComments(pr.base.repo.full_name, pr.number)); } catch { return "unreviewed"; }
    // The verdict is pinned to the head SHA: a new push has no review yet and is reviewed again.
    // `/review` from the owner forces a fresh verdict even when one exists for this SHA.
    const known = o.force ? "missing" : await approvalFor(gh, pr, existing, this.o.reviewers ?? []);
    if (known !== "missing") {
      if (known === "approved") await reconcileLabels(gh, pr, await this.approvedLabels(pr), REVIEW_OWNED, LABEL_COLORS, log);
      return known === "approved" ? "approved" : "blocked";
    }
    if (this.brokenByFailures) return this.waive(pr, existing, "modelos indisponíveis nesta rodada");
    if (!(await this.acquireSlot(pr))) return "deferred";
    try {
      const raw = await (this.o.review ?? runReview)(gh, pr);
      if (!raw) return this.failed(pr, "no verdict", existing);
      const verdict = finalizeVerdict(raw, "error");
      this.failures = 0;
      const fp = await this.pinnedFingerprint(pr);
      const comment = buildReviewComment(verdict, pr.head?.sha || "", fp);
      if (flags.reviewDryRun()) { log(`[DRY-RUN] opencode review for PR #${pr.number}:\n${comment}`); return "unreviewed"; }
      if (comment) {
        await gh.commentOnPr(pr, comment);
        if (Array.isArray(existing) && !existing.some((c) => c?.body === comment)) existing.push({ user: { login: this.o.reviewers?.[0] ?? "juninmd-bot[bot]" }, body: comment, created_at: new Date().toISOString() });
      }
      await this.postInline(pr, verdict);
      if (this.o.telegram) await notifyReview(this.o.telegram, pr, verdict, isApproved(verdict) ? null : this.o.buttons?.(pr) ?? null);
      const gateOn = this.gateOn(pr);
      const desired = isApproved(verdict) ? await this.approvedLabels(pr) : desiredReviewLabels(false, gateOn && blocks(verdict, flags.gateMinSeverity()), { approved: LABEL_APPROVED, changes: LABEL_CHANGES, critical: LABEL_CRITICAL });
      await reconcileLabels(gh, pr, desired, REVIEW_OWNED, LABEL_COLORS, log);
      await applyGate(pr, gh, verdict, gateOn, log, flags.gateMinSeverity());
      log(`Reviewed PR #${pr.number}: ${verdict.verdict} (${verdictLabel(verdict)})${blocks(verdict, flags.gateMinSeverity()) ? " · gate crítico" : ""}`);
      return isApproved(verdict) ? "approved" : "blocked";
    } catch (e) {
      if (e instanceof ReviewInfraError) { log(`review of PR #${pr.number} deferred (infra): ${e.message}`, "ERROR"); return "deferred"; }
      return this.failed(pr, String(e), existing);
    }
    finally { this.slot.release(); }
  }
  /** Labels of an approved PR; a gate draft that could not be undone keeps LABEL_CRITICAL, so the next run tries again. */
  private async approvedLabels(pr: PR): Promise<string[]> {
    const gateDraft = pr.draft && this.gateOn(pr) && hasLabel(pr, LABEL_CRITICAL);
    return gateDraft && !(await leaveDraft(pr, this.o.gh, this.o.log)) ? [LABEL_APPROVED, LABEL_CRITICAL] : [LABEL_APPROVED];
  }
  /** Fingerprint of the reviewed head only: if the PR moved during the review (before or after reading the files), none. */
  private async pinnedFingerprint(pr: PR): Promise<string> {
    const head = async () => { try { return (await this.o.gh.getPull(pr.base.repo.full_name, pr.number)).head?.sha; } catch { return null; } };
    const fp = await prFingerprint(this.o.gh, pr);
    return fp && (await head()) === pr.head?.sha ? fp : "";
  }
  private failed(pr: PR, why: string, existing: any[]): Promise<ReviewOutcome> {
    const off = ++this.failures >= MAX_FAILURES;
    if (off) { this.active = false; this.brokenByFailures = true; }
    this.o.log(`opencode review unavailable for PR #${pr.number} (${why}); ${off ? `disabled for this run after ${this.failures} failures` : waiverEnabled() ? "waiver tiers apply" : "retried next run"}`, "WARNING");
    return this.waive(pr, existing, why);
  }
  /** Review impossible: pending notice first, waiver only after the outage persisted, on a small diff, under the run cap. */
  private async waive(pr: PR, existing: any[], why: string): Promise<ReviewOutcome> {
    if (!waiverEnabled()) return "unreviewed";
    const sha = pr.head?.sha ?? "";
    let list = existing;
    try { if (!list.length) list = await this.o.gh.getIssueComments(pr.base.repo.full_name, pr.number); }
    catch (e) { this.o.log(`Could not read comments for waiver on PR #${pr.number}: ${e}`, "WARNING"); return "unreviewed"; }
    const step = decideWaiver(pr, list, this.waived, Date.now(), this.o.reviewers ?? []);
    if (step === "too_large" || step === "cap") { this.o.log(`review waiver refused for PR #${pr.number} (${step})`, "WARNING"); return "unreviewed"; }
    if (step === "wait") return "deferred";
    if (flags.reviewDryRun()) { this.o.log(`[DRY-RUN] review ${step} for PR #${pr.number}: ${why}`); return step === "waive" ? "waived" : "deferred"; }
    try {
      if (step === "pending") { if (pendingSince(list, sha, this.o.reviewers ?? []) === null) await this.o.gh.commentOnPr(pr, pendingComment(sha, why)); return "deferred"; }
      if (!hasWaiver(list, sha, this.o.reviewers ?? [])) { await this.o.gh.commentOnPr(pr, waiverComment(sha, why)); this.waived++; }
    } catch (e) { this.o.log(`Could not post review-waiver notice on PR #${pr.number}: ${e}`, "WARNING"); return "unreviewed"; }
    return "waived";
  }
  private async postInline(pr: PR, verdict: ReviewVerdict) {
    if (!flags.enabled("REVIEW_INLINE_ENABLED", true)) return;
    try {
      const serious = verdict.findings.filter((f) => ["warn", "warning", "error"].includes(f.severity || ""));
      if (!serious.length) return;
      const { visible, source } = await prLines(this.o.gh, pr);
      const comments = inlineComments(serious, visible, source);
      if (comments.length) await this.o.gh.createReview(pr, { body: "", event: "COMMENT", comments, commit_id: pr.head.sha });
    } catch (e) { this.o.log(`Inline review comments skipped for PR #${pr.number}: ${e}`, "WARNING"); }
  }
  /** Take the single opencode slot if this run's review budget still allows it. */
  async acquireSlot(pr: PR): Promise<boolean> {
    const { log, waitSeconds, budget } = this.o;
    if (!(await this.slot.acquire(waitSeconds * 1000))) { log(`review slot busy after ${waitSeconds}s; skipping PR #${pr.number} (retried next run)`, "WARNING"); return false; }
    if (this.started >= budget) { this.slot.release(); log(`review budget ${budget}/run reached; skipping PR #${pr.number}`, "WARNING"); return false; }
    this.started++;
    return true;
  }
  gateOn(pr: PR): boolean { return gateEnabled() && allowsWrite(this.o.forRepository(pr.base.repo.full_name)); }
  async applyLabel(pr: PR, label: string): Promise<void> {
    await reconcileLabels(this.o.gh, pr, [label], REVIEW_OWNED, LABEL_COLORS, this.o.log);
  }
}
