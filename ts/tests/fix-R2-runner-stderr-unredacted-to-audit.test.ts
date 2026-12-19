import { expect, test } from "bun:test";
import { OpencodeRunner } from "../src/agents/opencode/runner.ts";
import { TelegramNotifier } from "../src/notifications/telegram.ts";
import type { RunResult } from "../src/utils/proc.ts";

// A failing opencode run must not leak a git token into logs or Telegram audit messages.
test("opencode failure stderr is redacted in logs and audit", async () => {
  const token = "ghp_" + "0123456789abcdefghijklmnopqrstuvwx";
  const logs: string[] = [];
  const sent: string[] = [];
  const tg = new TelegramNotifier();
  tg.sendMessage = async (text: string) => { sent.push(text); return true; };
  const allowlist = { isAllowed: () => true } as any;
  const gh = {} as any;
  const runner = new OpencodeRunner(allowlist, (m) => logs.push(m), gh, tg, null);
  runner.maxAttempts = 1;
  OpencodeRunner.modelCache = "opencode/test-free";
  OpencodeRunner.modelsCache = ["opencode/test-free"];
  const ok: RunResult = { code: 0, stdout: "", stderr: "", timedOut: false } as RunResult;
  const failed: RunResult = {
    code: 1, stdout: "", timedOut: false,
    stderr: `fatal x-access-token:${token}@github.com`,
  } as RunResult;
  runner.safeRun = async (cmd: string[]) => {
    if (cmd.includes("clone") || cmd.includes("checkout")) return [ok, null];
    if (cmd[0] === "opencode" && cmd[1] === "run" && cmd.includes("ping")) return [ok, null];
    return [failed, null];
  };

  const result = await runner.runOnRepo("owner/repo", "do it", "Test task");

  const everything = [...logs, ...sent, JSON.stringify(result)].join("\n");
  expect(result.status).toBe("opencode_failed");
  expect(everything).not.toContain("ghp_");
  expect(everything).toContain("x-access-token:REDACTED");
});
