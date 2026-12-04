import { expect, test } from "bun:test";
import { acquirePrLock } from "../src/agents/pr_assistant/pr-lock.ts";

// The lease label is best-effort: a refused label write (e.g. a token without label permission) must not block the work.
const pr: any = { number: 11, updated_at: new Date().toISOString(), labels: [], base: { ref: "main", repo: { full_name: "o/r" } }, head: { sha: "a".repeat(40), ref: "h", repo: { full_name: "o/r" } } };
const gh = (addLabel: () => Promise<any>): any => ({
  getPull: async () => pr,
  addLabelToPr: addLabel,
});

test("pr lease: a refused bot/busy label write does not block the work", async () => {
  expect(await acquirePrLock(gh(async () => [false, "403 Resource not accessible"]), pr)).toBe(true);
});

test("pr lease: a thrown label write does not block the work", async () => {
  expect(await acquirePrLock(gh(async () => { throw new Error("network"); }), pr)).toBe(true);
});
