import { expect, test } from "bun:test";
import { semanticMessage } from "../src/agents/core/commit-message.ts";

// Acronyms at the start of a subject must keep their casing; only ordinary capitalised words are lowered.
test("a subject starting with an acronym keeps its casing", () => {
  expect(semanticMessage("feat", "agent", "API key rotation")).toBe("feat(agent): API key rotation");
  expect(semanticMessage("fix", "agent", "CVE-2026-1 patch")).toBe("fix(agent): CVE-2026-1 patch");
});

test("an ordinary capitalised first word is still lowercased", () => {
  expect(semanticMessage("feat", "agent", "Add retry")).toBe("feat(agent): add retry");
});
