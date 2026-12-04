import { expect, test } from "bun:test";
import { buildFindingMessage } from "../src/agents/secret_remover/telegram-summary.ts";

const stripeKey = "sk_live_" + "A".repeat(24);

test("Telegram preview never shows a Stripe-style live key in clear text", () => {
  const msg = buildFindingMessage("o/r", { file: "a.ts", line: 1, rule_id: "stripe" }, `const stripe = "${stripeKey}"`, "AWAITING_APPROVAL");
  expect(msg).not.toContain("sk_live_AAAA");
  expect(msg).toContain("REDACTED");
});

test("OpenAI-style sk- keys remain redacted (no regression)", () => {
  const msg = buildFindingMessage("o/r", { file: "a.ts", line: 1, rule_id: "openai" }, `const k = "sk-${"B".repeat(30)}"`, "AWAITING_APPROVAL");
  expect(msg).not.toContain("sk-BBBB");
});
