import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { PauseStore } from "../src/insight/pause.ts";
import { collectCommands, commandAuthorized, runCommand } from "../src/notifications/telegram-commands.ts";
import { TelegramInbox } from "../src/notifications/telegram-inbox.ts";
import { newStore } from "./helpers.ts";

const creds = { token: "t", chatId: "1", approverIds: [] as string[] };
const msg = (id: number, text: string, chat = 1, type = "private", from = 7) => ({ update_id: id, message: { text, from: { id: from }, chat: { id: chat, type } } });
function fakeTelegram(updates: any[]) {
  const sent: any[] = [], seen: any[] = [];
  const fn = (async (url: string, init: any) => {
    const body = JSON.parse(init.body);
    if (url.endsWith("/getUpdates")) { seen.push(body.allowed_updates); const r = updates; updates = []; return { json: async () => ({ ok: true, result: r }) }; }
    sent.push(body); return { json: async () => ({ ok: true }) };
  }) as any;
  return { fn, sent, seen };
}
const deps = (store = new PauseStore(":memory:")) => ({ settings: { webhookDatabasePath: newStore().path }, store, explain: async (ref: string) => ({ decision: "hold", reasons: ["checks_pending"], pr_ref: ref }) });

describe("authorization", () => {
  test("only the owner's private chat; a listed approver id narrows it further", () => {
    expect(commandAuthorized({ text: "/status", chat: { id: 1, type: "private" } }, [], "1")).toBe(true);
    expect(commandAuthorized({ text: "/status", chat: { id: 2, type: "private" } }, [], "1")).toBe(false);
    expect(commandAuthorized({ text: "/status", chat: { id: 1, type: "group" } }, [], "1")).toBe(false);
    expect(commandAuthorized({ text: "/status", from: { id: 8 }, chat: { id: 1, type: "private" } }, ["7"], "1")).toBe(false);
  });
});

describe("commands", () => {
  test("/pr explains why a PR is held and validates the reference", async () => {
    expect(await runCommand("/pr juninmd/x#41", deps())).toBe("juninmd/x#41: hold. Motivos: checks_pending.");
    expect(await runCommand("/pr nope", deps())).toContain("Use: /pr");
    expect(await runCommand("/pr a/b#1;rm", deps())).toContain("Use: /pr");
  });
  test("/pausar and /retomar drive the same pause switch as the buttons; bad hours are refused", async () => {
    const d = deps();
    await runCommand("/pausar 2", d);
    expect(d.store.state().paused).toBe(true);
    expect(await runCommand("/pausar 0", d)).toContain("Use: /pausar");
    expect(await runCommand("/pausar 99", d)).toContain("Use: /pausar");
    await runCommand("/retomar", d);
    expect(d.store.state().paused).toBe(false);
  });
  test("/status shows pause state and queue counts; unknown commands get the help text", async () => {
    const d = deps();
    expect(await runCommand("/status", d)).toContain("🟢 Ativo.");
    d.store.pause(1);
    expect(await runCommand("/status@meu_bot", d)).toContain("⏸ Pausado");
    expect(await runCommand("/foo", d)).toContain("/status");
  });
});

describe("polling", () => {
  test("the owner gets a reply; a stranger's command is ignored; plain text is never stored", async () => {
    const t = fakeTelegram([msg(1, "/status"), msg(2, "/pausar 4", 99), msg(3, "oi, tudo bem?")]);
    const d = deps();
    await collectCommands(creds, d, () => {}, t.fn, new TelegramInbox(":memory:"));
    expect(t.sent.length).toBe(1);
    expect(t.sent[0].chat_id).toBe("1");
    expect(d.store.state().paused).toBe(false);
    expect(t.seen[0]).toEqual(["callback_query", "message"]);
  });
  test("a failing command answers politely instead of going silent", async () => {
    const t = fakeTelegram([msg(1, "/pr a/b#1")]);
    await collectCommands(creds, { ...deps(), explain: async () => { throw new Error("boom"); } }, () => {}, t.fn, new TelegramInbox(":memory:"));
    expect(t.sent[0].text).toContain("Não consegui");
  });
});
