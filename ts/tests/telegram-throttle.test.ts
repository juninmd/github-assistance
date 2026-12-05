import { expect, test } from "bun:test";
import { join } from "node:path";
import { SafeSender } from "../src/notifications/telegram-throttle.ts";
import { TelegramNotifier } from "../src/notifications/telegram.ts";
import { sendExecutionReport, isAlertReport } from "../src/agents/core/reporting.ts";
import { telegramPriority } from "../src/notifications/telegram-gate.ts";
import { tmp } from "./helpers.ts";

const fastCfg = { minIntervalMs: 0, burstMax: 0, burstWindowMs: 60_000, dedupeTtlMs: 60_000, quietMs: 60_000 };
const collect = () => {
  const sent: string[] = [];
  return { sent, post: async (t: string) => { sent.push(t); return true; } };
};

test("telegram gate: identical alerts are deduped inside the window", async () => {
  const { sent, post } = collect();
  const waits: number[] = [];
  const s = new SafeSender({ config: fastCfg, sleep: async (ms) => { waits.push(ms); } });
  expect(await s.send("❌ branch delete failed in o/r", "critical", post)).toBe(true);
  expect(await s.send("❌ branch delete failed in o/r", "critical", post)).toBe(true); // suppressed, still "ok"
  expect(sent.length).toBe(1);
  expect(waits.length).toBe(0);
  s.close();
});

test("telegram gate: info messages fold into one digest", async () => {
  const { sent, post } = collect();
  const s = new SafeSender({ config: fastCfg });
  await s.send("✅ run finished", "info", post);
  await s.send("✅ another run finished", "info", post);
  expect(sent.length).toBe(0);
  expect(s.pendingDigest).toBe(2);
  expect(await s.flushDigest(post)).toBe(true);
  expect(sent.length).toBe(1);
  expect(sent[0]).toContain("Resumo do período");
  expect(sent[0]).toContain("2 atualizações");
  expect(s.pendingDigest).toBe(0);
  s.close();
});

test("telegram gate: min interval and burst cap pace concurrent sends", async () => {
  const { sent, post } = collect();
  let clock = 1000;
  const s = new SafeSender({ config: { minIntervalMs: 1000, burstMax: 2, burstWindowMs: 5000, dedupeTtlMs: 0, quietMs: 0 },
    delayDate: () => clock,
    sleep: async (ms: number) => { clock += ms; } });
  const results = await Promise.all([
    s.send("alert one", "critical", post), s.send("alert two", "critical", post), s.send("alert three", "critical", post),
  ]);
  expect(results).toEqual([true, true, true]);
  expect(sent.length).toBe(3);
  expect(clock).toBeGreaterThan(1000);
  s.close();
});

test("telegram gate: dedupe ignores volatile timestamps and markup", () => {
  const a = SafeSender.normalize("❌ <b>ERRO 2026-12-05T10:00:00</b> repo x");
  const b = SafeSender.normalize("❌ ERRO 2026-12-05 11:22:33 repo x");
  expect(a).toBe(b);
  expect(SafeSender.key("a") === SafeSender.key("a")).toBe(true);
});

test("telegram gate: dedupe and digest survive across sender instances (CronJob restarts)", async () => {
  const state = join(tmp(), "telegram-throttle.db");
  const a = collect(), b = collect();
  const first = new SafeSender({ config: fastCfg, statePath: state });
  expect(await first.send("❌ branch delete failed in o/r", "critical", a.post)).toBe(true);
  await first.send("✅ cronjob run finished", "info", a.post);
  first.close();
  // A fresh process (next CronJob schedule) must see both the dedupe entry
  // and the queued digest item from the previous run.
  const second = new SafeSender({ config: fastCfg, statePath: state });
  expect(await second.send("❌ branch delete failed in o/r", "critical", b.post)).toBe(true);
  expect(b.sent.length).toBe(0); // suppressed by the persisted dedupe row
  expect(second.pendingDigest).toBe(1);
  expect(await second.flushDigest(b.post)).toBe(true);
  expect(b.sent.length).toBe(1);
  expect(b.sent[0]).toContain("cronjob run finished");
  second.close();
});

test("telegram priority: failures are critical, successes are info", () => {
  expect(telegramPriority("🚨 STATUS: FALHA CRÍTICA")).toBe("critical");
  expect(telegramPriority("✅ OPERAÇÃO CONCLUÍDA")).toBe("info");
  expect(telegramPriority("⚠️ atenção necessária")).toBe("attention");
});

test("reporting: success is info (digest), failure is an alert", async () => {
  const sent: string[] = [];
  const priorities: string[] = [];
  const tg = new TelegramNotifier("t", "c"); tg.gated = false;
  tg.sendMessage = async (t: string, _m?: string, _r?: object, p?: string) => { sent.push(t); priorities.push(p ?? "attention"); return true; };
  await sendExecutionReport(tg, "branch-cleaner", { processed_repos: 2 });
  expect(sent.length).toBe(1);
  expect(priorities[0]).toBe("info");
  expect(isAlertReport("branch-cleaner", { processed_repos: 2 })).toBe(false);
  await sendExecutionReport(tg, "branch-cleaner", { error: "boom" });
  expect(priorities[1]).toBe("critical");
  expect(isAlertReport("branch-cleaner", { error: "boom" })).toBe(true);
  await sendExecutionReport(tg, "all", { a: { error: "e" }, b: {} });
  expect(priorities[2]).toBe("critical");
  await sendExecutionReport(tg, "all", { a: {}, b: {} });
  expect(priorities[3]).toBe("info");
});
