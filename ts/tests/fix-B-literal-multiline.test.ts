import { expect, test } from "bun:test";
import { brokenTemplates } from "../src/agents/pr_assistant/fix-literals.ts";

// A template literal spanning lines is flattened into a quoted string: the removed `${name}` lives on a line with no complete `...` pair.
test("brokenTemplates flags a multi-line template literal flattened into a quoted string", () => {
  const diff = "--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,2 +1,1 @@\n-const s = `hello\n-${name}`;\n+const s = \"${name}\";\n";
  expect(brokenTemplates(diff)).toEqual(["src/a.ts: \"${name}\""]);
});
