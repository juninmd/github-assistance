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
