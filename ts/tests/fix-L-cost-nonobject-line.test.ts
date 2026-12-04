import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { summarizeSkills } from "../src/insight/cost.ts";

test("summarizeSkills skips usage lines that are not JSON objects instead of throwing", () => {
  const path = join(mkdtempSync(join(tmpdir(), "ga-")), "usage.jsonl");
  const good = JSON.stringify({ ts: 1, harness: "opencode", skills_used: ["lint"] });
  writeFileSync(path, ["5", "null", '"text"', good, ""].join("\n"));
  expect(summarizeSkills(path)).toEqual([{ harness: "opencode", skill: "lint", runs: 1 }]);
});
