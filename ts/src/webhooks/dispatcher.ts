/** Route GitHub webhook events to durable PR automation jobs. */
import { Priorities } from "../config/priorities.ts";
import type { Settings } from "../config/settings.ts";
import { JobStore, type Wake } from "../queue/store.ts";
import type { Job } from "../queue/schema.ts";
import type { Handler } from "../queue/worker.ts";
import { AUTOMATION_MODES } from "../config/settings.ts";
import { getLogger } from "../utils/logger.ts";
import { GitHubAppAuth } from "./auth.ts";

const TRANSIENT = [
  "mergeable_state_unknown", "refresh_failed", "mergeable_unknown", "checks_pending", "checks_unknown",
  "pipeline_pending", "no_evidence", "review_pending", "review_unavailable", "pr_busy",
];
const log = getLogger("webhook-dispatcher");
const pullNumbers = (xs: any[] = []) => xs.map((x) => x?.number).filter((n) => Number.isInteger(n)) as number[];
/** PR events that change content or lifecycle. Metadata events (labeled/unlabeled/assigned/...) are emitted by our own label writes and must not re-enqueue work. */
const PR_ACTIONS = new Set(["opened", "reopened", "synchronize", "ready_for_review"]);
export const GATE_CONTEXT = "github-assistance/review";

/** Any bot account (App `[bot]`, GitHub Actions, or a PAT running the bot with bot-generated body markers). */
export function isBotActor(payload: Record<string, any>): boolean {
  const sender = payload.sender;
  if (!sender) return false;
  if (sender.type === "Bot") return true;
  const login = String(sender.login ?? "");
  if (/\[bot\]$/i.test(login)) return true;
  const body = String(payload.comment?.body ?? payload.review?.body ?? "");
  return isBotBody(body);
}
/** Bot-authored comments always carry a marker/origin footer; ignoring them stops PAT-attributed self-trigger loops. */
export function isBotBody(body: string): boolean {
  return body.includes("<!--") || body.includes("Origem Automatizada") || body.includes("**Tentativa ");
}

/** A single finished job (`check_run`) or commit status does not mean CI is done, so those keep the scheduled re-check. */
const WAKE: Record<string, Wake> = {
  pull_request: "restart", pull_request_review: "restart", issue_comment: "restart", check_suite: "recheck", workflow_run: "recheck",
};
export const wakeOf = (event: string): Wake | undefined => WAKE[event];

export function extractPrRefs(event: string, payload: Record<string, any>): string[] {
  const repo = payload.repository?.full_name;
  if (!repo) return [];
  const nums = new Set<number>();
  if (event === "pull_request") {
    const action = payload.action ? String(payload.action).toLowerCase() : "";
    if (action && !PR_ACTIONS.has(action)) return [];
    // The review gate marks PRs ready through the App API; that ready_for_review event must not re-run the job that just finished.
    if (action === "ready_for_review" && isBotActor(payload)) return [];
    const n = payload.pull_request?.number || payload.number;
    if (Number.isInteger(n)) nums.add(n);
  } else if (event === "pull_request_review") {
    if (isBotActor(payload)) return [];
    const body = String(payload.review?.body ?? "");
    if (payload.action && String(payload.action).toLowerCase() !== "submitted") return [];
    if (!body.trim() && String(payload.review?.state ?? "").toLowerCase() === "commented") return [];
    const n = payload.pull_request?.number || payload.number;
    if (Number.isInteger(n)) nums.add(n);
  } else if (event === "issue_comment" && payload.issue?.pull_request) {
    if (isBotActor(payload) || isBotBody(String(payload.comment?.body ?? ""))) return [];
    if (Number.isInteger(payload.issue.number)) nums.add(payload.issue.number);
  } else if (event === "check_suite") {
    if (payload.action && String(payload.action).toLowerCase() !== "completed") return [];
    pullNumbers(payload.check_suite?.pull_requests).forEach((n) => nums.add(n));
  } else if (event === "check_run") {
    if (payload.action && String(payload.action).toLowerCase() !== "completed") return [];
    pullNumbers(payload.check_run?.pull_requests).forEach((n) => nums.add(n));
  } else if (event === "workflow_run") {
    if (payload.action && String(payload.action).toLowerCase() !== "completed") return [];
    pullNumbers(payload.workflow_run?.pull_requests).forEach((n) => nums.add(n));
  } else if (event === "status") {
    if (String(payload.context ?? "") === GATE_CONTEXT) return []; // our own review-gate write
    if (payload.state && !["success", "failure", "error"].includes(String(payload.state).toLowerCase())) return [];
    for (const xs of [payload.pull_requests, payload.commit?.pull_requests]) pullNumbers(xs).forEach((n) => nums.add(n));
    const n = payload.pull_request?.number || payload.number;
    if (Number.isInteger(n)) nums.add(n);
  }
  return [...nums].sort((a, b) => a - b).map((n) => `${repo}#${n}`);
}

