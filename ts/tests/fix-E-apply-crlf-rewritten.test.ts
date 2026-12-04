import { expect, test } from "bun:test";
import { applySuggestions } from "../src/github/review-suggestions.ts";

test("applying a suggestion keeps the file's CRLF line endings", () => {
  const { text } = applySuggestions("a\r\nb\r\nc\r\n", [{ start_idx: 0, end_idx: 1, suggestion: "X", author: "bot" }]);
  expect(text).toBe("X\r\nb\r\nc\r\n");
});
