import { expect, test } from "bun:test";
import { applySuggestions } from "../src/github/review-suggestions.ts";

test("applying a suggestion keeps the file's final newline", () => {
  const { text } = applySuggestions("a\nb\nc\n", [{ start_idx: 0, end_idx: 1, suggestion: "X", author: "bot" }]);
  expect(text).toBe("X\nb\nc\n");
});
