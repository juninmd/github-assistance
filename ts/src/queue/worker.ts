/** Queue worker: claims durable jobs, runs a handler, records outcomes. */
import { getLogger } from "../utils/logger.ts";
import type { Job } from "./schema.ts";
import type { JobStore } from "./store.ts";

const log = getLogger("queue-worker");
export type Outcome = { status?: string; error?: string | null; decision?: string; next_action?: string; sha?: string | null; task_id?: string | null; retry_after_seconds?: number; [k: string]: any };
export type Handler = (job: Job) => Promise<Outcome | void> | Outcome | void;

export class QueueWorker {
  private stopped = false;
  private active = new Set<Promise<unknown>>();
  constructor(
    private store: JobStore,
    private handle: Handler,
    private o: { leaseSeconds?: number; backoffSeconds?: number; limit?: number; clock?: () => number; paused?: () => boolean } = {},
  ) {}

  stop() { this.stopped = true; }
  private clock() { return (this.o.clock ?? (() => Date.now() / 1000))(); }

  async runOnce(now?: number): Promise<any[]> {
    // Paused: jobs stay pending (their next_run_at is unchanged) and run as soon as the pause ends.
    if (this.o.paused?.()) return [];
    const running: Promise<any>[] = [];
    for (let free = (this.o.limit ?? 1) - this.active.size; free > 0; free--) {
      if (this.stopped) break;
      const at = now ?? this.clock();
      this.store.recoverStale(at);
      const jobs = this.store.claim(at, 1, this.o.leaseSeconds ?? 300);
      if (!jobs.length) break;
      // Start the job before claiming the next one so long opencode runs overlap.
      const job = this.process(jobs[0]);
      running.push(job);
      this.active.add(job);
      const done = () => { this.active.delete(job); };
      job.then(done, done);
    }
    return Promise.all(running);
  }

  private async process(job: Job) {
    let outcome: Outcome;
    const lease = this.o.leaseSeconds ?? 300;
    // Heartbeat: long agent runs must not lose the lease and get executed twice by another worker.
    const beat = setInterval(() => {
      try { this.store.renew(job.id, job.lease_token as string, this.clock(), lease); } catch { /* retried next beat */ }
    }, Math.max(1, Math.floor(lease / 3)) * 1000);
    try {
      outcome = (await this.handle(job)) ?? {};
    } catch (e: any) {
      log.error("job handler failed", { job: job.id, error: String(e?.message ?? e) });
      outcome = { status: "failed", error: String(e?.message ?? e) };
    } finally { clearInterval(beat); }
    let status = outcome.status ?? "failed";
    if (!["succeeded", "failed", "blocked", "waiting"].includes(status)) {
      log.warning("handler returned unknown status; treating as failed", { job: job.id, status });
      outcome.error = outcome.error || `unknown status: ${status}`;
      status = "failed";
    }
    return this.store.complete(job.id, status, {
      error: outcome.error, decision: outcome.decision, next_action: outcome.next_action,
      sha: outcome.sha, task_id: outcome.task_id, retry_after_seconds: outcome.retry_after_seconds,
      // backoff counts from completion; the claim-time `now` would make a long run's retry already due
      now: this.clock(),
      backoff_seconds: this.o.backoffSeconds ?? 60, lease_token: job.lease_token,
    });
  }

  async runUntilEmpty(now?: number): Promise<number> {
    let n = 0;
    for (;;) {
      const o = await this.runOnce(now);
      if (!o.length) return n;
      n += o.length;
      now = undefined;
      if (this.stopped) return n;
    }
  }

  async run(pollSeconds = 15): Promise<void> {
    while (!this.stopped) {
      await new Promise((r) => setTimeout(r, pollSeconds * 1000));
      if (this.stopped) break;
      // Not awaited: one long review must not keep the other slots idle until it ends (runOnce only fills free slots).
      void this.runOnce().catch((e: any) => log.error("worker cycle failed", { error: String(e?.message ?? e) }));
    }
    await Promise.allSettled([...this.active]);
  }
}

export const makeObserverHandler = (): Handler => () => ({
  status: "succeeded", decision: "observed", next_action: "observe",
});
