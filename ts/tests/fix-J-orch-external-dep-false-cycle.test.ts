import { describe, expect, test } from "bun:test";
import { AgentOrchestrator } from "../src/agents/orchestration.ts";
import { AgentPriority } from "../src/agents/catalog.ts";

describe("orchestrator external dependencies", () => {
  test("a dependency outside the requested set does not create a false cycle", () => {
    const o = new AgentOrchestrator();
    o.register("X", AgentPriority.MEDIUM);
    o.register("A", AgentPriority.MEDIUM, ["X"]);
    o.register("B", AgentPriority.MEDIUM, ["A"]);
    expect(o.parallelBatches(["A", "B"])).toEqual([["A"], ["B"]]);
  });
});
