import { expect, test } from "bun:test";
import { loadTaskInstructions } from "../src/agents/core/utils.ts";

// A substituted value must stay literal: a repo description containing a placeholder
// was re-expanded by a later key, so the rendered prompt showed "Go" instead of the text.
test("template substitution does not re-expand placeholders inside substituted values", () => {
  const out = loadTaskInstructions("product_manager", "task-instructions.md", {
    repository: "o/r",
    repository_description: "{{primary_language}}",
    primary_language: "Go",
    total_issues: 0,
    priorities: "none",
  });
  const line = out.split("\n").find((l) => l.startsWith("- Description:"));
  expect(line).toBe("- Description: {{primary_language}}");
});
