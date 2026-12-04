import { expect, test } from "bun:test";
import { join } from "node:path";
import { explainPr } from "../src/insight/explain.ts";
import { tmp, testSettings } from "./helpers.ts";

// parseInt("12abc") and parseInt("1.5") yield a number, so a malformed ref used to query the wrong PR.
test("explain: rejects PR numbers with trailing garbage instead of truncating them", async () => {
  const dir = tmp();
  const s = await testSettings({ WEBHOOK_DATABASE_PATH: join(dir, "w.db"), AUTONOMY_POLICY_PATH: "/nonexistent.json" });
  for (const bad of ["o/r#12abc", "o/r#1.5", "o/r#-3", "o/r#1#2"]) {
    const calls: any[] = [];
    const gh: any = { getPull: async (...args: any[]) => { calls.push(args); throw new Error("should not be called"); } };
    const r = await explainPr(s, bad, gh);
    expect(r.reasons).toEqual(["invalid_pr_ref"]);
    expect(calls).toEqual([]);
  }
});
