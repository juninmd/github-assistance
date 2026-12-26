import { expect, test } from "bun:test";
import { ReviewRunner } from "../src/agents/pr_assistant/review-runner.ts";
import { mkVerdict } from "../src/agents/pr_assistant/review-verdict.ts";

const repo = "o/r";
const pr = (n: number, sha: string) => ({
  number: n, title: `PR ${n}`, body: "", additions: 2, deletions: 0, draft: false, labels: [],
  user: { login: "juninmd" }, head: { ref: "feat", sha, repo: { full_name: repo } }, base: { ref: "main", repo: { full_name: repo } },
}) as any;

function fakeGh(pulls: Map<number, any>) {
  const comments: string[] = [];
  const gh: any = {
    comments,
    getIssueComments: async () => [],
    commentOnPr: async (_pr: any, body: string) => { comments.push(body); },
    createStatus: async () => {}, setDraft: async () => {}, getLabels: async () => [], createLabel: async () => {},
    addLabelToPr: async () => [true, ""], removeLabel: async () => {},
    getFiles: async () => [{ filename: "a.ts", status: "modified", patch: "@@ -1 +1 @@\n+const a = 2;" }],
    getPull: async (_repo: string, n: number) => pulls.get(n),
  };
  return gh;
}

test("a model failure on one PR does not turn reviews off for later PRs in the run", async () => {
  const next = [1, 2, 3, 4].map((n) => pr(n, String(n).repeat(40)));
  const pulls = new Map(next.map((p) => [p.number, p]));
  const gh = fakeGh(pulls);
  const seen: number[] = [];
  const review = async (_gh: any, p: any) => {
    seen.push(p.number);
    return p.number < 4 ? null : mkVerdict({ verdict: "APPROVE", summary: "ok", model: "litellm/cloud/auto" });
  };
  const runner = new ReviewRunner({
    gh, log: () => {}, forRepository: () => ({}) as any, active: true,
    budget: 10, waitSeconds: 0, reviewers: ["juninmd"], review,
  });

  const outcomes: string[] = [];
  for (const p of next) outcomes.push(await runner.runOpencodeReview(p, []));

  expect(seen).toEqual([1, 2, 3, 4]);
  expect(outcomes[3]).toBe("approved");
  expect(gh.comments.some((b: string) => b.includes("<!-- opencode-review -->"))).toBe(true);
  expect(gh.comments.some((b: string) => b.includes("modelos indisponíveis nesta rodada"))).toBe(false);
});
