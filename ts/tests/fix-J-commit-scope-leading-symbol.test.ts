import { describe, expect, test } from "bun:test";
import { isSemantic, semanticMessage } from "../src/agents/core/commit-message.ts";

describe("semanticMessage scope", () => {
  test("a message it produces is always accepted by isSemantic, even for a dotted scope", () => {
    expect(isSemantic(semanticMessage("fix", ".github", "x"))).toBe(true);
  });
  test("a scope made only of symbols is dropped instead of producing an invalid scope", () => {
    const m = semanticMessage("fix", "...", "x");
    expect(isSemantic(m)).toBe(true);
  });
});
