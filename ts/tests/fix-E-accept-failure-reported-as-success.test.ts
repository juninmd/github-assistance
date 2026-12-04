import { expect, test } from "bun:test";
import { acceptReviewSuggestions } from "../src/github/review-suggestions.ts";

const pr: any = { number: 7, base: { repo: { full_name: "o/r" } }, head: { repo: { full_name: "o/r" }, ref: "feat", sha: "abc" } };
const comment = { user: { login: "bot[bot]" }, path: "f.ts", line: 2, body: "```suggestion\nX\n```" };
const fakeGh = (updateFile: () => Promise<unknown>) => ({
  getReviewComments: async () => [comment],
  getContents: async () => ({ path: "f.ts", sha: "s1", content: "l1\nl2\nl3\n" }),
  updateFile,
}) as any;

test("a failed commit is reported as failure, not as a successful no-op", async () => {
  const conflict = () => Promise.reject(Object.assign(new Error("409 conflict"), { status: 409 }));
  const [ok, msg, applied] = await acceptReviewSuggestions(fakeGh(conflict), pr, ["bot"]);
  expect(ok).toBe(false);
  expect(msg).toContain("f.ts");
  expect(applied).toBe(0);
});

test("a successful commit still reports the applied count", async () => {
  const [ok, msg, applied] = await acceptReviewSuggestions(fakeGh(async () => ({})), pr, ["bot"]);
  expect([ok, msg, applied]).toEqual([true, "Applied 1 suggestion(s)", 1]);
});
