import { expect, test, afterEach } from "bun:test";
import { StructuredLogger } from "../src/utils/logger.ts";

const realLog = console.log;
afterEach(() => { console.log = realLog; });

test("LOG_LEVEL=WARN suppresses INFO lines (WARN is a valid Python logging alias)", () => {
  const lines: unknown[] = [];
  console.log = (...a: unknown[]) => { lines.push(a.join(" ")); };
  new StructuredLogger("t", "WARN").info("x");
  expect(lines).toEqual([]);
});

test("LOG_LEVEL=WARN still emits warnings", () => {
  const lines: unknown[] = [];
  console.log = (...a: unknown[]) => { lines.push(a.join(" ")); };
  new StructuredLogger("t", "WARN").warning("w");
  expect(lines.length).toBe(1);
});
