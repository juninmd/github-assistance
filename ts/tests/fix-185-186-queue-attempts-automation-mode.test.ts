import { expect, test } from "bun:test";
import { join } from "node:path";
import { enqueuePr, makePrHandler } from "../src/webhooks/dispatcher.ts";
import { DeliveryStore } from "../src/webhooks/store.ts";
import { getJob, newStore, testSettings, tmp } from "./helpers.ts";

// #185: QUEUE_MAX_ATTEMPTS was parsed into Settings but never reached the jobs table.
test("queue: configured QUEUE_MAX_ATTEMPTS reaches webhook jobs and pending upserts", async () => {
  const s = await testSettings({ QUEUE_MAX_ATTEMPTS: "7", WEBHOOK_DATABASE_PATH: join(tmp(), "q.db") });
  enqueuePr(s, "acme/web#1");
  // enqueuePr used its own JobStore on s.webhookDatabasePath; read it back through a fresh store.
  const { JobStore } = await import("../src/queue/store.ts");
  const jobs = new JobStore(s.webhookDatabasePath);
  jobs.initialize();
  const created = jobs.list({ key: "acme/web#1" });
  expect(created).toHaveLength(1);
  expect(created[0]!.max_attempts).toBe(7);

  // Changing the ceiling updates a still-pending job (coalesced upsert), not only new inserts.
  const st = newStore();
  const [id] = st.enqueue("pr", "a/b#1", {}, { max_attempts: 7, now: 1 });
  st.enqueue("pr", "a/b#1", {}, { max_attempts: 2, now: 2 });
  expect(getJob(st, id).max_attempts).toBe(2);
  // Omitting max_attempts keeps the existing ceiling (back-compat for direct callers).
  st.enqueue("pr", "a/b#1", {}, { now: 3 });
  expect(getJob(st, id).max_attempts).toBe(2);
  expect(() => st.enqueue("pr", "a/b#2", {}, { max_attempts: 0 })).toThrow("positive integer");
});

test("queue: DeliveryStore.recordAndEnqueue propagates maxAttempts", async () => {
  const dir = tmp();
  const path = join(dir, "d.db");
  const deliveries = new DeliveryStore(path);
  deliveries.initialize();
  const [created, ids] = deliveries.recordAndEnqueue("d1", "pull_request", { repository: { full_name: "acme/web" } }, ["acme/web#9"], { mode: "observe", maxAttempts: 5 });
  expect(created).toBe(true);
  expect(getJob(deliveries.jobs, ids[0]!).max_attempts).toBe(5);
});

// #186: a typo in AUTOMATION_MODE used to silently become "observe".
test("config: AUTOMATION_MODE is validated and normalized", async () => {
  expect(testSettings({ AUTOMATION_MODE: "autonomus" })).rejects.toThrow("AUTOMATION_MODE must be one of: autonomous, observe");
  expect(testSettings({ AUTOMATION_MODE: "act" })).rejects.toThrow("AUTOMATION_MODE must be one of");
  expect((await testSettings({ AUTOMATION_MODE: " Autonomous " })).automationMode).toBe("autonomous");
  expect((await testSettings({ AUTOMATION_MODE: "" })).automationMode).toBe("observe");
  expect((await testSettings({})).automationMode).toBe("observe");
});

test("dispatcher: job payload with unknown mode is observed, never runs the agent", async () => {
  const s = await testSettings({ AUTOMATION_MODE: "autonomous" });
  let ran = false;
  const handler = makePrHandler(s, async () => { ran = true; return {}; }, async () => "tok");
  const out = await handler({ key: "a/b#1", payload: { mode: "foo" } } as any);
  expect(out).toMatchObject({ status: "succeeded", decision: "observed", next_action: "observe" });
  expect(ran).toBe(false);
});
