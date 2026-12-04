import { afterEach, describe, expect, test } from "bun:test";
import { maxPrs } from "../src/agents/intelligence_standardizer/agent.ts";

const KEY = "REPO_STANDARDS_MAX_PRS";
const saved = process.env[KEY];
afterEach(() => { if (saved === undefined) delete process.env[KEY]; else process.env[KEY] = saved; });

describe("REPO_STANDARDS_MAX_PRS", () => {
  test("an explicit 0 is honoured as a zero PR cap, not replaced by the default", () => {
    process.env[KEY] = "0";
    expect(maxPrs()).toBe(0);
  });
  test("unset, empty or non-numeric values fall back to the default of 5", () => {
    delete process.env[KEY];
    expect(maxPrs()).toBe(5);
    process.env[KEY] = "";
    expect(maxPrs()).toBe(5);
    process.env[KEY] = "abc";
    expect(maxPrs()).toBe(5);
  });
  test("positive values are used as-is and negatives clamp to 0", () => {
    process.env[KEY] = "3";
    expect(maxPrs()).toBe(3);
    process.env[KEY] = "-2";
    expect(maxPrs()).toBe(0);
  });
});
