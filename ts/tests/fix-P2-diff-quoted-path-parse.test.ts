import { expect, test } from "bun:test";
import { parseDiff } from "../src/agents/pr_assistant/review-lines.ts";
import { addedText } from "../src/agents/pr_assistant/review-sast.ts";

// git C-quotes non-ASCII paths by default; the file must still be keyed by its real name.
const diff = [
  "diff --git a/café.ts b/café.ts",
  "--- a/café.ts",
  '+++ "b/caf\\303\\251.ts"',
  "@@ -0,0 +1,2 @@",
  "+const a = 1;",
  "+const b = 2;",
].join("\n");

test("parseDiff keys git-quoted non-ASCII paths by their decoded name", () => {
  const map = parseDiff(diff);
  expect([...map.keys()]).toEqual(["café.ts"]);
  expect([...map.get("café.ts")!]).toEqual([1, 2]);
});

test("addedText keys git-quoted non-ASCII paths by their decoded name", () => {
  const text = addedText(diff);
  expect([...text.keys()]).toEqual(["café.ts"]);
  expect(text.get("café.ts")!.get(1)).toBe("const a = 1;");
});
