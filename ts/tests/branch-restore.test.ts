import { expect, test } from "bun:test";
import { BranchCleanerAgent } from "../src/agents/branch_cleaner/agent.ts";
import { BranchDeletions } from "../src/insight/branch-deletions.ts";
import { collectBranchRestores, restoreKeyboard } from "../src/notifications/telegram-branches.ts";
import { TelegramInbox } from "../src/notifications/telegram-inbox.ts";
import { RepositoryAllowlist } from "../src/config/allowlist.ts";
import { tmp } from "./helpers.ts";
import { join } from "node:path";

const SHA = "a".repeat(40);
function setup(env: Record<string, string> = {}) {
  process.env.WEBHOOK_DATABASE_PATH = join(tmp(), "w.db");
  for (const [k, v] of Object.entries(env)) process.env[k] = v;
  const sent: { text: string; markup?: any }[] = [], del: string[] = [];
  const gh: any = {
    getUserRepos: async () => [{ owner: { login: "me" }, full_name: "me/r" }], getRepo: async () => ({ default_branch: "main" }),
    getBranches: async () => [{ name: "merged", commit: { sha: SHA } }], compare: async () => ({ ahead_by: 0 }),
    getPulls: async () => [], deleteBranch: async (_r: string, b: string) => { del.push(b); },
  };
  const telegram: any = { sendMessage: async (text: string, _m: string, markup?: any) => { sent.push({ text, markup }); return true; } };
  const agent = new BranchCleanerAgent({ githubClient: gh, allowlist: new RepositoryAllowlist("/nonexistent.json"), telegram, targetOwner: "me" } as any);
  return { agent, sent, del };
}
const cleanup = () => { delete process.env.WEBHOOK_DATABASE_PATH; delete process.env.BRANCH_CLEANER_DRY_RUN; };

test("a deleted branch is logged with its SHA and the report offers a restore button", async () => {
  try {
    const { agent, sent, del } = setup();
    await agent.run();
    expect(del).toEqual(["merged"]);
    const id = sent[0]!.markup.inline_keyboard[0][0].callback_data.replace("br:", "");
    expect(new BranchDeletions().get(id)).toMatchObject({ repo: "me/r", branch: "merged", sha: SHA, restored: false });
  } finally { cleanup(); }
});

test("dry run deletes nothing, logs nothing and says so", async () => {
  try {
    const { agent, sent, del } = setup({ BRANCH_CLEANER_DRY_RUN: "true" });
    await agent.run();
    expect(del).toEqual([]);
    expect(sent[0]!.markup).toBeUndefined();
    expect(sent[0]!.text).toContain("SIMULAÇÃO");
  } finally { cleanup(); }
});

const tap = (id: number, data: string, chat = 42) => ({ update_id: id, callback_query: { id: String(id), data, from: { id: 1 }, message: { chat: { id: chat, type: "private" } } } });
const tg = (updates: any[]) => (async (url: string, init: any) => {
  const b = JSON.parse(init.body);
  return new Response(JSON.stringify({ ok: true, result: url.endsWith("getUpdates") && b.offset === undefined ? updates : [] }));
}) as unknown as typeof fetch;
const creds = { token: "t", chatId: "42", approverIds: [] as string[] };

test("restore tap recreates the ref at the recorded SHA, once", async () => {
  const d = new BranchDeletions(":memory:");
  const id = d.record("me/r", "feat/x", SHA)!;
  const refs: any[][] = [];
  const gh: any = { createRef: async (...a: any[]) => { refs.push(a); } };
  await collectBranchRestores(gh, creds, () => {}, tg([tap(1, `br:${id}`), tap(2, `br:${id}`)]), d, new TelegramInbox(":memory:"));
  expect(refs).toEqual([["me/r", "refs/heads/feat/x", SHA]]);
  expect(d.get(id)!.restored).toBe(true);
});

test("a stranger's tap restores nothing; keyboard is capped", async () => {
  const d = new BranchDeletions(":memory:");
  const id = d.record("me/r", "b", SHA)!;
  const gh: any = { createRef: async () => { throw new Error("must not run"); } };
  await collectBranchRestores(gh, creds, () => {}, tg([tap(3, `br:${id}`, 999)]), d, new TelegramInbox(":memory:"));
  expect(d.get(id)!.restored).toBe(false);
  const many = Array.from({ length: 25 }, (_, i) => ({ id: String(i).padStart(10, "0"), repo: "me/r", branch: `b${i}` }));
  expect((restoreKeyboard(many) as any).inline_keyboard).toHaveLength(10);
  expect(restoreKeyboard([])).toBeUndefined();
});
