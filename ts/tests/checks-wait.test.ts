import { expect, test } from "bun:test";
import { mustWaitForChecks, settleAfterPush } from "../src/agents/pr_assistant/checks-wait.ts";

const now = Date.parse("2026-01-01T12:00:00Z"), min = (n: number) => now - n * 60_000;
const pending = { state: "pending", pending_checks: ["lint", "e2e"] };

test("waits while any check is pending on a fresh head", () => expect(mustWaitForChecks(pending, min(5), now)).toBe(true));
test("stops waiting once stuck checks pass the timeout (billing/queue never finishing)", () => expect(mustWaitForChecks(pending, min(46), now)).toBe(false));
test("no checks at all never waits (no CI)", () => expect(mustWaitForChecks({ state: "success", pending_checks: [], no_ci: true }, min(1), now)).toBe(false));
test("finished checks do not wait", () => expect(mustWaitForChecks({ state: "success", pending_checks: [] }, min(1), now)).toBe(false));
test("unknown head time keeps waiting until next run", () => expect(mustWaitForChecks(pending, null, now)).toBe(true));
test("can be disabled", () => {
  process.env.CHECKS_WAIT_ENABLED = "false";
  try { expect(mustWaitForChecks(pending, min(1), now)).toBe(false); } finally { delete process.env.CHECKS_WAIT_ENABLED; }
});
test("green or absent checks are believed only 90 s after the PR last changed", () => {
  const ago = (s: number) => new Date(now - s * 1000).toISOString(), noCi = { state: "success", no_ci: true };
  expect([settleAfterPush(noCi, ago(5), now), settleAfterPush({ state: "success" }, ago(30), now)]).toEqual([85, 60]);
  expect([settleAfterPush(noCi, ago(90), now), settleAfterPush({ state: "failure" }, ago(5), now), settleAfterPush(noCi, undefined, now)]).toEqual([0, 0, 0]);
  expect(settleAfterPush(noCi, ago(-3600), now)).toBe(90); // clock skew never waits longer than the window
});
