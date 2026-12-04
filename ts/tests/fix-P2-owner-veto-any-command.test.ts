import { expect, test } from "bun:test";
import { evaluateCommentsWithLlm } from "../src/agents/pr_assistant/merge-decision.ts";

// An owner objection must hold until the owner explicitly re-approves with /merge or /unhold.
const owner = (body: string) => ({ user: { login: "juninmd", type: "User" }, body, author_association: "OWNER" });

test("a later /review does not lift the owner's objection", async () => {
  const r = await evaluateCommentsWithLlm(null, [owner("não mergeia ainda, falta teste"), owner("/review")], () => true, "juninmd");
  expect(r.decision).toBe("blocked");
});
test("a later /merge or /unhold still lifts the objection", async () => {
  expect((await evaluateCommentsWithLlm(null, [owner("não mergeia"), owner("/merge")], () => true, "juninmd")).decision).toBe("merge");
  expect((await evaluateCommentsWithLlm(null, [owner("não mergeia"), owner("/unhold")], () => true, "juninmd")).decision).toBe("merge");
});
