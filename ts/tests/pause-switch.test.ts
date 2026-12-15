import { describe, expect, test } from "bun:test";
import { PauseStore, MAX_PAUSE_HOURS } from "../src/insight/pause.ts";
import { collectPauseTaps, pauseKeyboard } from "../src/notifications/telegram-pause.ts";
import { TelegramInbox } from "../src/notifications/telegram-inbox.ts";
import { QueueWorker } from "../src/queue/worker.ts";
import { newStore } from "./helpers.ts";

describe("pause store", () => {
  test("pauses until the deadline, then expires on its own", () => {
    const s = new PauseStore(":memory:");
    expect(s.state(1_000).paused).toBe(false);
    const until = s.pause(1, 1_000);
    expect(until).toBe(1_000 + 3_600_000);
    expect(s.state(2_000)).toEqual({ paused: true, until });
    expect(s.state(until).paused).toBe(false);
  });
  test("resume clears it and a huge request is clamped to the maximum", () => {
    const s = new PauseStore(":memory:");
    expect(s.pause(9_999, 0)).toBe(MAX_PAUSE_HOURS * 3_600_000);
    s.resume();
    expect(s.state(1).paused).toBe(false);
  });
});

describe("worker", () => {
  test("claims nothing while paused, so jobs stay pending", async () => {
    const store = newStore();
    store.enqueue("pr", "o/r#1", {});
    let ran = 0;
    let paused = true;
    const w = new QueueWorker(store, () => { ran++; return { status: "succeeded" }; }, { paused: () => paused });
    expect(await w.runOnce()).toEqual([]);
    expect(ran).toBe(0);
    paused = false;
    expect((await w.runOnce()).length).toBe(1);
    expect(ran).toBe(1);
  });
});

const cq = (id: number, data: string, user = 1, chat = "42") => ({ update_id: id, callback_query: { id: String(id), data, from: { id: user }, message: { chat: { id: Number(chat), type: "private" } } } });
const fakeTelegram = (updates: any[]) => {
  const calls: any[] = [];
  const fn = (async (url: string, init: any) => {
    const body = JSON.parse(init.body);
    calls.push({ url, body });
    const result = url.endsWith("getUpdates") && body.timeout === 0 && body.offset === undefined ? updates : [];
    return new Response(JSON.stringify({ ok: true, result }));
  }) as unknown as typeof fetch;
  return { fn, calls };
};

describe("telegram pause buttons", () => {
  const creds = { token: "t", chatId: "42", approverIds: [] as string[] };
  test("keyboard exposes only 1 h and 4 h", () => {
    const data = (pauseKeyboard() as any).inline_keyboard[0].map((b: any) => b.callback_data);
    expect(data).toEqual(["pz:1", "pz:4"]);
  });
  test("owner tap pauses; a stranger's tap does not", async () => {
    const store = new PauseStore(":memory:");
    const { fn } = fakeTelegram([cq(1, "pz:4", 1, "999"), cq(2, "pz:4", 1, "42")]);
    await collectPauseTaps(creds, () => {}, fn, store, new TelegramInbox(":memory:"));
    expect(store.state().paused).toBe(true);
    const s2 = new PauseStore(":memory:");
    const t2 = fakeTelegram([cq(3, "pz:4", 1, "999")]);
    await collectPauseTaps(creds, () => {}, t2.fn, s2, new TelegramInbox(":memory:"));
    expect(s2.state().paused).toBe(false);
  });
  test("pz:r resumes", async () => {
    const store = new PauseStore(":memory:");
    store.pause(1);
    const { fn } = fakeTelegram([cq(5, "pz:r")]);
    await collectPauseTaps(creds, () => {}, fn, store, new TelegramInbox(":memory:"));
    expect(store.state().paused).toBe(false);
  });
});

describe("admin API", () => {
  test("pause, status and resume round-trip, and a bad window is rejected", async () => {
    const { join } = await import("node:path");
    const { testSettings, tmp } = await import("./helpers.ts");
    const { createApp } = await import("../src/webhooks/server.ts");
    const dir = tmp();
    process.env.WEBHOOK_DATABASE_PATH = join(dir, "w.db");
    const s = await testSettings({ WEBHOOK_DATABASE_PATH: join(dir, "w.db"), GITHUB_WEBHOOK_SECRET: "shh", ADMIN_API_TOKEN: "tok", WORKER_ENABLED: "false", PRIORITIES_PATH: join(dir, "none.json") });
    const a = createApp(s);
    a.store.initialize();
    const call = (path: string, method = "GET") => a.fetch(new Request("http://x" + path, { method, headers: { Authorization: "Bearer tok" } }));
    expect((await call("/api/pause?hours=0", "POST")).status).toBe(422);
    const on = await (await call("/api/pause?hours=2", "POST")).json() as any;
    expect(on.paused).toBe(true);
    expect((await (await call("/api/pause")).json() as any).until).toBe(on.until);
    expect(((await (await call("/api/overview")).json()) as any).service.paused_until).toBe(on.until);
    expect((await (await call("/api/pause/resume", "POST")).json() as any).paused).toBe(false);
    delete process.env.WEBHOOK_DATABASE_PATH;
  });
});
