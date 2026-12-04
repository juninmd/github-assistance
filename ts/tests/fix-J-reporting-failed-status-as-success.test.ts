import { expect, test } from "bun:test";
import { sendExecutionReport } from "../src/agents/core/reporting.ts";
import { TelegramNotifier } from "../src/notifications/telegram.ts";

function capture() {
  const sent: string[] = [];
  const tg = { sendMessage: async (text: string) => { sent.push(text); } } as unknown as TelegramNotifier;
  return { tg, sent };
}

test("single-agent report does not claim success for a failed status", async () => {
  const { tg, sent } = capture();
  await sendExecutionReport(tg, "dependency-manager", { status: "failed" });
  expect(sent[0]).not.toContain("CONCLUÍDA");
  expect(sent[0]).toContain("FALHA");
});

test("single-agent report does not claim success for a blocked status", async () => {
  const { tg, sent } = capture();
  await sendExecutionReport(tg, "dependency-manager", { status: "blocked" });
  expect(sent[0]).not.toContain("CONCLUÍDA");
});

test("all-agents report counts a failed status as a failure", async () => {
  const { tg, sent } = capture();
  await sendExecutionReport(tg, "all", { "dependency-manager": { status: "failed" }, "other": {} });
  expect(sent[0]).toContain("Resumo:</b> ✅ <code>1</code> | ❌ <code>1</code>");
});

test("successful status still reports success", async () => {
  const { tg, sent } = capture();
  await sendExecutionReport(tg, "dependency-manager", { status: "ok" });
  expect(sent[0]).toContain("CONCLUÍDA");
});

test("failed status without error text shows its status, not 'undefined'", async () => {
  const { tg, sent } = capture();
  await sendExecutionReport(tg, "all", { "dependency-manager": { status: "failed" } });
  expect(sent[0]).toContain("status: failed");
  expect(sent[0]).not.toContain("undefined");
});
