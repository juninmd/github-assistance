import { expect, test } from "bun:test";
import { parseDiff } from "../src/agents/pr_assistant/review-lines.ts";
import { addedText, toFindings } from "../src/agents/pr_assistant/review-sast.ts";

// An added line whose content starts with "++" (e.g. "+++i;") must not be skipped as a diff header, or the secret below is judged against the wrong line.
test("a real secret after an added line starting with '++' is still reported", () => {
  const diff = "diff --git a/a.c b/a.c\n--- a/a.c\n+++ b/a.c\n@@ -0,0 +5,3 @@\n+++i;\n+API=\"ghp_realsecret\"\n+X=\"\"\n";
  const findings = toFindings([{ file: "a.c", line: 6, rule_id: "gitleaks:generic-api-key" }], parseDiff(diff), addedText(diff));
  expect(findings.map((f) => f.severity)).toEqual(["error"]);
});
test("a deleted file header (+++ /dev/null) does not add phantom added lines", () => {
  const diff = "diff --git a/a.c b/a.c\n--- a/a.c\n+++ b/a.c\n@@ -1,1 +1,1 @@\n+X=1\ndiff --git a/gone.c b/gone.c\n--- a/gone.c\n+++ /dev/null\n@@ -1,2 +0,0 @@\n-A\n-B\n";
  expect(addedText(diff).get("a.c")?.get(1)).toBe("X=1");
  expect(addedText(diff).get("gone.c")?.size ?? 0).toBe(0);
});
