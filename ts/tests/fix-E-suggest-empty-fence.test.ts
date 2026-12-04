import { expect, test } from "bun:test";
import { parseSuggestions } from "../src/github/review-suggestions.ts";

test("an empty suggestion block (delete the commented lines) is parsed as an empty suggestion", () => {
  const found = parseSuggestions({ line: 2, body: "```suggestion\n```", user: { login: "bot" } });
  expect(found).toHaveLength(1);
  expect(found[0].suggestion).toBe("");
});
