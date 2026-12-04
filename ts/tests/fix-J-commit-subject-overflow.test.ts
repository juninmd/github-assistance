import { describe, expect, test } from "bun:test";
import { MAX_SUBJECT, isSemantic, semanticMessage } from "../src/agents/core/commit-message.ts";

describe("semanticMessage subject length", () => {
  test("subject line stays within MAX_SUBJECT even when the scope is very long", () => {
    for (const kind of ["fix", "refactor"]) {
      const head = semanticMessage(kind, "a".repeat(80), "subject").split("\n")[0];
      expect(head.length).toBeLessThanOrEqual(MAX_SUBJECT);
      expect(isSemantic(head)).toBe(true);
    }
  });
});
