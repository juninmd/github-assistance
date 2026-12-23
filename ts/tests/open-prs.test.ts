import { expect, test } from "bun:test";
import { join } from "node:path";
import { groupFor, openPrBoard } from "../src/insight/open-prs.ts";
import { newStore, testSettings, tmp } from "./helpers.ts";

const item = (n: number, extra: any = {}) => ({ number: n, title: `t${n}`, html_url: `u${n}`, repository_url: "https://api.github.com/repos/juninmd/gign", labels: [], updated_at: "2026-12-14T00:00:00Z", ...extra });

test("a hold label wins over everything, a failed job is blocked, drafts wait for the owner", () => {
  expect(groupFor({ labels: [{ name: "do-not-merge" }], draft: true }, { status: "blocked", decision: null, last_error: "x", updated_at: 0 })).toBe("hold");
  expect(groupFor({}, { status: "failed", decision: null, last_error: "x", updated_at: 0 })).toBe("blocked");
  expect(groupFor({ draft: true }, undefined)).toBe("draft");
  expect(groupFor({}, { status: "running", decision: null, last_error: null, updated_at: 0 })).toBe("running");
  expect(groupFor({}, undefined)).toBe("waiting");
});

test("the board joins one GitHub search with the queue and respects the limit", async () => {
  const dir = tmp();
  const s = await testSettings({ WEBHOOK_DATABASE_PATH: join(dir, "w.db") });
  const store = newStore(dir, "w.db");
  store.enqueue("pr", "juninmd/gign#2", {}, { repo: "juninmd/gign" });
  const gh: any = { searchPrs: async (q: string) => { expect(q).toContain("is:open"); return [item(1), item(2), item(3)]; } };
  const board = await openPrBoard(s, 2, gh);
  expect(board.map((p) => p.pr_ref)).toEqual(["juninmd/gign#1", "juninmd/gign#2"]);
  expect(board[1]!.job?.status).toBe("pending");
  expect(board[1]!.group).toBe("running");
});

test("the board asks GitHub for the most recently updated PRs and stops at the board size", async () => {
  const dir = tmp();
  const s = await testSettings({ WEBHOOK_DATABASE_PATH: join(dir, "w.db") });
  newStore(dir, "w.db");
  let opts: any;
  const gh: any = { searchPrs: async (_q: string, o: any) => { opts = o; return [item(1)]; } };
  await openPrBoard(s, 50, gh);
  expect(opts).toEqual({ sort: "updated", order: "desc", limit: 50 });
});

test("searchPrs sends sort and order and does not page past the limit", async () => {
  const realFetch = globalThis.fetch;
  const urls: string[] = [];
  globalThis.fetch = (async (u: any) => {
    urls.push(String(u));
    const next = urls.length < 3 ? `<https://api.github.com/search/issues?q=x&page=${urls.length + 1}>; rel="next"` : "";
    return new Response(JSON.stringify({ items: Array.from({ length: 100 }, (_, i) => ({ number: i })) }), { status: 200, headers: { "content-type": "application/json", link: next } });
  }) as any;
  try {
    const { GithubClient } = await import("../src/github/client.ts");
    const items = await new GithubClient("tok", null).searchPrs("is:pr is:open", { sort: "updated", order: "desc", limit: 50 });
    expect(items.length).toBe(50);
    expect(urls.length).toBe(1);
    const u = new URL(urls[0]!);
    expect(u.searchParams.get("sort")).toBe("updated");
    expect(u.searchParams.get("order")).toBe("desc");
  } finally { globalThis.fetch = realFetch; }
});