export function enqueuePr(s: Settings, prRef: string): boolean {
  const store = new JobStore(s.webhookDatabasePath);
  store.initialize();
  const prio = new Priorities(s.prioritiesPath).priorityFor(prRef);
  const [, created] = store.enqueue("pr", prRef, { mode: s.automationMode, source: "manual" }, { priority: prio, max_attempts: s.queueMaxAttempts, repo: prRef.split("#", 1)[0] });
  log.info("PR job enqueued", { pr_ref: prRef, created });
  return true;
}

export type RunAgentFn = (agent: string, settings: Settings, o: { prRef?: string }) => Promise<Record<string, any>>;

export function makePrHandler(s: Settings, runAgent: RunAgentFn, tokenFn?: () => Promise<string>): Handler {
  return async (job: Job) => {
    const rawMode = typeof job.payload?.mode === "string" ? job.payload.mode.trim().toLowerCase() : job.payload?.mode;
    const mode = rawMode || s.automationMode;
    if (rawMode && !(AUTOMATION_MODES as readonly string[]).includes(rawMode)) {
      // Legacy/manual jobs may carry an unknown mode: stay fail-safe (observe) but make it visible.
      log.warning("Unknown automation mode in job payload; treating as observe", { job_id: job.id, pr_ref: job.key, mode: String(rawMode) });
    }
    if (mode !== "autonomous") return { status: "succeeded", decision: "observed", next_action: "observe" };
    const token = await (tokenFn ?? (() => installationToken(s)))();
    const result = await runAgent("pr-assistant", { ...s, githubToken: token }, { prRef: job.key });
    if (result.status === "rate_limited") return { status: "waiting", retry_after_seconds: Number(result.retry_after_seconds) || 60, decision: "rate_limited", next_action: "wait" };
    if (result.error) return { status: "failed", error: String(result.error), decision: "failed", next_action: "retry" };
    // Only waiting (minimum age, checks running): come back at that time without spending the retry budget.
    const wait = (result.skipped ?? []).find((x: any) => Number(x.retry_after) > 0);
    if (wait) return { status: "waiting", retry_after_seconds: Number(wait.retry_after), decision: String(wait.reason), next_action: "wait" };
    const reasons = [...(result.blocked ?? []), ...(result.skipped ?? [])].map((b: any) => String(b.reason ?? ""));
    const transient = reasons.filter((r: string) => r.split("|").some((part) => TRANSIENT.some((t) => part === t || part.startsWith(`${t}:`))));
    if (transient.length) return { status: "failed", error: `transient block: ${transient.join(", ")}`, decision: "blocked", next_action: "retry" };
    return {
      status: "succeeded", decision: result._run_result?.status || result.status || "succeeded",
      next_action: "done", sha: result.sha, task_id: result.task_id,
    };
  };
}

async function installationToken(s: Settings): Promise<string> {
  if (!(s.githubAppId && s.githubInstallationId && s.githubAppPrivateKeyPath)) throw new Error("GitHub App authentication is incomplete");
  return new GitHubAppAuth(s.githubAppId, s.githubInstallationId, s.githubAppPrivateKeyPath).installationToken();
}
