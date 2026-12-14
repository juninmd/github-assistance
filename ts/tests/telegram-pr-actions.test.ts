import { expect, test } from "bun:test";
import { join } from "node:path";
import { TelegramApprovals } from "../src/agents/secret_remover/approval.ts";
import { prActionId, PrTelegramActions } from "../src/agents/pr_assistant/telegram-actions.ts";
import { TelegramInbox } from "../src/notifications/telegram-inbox.ts";
import { tmp } from "./helpers.ts";

const SHA = "a".repeat(40);
const pr: any = { number: 12, head: { sha: SHA }, base: { repo: { full_name: "juninmd/gign" } } };
const cq = (update_id: number, data: string, chat = { id: 42, type: "private" }, from = 1) => ({ update_id, callback_query: { id: `q${update_id}`, data, from: { id: from }, message: { chat } } });
function telegram(updates: any[]) {
  const answers: string[] = [];
  let served = false;
  const fetchFn: any = async (url: string, init: any) => {
    const body = JSON.parse(init.body);
    if (url.endsWith("answerCallbackQuery")) answers.push(body.text);
    if (url.endsWith("getUpdates") && body.offset === undefined && !served) { served = true; return { json: async () => ({ ok: true, result: updates }) }; }
    return { json: async () => ({ ok: true, result: [] }) };
  };
  return { fetchFn, answers };
}
const creds = { token: "tok", chatId: "42", approverIds: [] as string[] };
const withDb = (fn: () => Promise<void>) => async () => { const prev = process.env.TELEGRAM_STATE_PATH; process.env.TELEGRAM_STATE_PATH = join(tmp(), "t.db"); try { await fn(); } finally { if (prev === undefined) delete process.env.TELEGRAM_STATE_PATH; else process.env.TELEGRAM_STATE_PATH = prev; } };

test("merge anyway is accepted for the tapped head SHA only, so a later push needs a new tap", withDb(async () => {
  const labels: string[] = [];
  const gh: any = { addLabelToPr: async (_p: any, l: string) => { labels.push(l); return [true, "ok"]; } };
  const a = new PrTelegramActions(gh, creds, () => {}, undefined);
  const id = (a.keyboard(pr) as any).inline_keyboard[0][0].callback_data.slice(3);
  expect(id).toBe(prActionId({ repo: "juninmd/gign", number: 12, sha: SHA }));
  const tg = telegram([cq(1, `pm:${id}`)]);
  const b = new PrTelegramActions(gh, creds, () => {}, tg.fetchFn);
  expect(b.mergeApproved(pr)).toBe(false);
  await b.collect();
  expect(b.mergeApproved(pr)).toBe(true);
  expect(b.mergeApproved({ ...pr, head: { sha: "b".repeat(40) } })).toBe(false);
  expect(tg.answers[0]).toContain("Merge liberado");
  expect(labels).toEqual([]);
}));

test("hold applies the do-not-merge label; a tap from a group chat or an unknown id changes nothing", withDb(async () => {
  const labels: string[] = [];
  const gh: any = { addLabelToPr: async (_p: any, l: string) => { labels.push(l); return [true, "ok"]; } };
  const id = prActionId({ repo: "juninmd/gign", number: 12, sha: SHA });
  new PrTelegramActions(gh, creds, () => {}).keyboard(pr);
  const tg = telegram([cq(1, `ph:${id}`, { id: -5, type: "group" }), cq(2, "pm:0000000000"), cq(3, `ph:${id}`)]);
  const a = new PrTelegramActions(gh, creds, () => {}, tg.fetchFn);
  await a.collect();
  expect(tg.answers).toEqual(["Sem permissão.", "Pedido expirado. Aguarde a próxima revisão.", "PR segurado (rótulo do-not-merge)."]);
  expect(labels).toEqual(["do-not-merge"]);
  expect(a.mergeApproved(pr)).toBe(false);
}));

test("secret-guard and PR buttons share one poll without swallowing each other's taps", withDb(async () => {
  const ID = "0123456789";
  const updates = [cq(1, `sg:${ID}`), cq(2, `pm:${ID}`)];
  const tg = telegram(updates);
  const ids = await new TelegramApprovals("tok", "42", [], () => {}, tg.fetchFn).poll();
  expect([...ids]).toEqual([ID]);
  const inbox = new TelegramInbox();
  expect(inbox.take("pm:").map((c) => c.data)).toEqual([`pm:${ID}`]); // still there for the PR assistant
  inbox.close();
}));

test("without Telegram credentials there are no buttons and nothing is approved", () => {
  const a = new PrTelegramActions({} as any, { token: null, chatId: null, approverIds: [] }, () => {});
  expect(a.keyboard(pr)).toBeNull();
  expect(a.mergeApproved(pr)).toBe(false);
});
