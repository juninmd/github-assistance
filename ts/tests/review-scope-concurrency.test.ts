import { expect, test } from "bun:test";
import * as ws from "../src/agents/pr_assistant/review-workspace.ts";

test("concurrent reviews keep independent deadlines and traces", async () => {
  process.env.OPENCODE_REVIEW_DEADLINE = "100";
  const a = ws.withReviewScope(async () => { await Bun.sleep(20); return ws.deadlineLeftSec(); });
  process.env.OPENCODE_REVIEW_DEADLINE = "1000";
  const b = ws.withReviewScope(async () => { await Bun.sleep(5); return ws.deadlineLeftSec(); });
  const [la, lb] = await Promise.all([a, b]);
  expect(la).toBeLessThanOrEqual(100);
  expect(lb).toBeGreaterThan(900);
  expect(ws.deadlineLeftSec()).toBe(Infinity);
  expect(ws.lastTrace()).toBeNull();
  delete process.env.OPENCODE_REVIEW_DEADLINE;
});
