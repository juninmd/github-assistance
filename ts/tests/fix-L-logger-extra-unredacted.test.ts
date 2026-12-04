import { expect, test } from "bun:test";
import { StructuredLogger } from "../src/utils/logger.ts";

test("structured logger never prints a token passed in extra fields", () => {
  const token = "ghs_" + "a".repeat(36);
  const seen: string[] = [];
  const realErr = console.error, realLog = console.log;
  console.error = (...a: unknown[]) => { seen.push(a.map(String).join(" ")); };
  console.log = (...a: unknown[]) => { seen.push(a.map(String).join(" ")); };
  try {
    new StructuredLogger("test").error("request failed", { token, nested: { auth: `Bearer ${token}` } });
  } finally {
    console.error = realErr; console.log = realLog;
  }
  expect(seen.length).toBe(1);
  expect(seen[0]).not.toContain(token);
  expect(seen[0]).toContain("REDACTED");
});
