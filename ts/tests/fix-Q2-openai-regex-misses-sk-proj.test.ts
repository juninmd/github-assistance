import { describe, expect, test } from "bun:test";
import { scanText } from "../src/utils/secret-scan.ts";

const openai = (text: string) => scanText(text, { known: [] }).filter((f) => f.rule_id === "openai-style");

describe("openai-style key detection", () => {
  test("sk-proj- keys are detected", () => {
    expect(openai("OPENAI_API_KEY=sk-proj-" + "A".repeat(40))).toEqual([{ rule_id: "openai-style", line: 1 }]);
  });

  test("sk-ant- keys are detected", () => {
    expect(openai("k=sk-ant-api03-" + "B".repeat(40))).toEqual([{ rule_id: "openai-style", line: 1 }]);
  });

  test("hyphenated prose that merely contains 'sk-' is not flagged", () => {
    expect(openai("see task-review-process-for-the-team-2026 for details")).toEqual([]);
  });
});
