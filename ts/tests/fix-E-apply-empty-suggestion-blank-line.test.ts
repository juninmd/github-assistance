import { expect, test } from "bun:test";
import { applySuggestions } from "../src/github/review-suggestions.ts";

test("an empty suggestion deletes the commented line instead of leaving a blank line", () => {
  const { text } = applySuggestions("a\nb\nc", [{ start_idx: 1, end_idx: 2, suggestion: "", author: "bot" }]);
  expect(text).toBe("a\nc");
});
