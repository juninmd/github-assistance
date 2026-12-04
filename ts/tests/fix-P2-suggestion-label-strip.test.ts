import { expect, test } from "bun:test";
import { suggestionBlock } from "../src/agents/pr_assistant/review-suggestions.ts";
import { mkFinding } from "../src/agents/pr_assistant/review-verdict.ts";

const ORIGINAL = "  Authorization: old,";
const f = (o: Record<string, unknown> = {}) => mkFinding({ file: "src/http.ts", line: 3, severity: "error", issue: "token antigo", evidence: "Authorization: old,", suggestion: "Authorization: this.token,", ...o });

test("a 'Key: value' object property keeps its key when the value starts with a code keyword", () => {
  expect(suggestionBlock(f(), ORIGINAL)).toContain("  Authorization: this.token,");
});
test("a prose label is still stripped: 'Use: return 1;' becomes 'return 1;'", () => {
  expect(suggestionBlock(f({ evidence: "    return old;", suggestion: "Use: return 1;" }), "    return old;")).toBe("```suggestion\n    return 1;\n```");
});
