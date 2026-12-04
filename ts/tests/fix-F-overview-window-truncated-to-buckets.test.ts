import { expect, test } from "bun:test";
import { queueOverview } from "../src/queue/overview.ts";
import { newStore } from "./helpers.ts";

test("a window longer than one bucket size covers the requested hours and reports the span it sums", () => {
  const s = newStore();
  const o = queueOverview(s.path, { hours: 50, now: 1_800_000_000 });
  const coveredHours = (o.throughput.length * o.bucket_seconds) / 3600;
  // hours=50 with 6h buckets used to sum 48h while reporting 50h
  expect(coveredHours).toBeGreaterThanOrEqual(50);
  expect(o.window_hours).toBe(coveredHours);
});
