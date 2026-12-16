import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { join } from "node:path";
import { MergeDecisions, WAIVED_ALERT_THRESHOLD } from "../src/insight/decisions.ts";
import { recordMergeDecisions } from "../src/agents/pr_assistant/merge-decisions.ts";
import { tmp } from "./helpers.ts";

const pr: any = { number: 7, base: { repo: { full_name: "juninmd/x" } } };
const agent = () => { const sent: string[] = []; return { sent, a: { telegram: { sendMessage: async (t: string) => { sent.push(t); return true; } }, log: () => {} } as any }; };

test("counts are windowed so an old burst does not keep the alert state", () => {
  const s = new MergeDecisions(join(tmp(), "d.db"));
  s.record("waived", {}, 1_000);
  expect(s.record("waived", {}, 1_000 + 3_700_000)).toBe(1);
  expect(s.counts(24, 1_000 + 3_700_000).waived).toBe(2);
  s.close();
});

test("the merge that reaches the threshold alerts once; unreviewed merges below it stay quiet", async () => {
  const path = join(tmp(), "d.db");
  const { a, sent } = agent();
  for (let i = 0; i < WAIVED_ALERT_THRESHOLD + 2; i++) await recordMergeDecisions(a, pr, { waived: true, billingBlocked: false }, new MergeDecisions(path));
  expect(sent.length).toBe(1);
  expect(sent[0]).toContain("sem revisão");
});

test("a normal merge is counted but never alerts; billing-blocked is counted separately", async () => {
  const path = join(tmp(), "d.db");
  const { a, sent } = agent();
  await recordMergeDecisions(a, pr, { waived: false, billingBlocked: true }, new MergeDecisions(path));
  const s = new MergeDecisions(path);
  expect(s.counts(1)).toEqual({ merged: 1, waived: 0, billing_blocked: 1 });
  expect(sent).toEqual([]);
  s.close();
});

test("the alert names the PRs that were merged without review, not only the count", async () => {
  const path = join(tmp(), "d.db");
  const { a, sent } = agent();
  for (let n = 1; n <= WAIVED_ALERT_THRESHOLD; n++) await recordMergeDecisions(a, { ...pr, number: n }, { waived: true, billingBlocked: false, sha: "abc" }, new MergeDecisions(path));
  for (let n = 1; n <= WAIVED_ALERT_THRESHOLD; n++) expect(sent[0]).toContain(`juninmd/x#${n}`);
});

test("decisions keep PR, SHA and reason; filter by kind; rows from before the migration survive", () => {
  const path = join(tmp(), "d.db");
  const old = new Database(path, { create: true });
  old.exec("CREATE TABLE merge_decisions (ts REAL NOT NULL, kind TEXT NOT NULL); INSERT INTO merge_decisions VALUES (1000, 'merged')");
  old.close();
  const s = new MergeDecisions(path);
  s.record("waived", { prRef: "a/b#2", sha: "s2", reason: "x".repeat(500) }, 2_000);
  s.record("merged", { prRef: "a/b#3" }, 3_000);
  expect(s.recent(10, "waived")).toEqual([{ ts: 2_000, kind: "waived", pr_ref: "a/b#2", sha: "s2", reason: "x".repeat(300) }]);
  expect(s.recent(10).map((r) => r.pr_ref)).toEqual(["a/b#3", "a/b#2", null]);
  expect(s.recent(10, undefined, 2_500).length).toBe(1);
  expect(s.recent(0).length).toBe(3);
  s.close();
});
