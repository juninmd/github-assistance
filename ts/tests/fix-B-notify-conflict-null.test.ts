import { expect, mock, test } from "bun:test";
import { notifyConflicts } from "../src/agents/pr_assistant/notifications.ts";

const pr = { number: 7, html_url: "https://github.com/o/r/pull/7", title: "t", head: { ref: "f" }, base: { ref: "main", repo: { full_name: "o/r" } }, user: { login: "u" } } as any;

test("conflict alert is still posted when the marker read fails", async () => {
  const gh = { getIssueComments: mock(async () => { throw new Error("502"); }), commentOnPr: mock(async () => {}) } as any;
  const tg = { sendMessage: mock(async () => {}) } as any;
  await notifyConflicts(gh, tg, pr);
  expect(gh.commentOnPr).toHaveBeenCalledTimes(1);
  expect(tg.sendMessage).toHaveBeenCalledTimes(1);
});

test("conflict alert is not repeated when the marker is already present", async () => {
  const gh = { getIssueComments: mock(async () => [{ body: "⚠️ **Conflitos de Merge Detectados**" }]), commentOnPr: mock(async () => {}) } as any;
  const tg = { sendMessage: mock(async () => {}) } as any;
  await notifyConflicts(gh, tg, pr);
  expect(gh.commentOnPr).toHaveBeenCalledTimes(0);
  expect(tg.sendMessage).toHaveBeenCalledTimes(0);
});
