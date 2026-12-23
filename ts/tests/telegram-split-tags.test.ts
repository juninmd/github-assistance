import { afterEach, expect, test } from "bun:test";
import { TelegramNotifier } from "../src/notifications/telegram.ts";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

/** Telegram's HTML check, reduced to what matters here: every tag closed, in order. */
const balanced = (s: string) => {
  const stack: string[] = [];
  for (const m of s.matchAll(/<(\/?)([a-z][a-z-]*)\b[^>]*>/gi)) {
    if (!m[1]) stack.push(m[2]);
    else if (stack.pop() !== m[2]) return false;
  }
  return stack.length === 0;
};

/** A digest: many alerts, one of them with a multi-line <pre> that lands on the 4096 boundary. */
const digest = () => {
  const head = Array.from({ length: 60 }, (_, i) => `⚠️ <b>Alerta ${i}</b> em <code>juninmd/repo-${i}</code>`).join("\n");
  const log = Array.from({ length: 80 }, (_, i) => `linha ${i} do log de erro`).join("\n");
  return `${head}\n❌ <b>FALHA NO MERGE</b>\n<pre>${log}</pre>\n🔗 <a href="https://github.com/juninmd/x/pull/1">Ver PR</a>`;
};

test("every part of a long HTML message has its tags closed", () => {
  const text = digest();
  expect(text.length).toBeGreaterThan(4096);
  const parts = new TelegramNotifier("t", "c").split(text);
  expect(parts.length).toBe(2);
  for (const p of parts) { expect(p.length).toBeLessThanOrEqual(4096); expect(balanced(p)).toBe(true); }
  expect(parts[1].startsWith("<pre>")).toBe(true); // the log keeps its monospace look in part 2
});

test("a link cut in half reopens with the same href", () => {
  const text = `<a href="https://exemplo.com/x">${"palavra\n".repeat(700)}</a>`;
  const parts = new TelegramNotifier("t", "c").split(text);
  expect(parts.length).toBeGreaterThan(1);
  for (const p of parts) expect(balanced(p)).toBe(true);
  expect(parts[1].startsWith('<a href="https://exemplo.com/x">')).toBe(true);
});

test("Telegram takes every part as HTML, none falls back to raw text", async () => {
  const modes: string[] = [];
  globalThis.fetch = (async (_u: any, init?: any) => {
    const p = JSON.parse(init.body);
    modes.push(p.parse_mode || "texto cru");
    return p.parse_mode === "HTML" && !balanced(p.text)
      ? new Response(`{"ok":false,"description":"Bad Request: can't parse entities"}`, { status: 400 })
      : Response.json({ ok: true });
  }) as any;
  const tg = new TelegramNotifier("t", "c"); tg.gated = false;
  expect(await tg.sendMessage(digest())).toBe(true);
  expect(modes).toEqual(["HTML", "HTML"]);
});

test("plain text and Markdown are split as before, with no tags added", () => {
  const parts = new TelegramNotifier("t", "c").split(`<b>${"x\n".repeat(3000)}`, false);
  expect(parts.length).toBeGreaterThan(1);
  expect(parts[0]).not.toContain("</b>");
});
