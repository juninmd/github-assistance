import { expect, test } from "bun:test";
import { formatDuration } from "../src/agents/core/reporting.ts";

// Rounding must happen before the minute split, or a 59.5-59.99s run is shown as "60s".
test("a duration that rounds up to a minute is normalised to minutes", () => {
  expect(formatDuration(59.6)).toBe("1m00s");
  expect(formatDuration(59.5)).toBe("1m00s");
});

test("durations below the minute boundary keep the seconds format", () => {
  expect(formatDuration(59.4)).toBe("59s");
  expect(formatDuration(5)).toBe("5s");
});
