import { afterEach, expect, test } from "bun:test";
import { brief } from "../src/agents/pr_assistant/review-workspace.ts";

const saved = process.env.GITHUB_TOKEN;
afterEach(() => { if (saved === undefined) delete process.env.GITHUB_TOKEN; else process.env.GITHUB_TOKEN = saved; });

// The token straddles the 300-char tail window: truncating before scrubbing left "ECRETTOKEN" in the log line.
test("brief never leaks a token suffix when truncation cuts the token", () => {
  process.env.GITHUB_TOKEN = "SECRETTOKEN";
  const out = brief("A".repeat(10) + "SECRETTOKEN" + "B".repeat(290));
  expect(out).not.toContain("ECRETTOKEN");
  expect(out).not.toContain("SECRETTOKEN");
  expect(out.length).toBeLessThanOrEqual(300);
});
