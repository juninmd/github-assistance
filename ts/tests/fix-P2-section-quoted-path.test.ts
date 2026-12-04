import { expect, test } from "bun:test";
import { splitByFile } from "../src/agents/pr_assistant/review-packages.ts";

test("splitByFile keys git-quoted paths by their decoded name", () => {
  const plain = 'diff --git "a/café.ts" "b/café.ts"\n--- "a/café.ts"\n+++ "b/café.ts"\n@@ -1 +1 @@\n-a\n+b\n';
  expect(Object.keys(splitByFile(plain))).toEqual(["café.ts"]);
  const octal = 'diff --git "a/caf\\303\\251.ts" "b/caf\\303\\251.ts"\n+++ "b/caf\\303\\251.ts"\n@@ -0,0 +1 @@\n+x\n';
  expect(Object.keys(splitByFile(octal))).toEqual(["café.ts"]);
});
test("splitByFile decodes astral characters and escaped quotes", () => {
  const d = 'diff --git "a/\\"x\\".ts" "b/\\"x\\".ts"\n+++ "b/\\"x\\".ts"\n+x\ndiff --git "a/😀.ts" "b/😀.ts"\n+++ b/y\n+y\n';
  expect(Object.keys(splitByFile(d))).toEqual(['"x".ts', "😀.ts"]);
});
