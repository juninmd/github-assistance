import { describe, expect, test } from "bun:test";
import { AgentMetrics } from "../src/agents/core/metrics.ts";
import { instrument, runWithUsage, usage } from "../src/ai/usage.ts";

describe("per-agent LLM usage attribution", () => {
  test("a call made by another agent between construction and finalize is not attributed", () => {
    const a = new AgentMetrics("a");
    new AgentMetrics("b");
    usage.record("generate", 100, 50, 1);
    expect(a.finalize().llm_calls).toBe(0);
  });

  test("overlapping agents each count only their own LLM calls", async () => {
    // Stub client: instrument() only reads constructor.name and model.
    const client = { constructor: { name: "Stub" }, model: "m" };
    const reply = (ms: number) => () => new Promise<string>((r) => setTimeout(() => r("ok"), ms));
    const a = new AgentMetrics("a"), b = new AgentMetrics("b");
    await Promise.all([
      runWithUsage(a.usage, () => instrument("chat", client, ["a1"], reply(5))),
      runWithUsage(b.usage, async () => {
        for (const p of ["b1", "b2", "b3"]) await instrument("chat", client, [p], reply(1));
      }),
    ]);
    expect(a.finalize().llm_calls).toBe(1);
    expect(b.finalize().llm_calls).toBe(3);
  });
});
