import { expect, test } from "bun:test";
import { commitsBehind } from "../src/agents/pr_assistant/branch-staleness.ts";

const pr = (headRepo: string, baseRepo = "up/x"): any => ({
  number: 3, head: { sha: "a".repeat(40), ref: "feature-x", repo: { full_name: headRepo } },
  base: { ref: "main", repo: { full_name: baseRepo } },
});

test("staleness: a fork PR's head is compared as owner:branch so the upstream branch of the same name is not used", async () => {
  const args: any[] = [];
  const gh: any = { compare: async (...a: any[]) => { args.push(a); return { behind_by: 4 }; } };
  expect(await commitsBehind(gh, pr("fork/x"))).toBe(4);
  expect(args[0]).toEqual(["up/x", "main", "fork:feature-x"]);
});

test("staleness: a same-repo PR keeps the plain branch name", async () => {
  const args: any[] = [];
  const gh: any = { compare: async (...a: any[]) => { args.push(a); return { behind_by: 0 }; } };
  await commitsBehind(gh, pr("up/x"));
  expect(args[0]).toEqual(["up/x", "main", "feature-x"]);
});
