import { describe, expect, test } from "bun:test";
import { AIClient } from "../src/ai/client.ts";

class Reply extends AIClient {
  constructor(private reply: string) { super(); this.model = "m"; }
  protected async complete() { return this.reply; }
}

// Distinct prompts per case: generate() caches by (class, model, prompt).
describe("analyzePrClosure should_close parsing", () => {
  test("string \"false\" from the model is not a close request", async () => {
    const r = await new Reply('{"should_close": "false", "reason": "ok"}').analyzePrClosure("p", "mission-a", "c");
    expect(r).toEqual([false, "ok"]);
  });

  test("real boolean true still closes", async () => {
    const r = await new Reply('{"should_close": true, "reason": "ok"}').analyzePrClosure("p", "mission-b", "c");
    expect(r).toEqual([true, "ok"]);
  });
});
