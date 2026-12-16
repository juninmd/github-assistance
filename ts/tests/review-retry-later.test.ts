import { expect, test } from "bun:test";
import { PRAssistantAgent } from "../src/agents/pr_assistant/agent.ts";

test("a PR whose review failed is revisited after the other PRs, once", async () => {
  const order: number[] = [];
  const a: any = Object.create(PRAssistantAgent.prototype);
  const prs = [{ number: 1 }, { number: 2 }, { number: 3 }];
  Object.assign(a, { log() {}, resolveBotLogin: async () => {}, tgActions: { collect: async () => {} }, telegram: { sendMessage: async () => true, botToken: "", chatId: "" }, targetOwner: "o",
    getPrsToProcess: async () => prs,
    processPr: async (pr: any, r: any) => { order.push(pr.number); if (pr.number === 1) r.skipped.push({ pr: 1, title: "", reason: "review_pending" }); } });
  await a.run();
  expect(order).toEqual([1, 2, 3, 1]);
});
