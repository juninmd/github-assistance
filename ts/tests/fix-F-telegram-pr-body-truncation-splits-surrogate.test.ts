import { afterEach, expect, test } from "bun:test";
import { TelegramNotifier } from "../src/notifications/telegram.ts";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

// A 4-byte emoji straddling the 297 cut used to leave a lone high surrogate in the payload.
test("telegram: PR body truncation never leaves an unpaired surrogate", async () => {
  const sent: string[] = [];
  globalThis.fetch = (async (_url: any, init: any) => {
    sent.push(JSON.parse(init.body).text);
    return new Response("{}", { status: 200 });
  }) as any;
  const n = new TelegramNotifier("token", "chat"); n.gated = false;
  const pr: any = {
    body: "a".repeat(296) + "\u{1F600} tail", number: 1, title: "t", html_url: "https://x", user: { login: "u" },
    base: { repo: { full_name: "o/r" } },
  };
  await n.sendPrNotification(pr);
  expect(sent.length).toBe(1);
  expect(sent[0]).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
});
