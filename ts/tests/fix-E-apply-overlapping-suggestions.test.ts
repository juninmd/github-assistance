import { expect, test } from "bun:test";
import { applySuggestions } from "../src/github/review-suggestions.ts";

const s = (start_idx: number, end_idx: number, suggestion: string, author = "bot") => ({ start_idx, end_idx, suggestion, author });

test("a duplicate suggestion on the same range is applied once, not stacked on shifted indices", () => {
  const r = applySuggestions("a\nb\nc", [s(0, 1, "X\nY"), s(0, 1, "X\nY")]);
  expect(r.text).toBe("X\nY\nb\nc");
  expect(r.dropped).toBe(1);
});

test("overlapping ranges keep the first in order and drop the rest", () => {
  const r = applySuggestions("a\nb\nc\nd", [s(0, 2, "P"), s(1, 3, "Q")]);
  expect(r.text).toBe("P\nc\nd");
  expect(r.dropped).toBe(1);
});

test("adjacent non-overlapping ranges are both applied", () => {
  const r = applySuggestions("a\nb\nc", [s(0, 1, "X"), s(1, 2, "Y")]);
  expect(r.text).toBe("X\nY\nc");
  expect(r.dropped).toBe(0);
});
