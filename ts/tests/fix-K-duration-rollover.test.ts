import { expect, test } from "bun:test";
import { join } from "node:path";

// static/js is untyped browser JS with no .d.ts; import it at runtime and type the one export used here.
const { duration } = (await import(join(import.meta.dir, "../static/js/format.js"))) as {
  duration: (seconds: number) => string;
};

test("duration: rounding never yields an out-of-range unit ('60 min', '24 h')", () => {
  // 86399 s is 23 h 59 min 59 s; rounding to minutes must carry into the hour, not print 60 min.
  expect(duration(86399)).not.toContain("60 min");
  expect(duration(86399)).toBe("1 d 0 h");
  // 172799 s is 47 h 59 min 59 s; the day branch must carry the rounded hour, not print 24 h.
  expect(duration(172799)).toBe("2 d 0 h");
});

test("duration: normal values are unchanged", () => {
  expect(duration(0)).toBe("agora");
  expect(duration(45)).toBe("45 s");
  expect(duration(90)).toBe("2 min");
  expect(duration(3600)).toBe("1 h 0 min");
  expect(duration(3725)).toBe("1 h 2 min");
  expect(duration(90000)).toBe("1 d 1 h");
});
