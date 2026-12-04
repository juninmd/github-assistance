import { expect, test } from "bun:test";
import { QueueWorker } from "../src/queue/worker.ts";
import { getJob, newStore } from "./helpers.ts";

test("retry backoff starts when the failed run completes, not when the job was claimed", async () => {
  const s = newStore();
  const [id] = s.enqueue("pr", "juninmd/repo#9", {}, { now: 1000 });
  let clock = 1000;
  // a long agent run: 120s pass between claim (t=1000) and failure (t=1120)
  const w = new QueueWorker(s, () => { clock += 120; return { status: "failed", error: "boom" }; },
    { backoffSeconds: 60, clock: () => clock });
  await w.runOnce();
  const job = getJob(s, id);
  expect(job.status).toBe("pending");
  // expected: failure at 1120 + 60s backoff = 1180; the claim-time bug gave 1060 (already due)
  expect(job.next_run_at).toBeGreaterThanOrEqual(1180);
});
