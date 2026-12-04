import { expect, test } from "bun:test";
import { JobStore } from "../src/queue/store.ts";
import { closeAllConnections, connection } from "../src/queue/schema.ts";

// inodeOf(":memory:") is null, so the cached handle was closed on every call and the data was lost.
test("schema: ':memory:' database keeps its tables and rows across calls", () => {
  try {
    const s = new JobStore(":memory:");
    s.initialize();
    s.enqueue("pr", "a/b#1", {}, { now: 1 });
    expect(s.count()).toBe(1);
    expect(connection(":memory:")).toBe(connection(":memory:"));
  } finally {
    closeAllConnections();
  }
});
