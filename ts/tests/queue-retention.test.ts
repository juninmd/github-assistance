import { expect, test } from "bun:test";
import { join } from "node:path";
import { purgeJobs, startQueueRetention, TERMINAL_STATUSES } from "../src/queue/retention.ts";
import { testSettings, getJob, newStore, tmp } from "./helpers.ts";

const DAY = 86400;

function seedTerminal(s: ReturnType<typeof newStore>, key: string, status: string, at: number, maxAttempts = 1): string {
  const [id] = s.enqueue("pr", key, {}, { now: at, max_attempts: maxAttempts });
  s.claim(at, 1);
  s.complete(id, status, { now: at, lease_token: s.get(id)?.lease_token });
  return id;
}

test("prune removes only old terminal jobs and keeps pending, running and recent ones", () => {
  const s = newStore();
  const base = 1_000_000;
  const oldSucceeded = seedTerminal(s, "a/x#1", "succeeded", base);
  const oldBlocked = seedTerminal(s, "a/x#2", "blocked", base);
  const recentSucceeded = seedTerminal(s, "a/x#3", "succeeded", base + 31 * DAY - DAY);
  const [oldPending] = s.enqueue("pr", "a/x#4", {}, { now: base });
  s.enqueue("pr", "a/x#5", {}, { now: base });
  const running = s.claim(base, 1)[0]!.id;
  const now = base + 31 * DAY;

  const dry = purgeJobs(s.path, 30, { now, dryRun: true });
  expect(dry).toMatchObject({ retention_days: 30, dry_run: true, candidates: 2, deleted: 0, by_status: { succeeded: 1, blocked: 1 } });
  expect(getJob(s, oldSucceeded)?.id).toBe(oldSucceeded);

  const res = purgeJobs(s.path, 30, { now, batch: 1 });
  expect(res).toMatchObject({ candidates: 2, deleted: 2, dry_run: false });
  expect(TERMINAL_STATUSES).toContain("succeeded");
  expect(s.get(oldSucceeded)).toBeNull();
  expect(s.get(oldBlocked)).toBeNull();
  expect(getJob(s, recentSucceeded)?.id).toBe(recentSucceeded);
  expect(getJob(s, oldPending)?.id).toBe(oldPending);
  expect(getJob(s, running)?.status).toBe("running");
});

test("prune rejects invalid retention and leaves everything when nothing is old", () => {
  const s = newStore();
  seedTerminal(s, "a/x#1", "succeeded", 1000);
  expect(() => purgeJobs(s.path, 0)).toThrow("positive integer");
  const res = purgeJobs(s.path, 30, { now: 1000 + DAY });
  expect(res).toMatchObject({ candidates: 0, deleted: 0, by_status: {} });
});

test("retention scheduler purges terminal jobs and stops cleanly", async () => {
  const dir = tmp();
  const db = join(dir, "queue.db");
  const [old] = (() => { const s = newStore(dir); const id = seedTerminal(s, "a/x#1", "succeeded", 1000); return [id]; })();
  const stop = startQueueRetention(db, 30, 3600, 0);
  try {
    const deadline = Date.now() + 2000;
    let removed = false;
    while (Date.now() < deadline) {
      if (newStore(dir).get(old) === null) { removed = true; break; }
      await Bun.sleep(10);
    }
    expect(removed).toBe(true);
  } finally { stop(); }
});

test("settings wire queue retention env with sane defaults", async () => {
  const defaults = await testSettings();
  expect([defaults.queuePurgeEnabled, defaults.queueRetentionDays]).toEqual([true, 30]);
  const custom = await testSettings({ QUEUE_PURGE_ENABLED: "false", QUEUE_RETENTION_DAYS: "7" });
  expect([custom.queuePurgeEnabled, custom.queueRetentionDays]).toEqual([false, 7]);
});

test("queue prune CLI supports dry-run, real deletion and flag validation", () => {
  const dir = tmp();
  const db = join(dir, "queue.db");
  const s = newStore(dir);
  const old = seedTerminal(s, "a/x#1", "succeeded", 1000);
  const recent = seedTerminal(s, "a/x#2", "blocked", Math.floor(Date.now() / 1000) - DAY);
  const env = { ...process.env, GITHUB_TOKEN: "t", FEATURES_FILE: "/nonexistent.toml", WEBHOOK_DATABASE_PATH: db, QUEUE_RETENTION_DAYS: "30", QUEUE_PURGE_ENABLED: "false" };
  const run = (...args: string[]) => Bun.spawnSync([process.execPath, "run", "src/cli/queue.ts", "prune", ...args], { cwd: join(import.meta.dir, ".."), env });

  const dry = run("--json", "--dry-run");
  expect(dry.exitCode).toBe(0);
  const dryOut = JSON.parse(dry.stdout.toString());
  expect(dryOut).toMatchObject({ dry_run: true, candidates: 1, deleted: 0, by_status: { succeeded: 1 } });
  expect(newStore(dir).get(old)).not.toBeNull();

  const actual = run("--days", "30");
  expect(actual.exitCode).toBe(0);
  expect(actual.stdout.toString()).toContain("pruned 1 of 1 terminal jobs older than 30d (succeeded=1)");
  expect(newStore(dir).get(old)).toBeNull();
  expect(newStore(dir).get(recent)).not.toBeNull();

  const bad = run("--days", "0");
  expect(bad.exitCode).toBe(2);
  expect(bad.stderr.toString()).toContain("Invalid --days");
});
