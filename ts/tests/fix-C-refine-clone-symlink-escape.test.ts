import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cloneReader } from "../src/agents/pr_assistant/review-refine.ts";

// A PR-committed symlink must not let the reviewer read files outside the clone (the content can reach the posted comment).
test("cloneReader refuses a symlink that resolves outside the clone", () => {
  const base = mkdtempSync(join(tmpdir(), "fix-symlink-"));
  const clone = join(base, "clone");
  mkdirSync(clone);
  const outside = join(base, "secret.txt");
  writeFileSync(outside, "TOP SECRET LINE");
  symlinkSync(outside, join(clone, "link.txt"));
  writeFileSync(join(clone, "ok.txt"), "inside");
  const read = cloneReader(clone);
  expect(read("link.txt")).toBeNull();
  expect(read("ok.txt")).toBe("inside");
});
