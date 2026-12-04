import { expect, mock, test } from "bun:test";
import { notifyMergeFailed } from "../src/agents/pr_assistant/notifications.ts";

const pr = { number: 9, html_url: "https://github.com/o/r/pull/9", title: "t", head: { ref: "f" }, base: { ref: "main", repo: { full_name: "o/r" } }, user: { login: "u" } } as any;

test("merge failure is still reported when the marker read fails", async () => {
  const gh = { getIssueComments: mock(async () => { throw new Error("502"); }), commentOnPr: mock(async () => {}) } as any;
  const tg = { sendMessage: mock(async () => {}) } as any;
  await notifyMergeFailed(gh, tg, pr, "boom");
  expect(gh.commentOnPr).toHaveBeenCalledTimes(1);
  expect(tg.sendMessage).toHaveBeenCalledTimes(1);
});

test("merge failure is not repeated when the marker is already present", async () => {
  const gh = { getIssueComments: mock(async () => [{ body: "<!-- merge-failed -->" }]), commentOnPr: mock(async () => {}) } as any;
  const tg = { sendMessage: mock(async () => {}) } as any;
  await notifyMergeFailed(gh, tg, pr, "boom");
  expect(gh.commentOnPr).toHaveBeenCalledTimes(0);
  expect(tg.sendMessage).toHaveBeenCalledTimes(0);
});
