import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { MergeDecisions } from "../src/insight/decisions.ts";
import { buildReport, markSent, recentlySent } from "../src/insight/weekly-report.ts";
import { openSideDb } from "../src/utils/side-db.ts";
import { newStore, tmp } from "./helpers.ts";

const SCHEMA = "CREATE TABLE IF NOT EXISTS report_sent (kind TEXT PRIMARY KEY, ts REAL NOT NULL)";

test("report sums merges, jobs and AI tokens from the existing sources", () => {
  const dir = tmp(), store = newStore(dir);
  const now = Math.round(Date.now() / 1000);
  const [id] = store.enqueue("pr", "a/b#1", {}, { now });
  store.claim(now, 1, 60);
  store.complete(id, "succeeded", { now, backoff_seconds: 1 } as any);
  const d = new MergeDecisions(":memory:");
  d.record("merged"); d.record("merged"); d.record("waived");
  const log = join(dir, "usage.jsonl");
  writeFileSync(log, JSON.stringify({ ts: now, agent: "pr-assistant", calls: 1, tokens_in: 1500, tokens_out: 500, tokens_saved: 200 }));
  const text = buildReport({ hours: 168, queuePath: store.path, usageLog: log, now }, d);
  expect(text).toContain("7 DIAS");
  expect(text).toContain("<b>2</b> PRs mergeados");
  expect(text).toContain("1 merges com revisão dispensada");
  expect(text).toContain("1 jobs concluídos, 0 bloqueados");
  expect(text).toContain("~2.0 mil tokens");
});

test("report omits optional lines when there is nothing to say", () => {
  const store = newStore();
  const text = buildReport({ hours: 24, queuePath: store.path }, new MergeDecisions(":memory:"));
  expect(text).toContain("1 DIA");
  expect(text).not.toContain("IA:");
  expect(text).not.toContain("dispensada");
  expect(text).toContain("sem jobs concluídos");
});

test("a second trigger inside the window is skipped, and only after a successful send", () => {
  const db = openSideDb(":memory:", SCHEMA);
  expect(recentlySent("weekly", 168, 1_000, db)).toBe(false);
  markSent("weekly", 1_000, db);
  expect(recentlySent("weekly", 168, 2_000, db)).toBe(true);
  expect(recentlySent("weekly", 168, 1_000 + 168 * 3_600_000, db)).toBe(false);
});
