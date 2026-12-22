/** PRs that stayed blocked by mistake: a fixed draft never reviewed again, a superseded check, claims with no failure behind them. */
import { expect, test } from "bun:test";
import { PRAssistantAgent } from "../src/agents/pr_assistant/agent.ts";
import { checkPipelineStatus } from "../src/agents/pr_assistant/pipeline.ts";
import { applyGate } from "../src/agents/pr_assistant/review-gate.ts";
import { groundFindings } from "../src/agents/pr_assistant/review-grounding.ts";
import { verifyFindings } from "../src/agents/pr_assistant/review-verify.ts";
import { mkFinding, mkVerdict } from "../src/agents/pr_assistant/review-verdict.ts";

const NEW = "b".repeat(40), OLD = "a".repeat(40);
const mkPr = (labels: string[]): any => ({ number: 1, title: "t", state: "open", draft: true, labels: labels.map((name) => ({ name })), mergeable: true, mergeable_state: "clean",
  created_at: "2020-01-01T00:00:00Z", user: { login: "juninmd" }, head: { sha: NEW, ref: "f", repo: { full_name: "juninmd/r" } }, base: { ref: "main", repo: { full_name: "juninmd/r" } } });
const oldBlock = { user: { login: "juninmd-bot[bot]" }, created_at: "2026-01-01T00:00:00Z", body: `<!-- opencode-review -->\n**Veredito:** \`REQUEST_CHANGES\`\n<sub>SHA \`${OLD.slice(0, 8)}\`</sub>` };
function setup(pr: any, sha = NEW, o: { approve?: boolean; known?: string; draftFails?: boolean } = {}) {
  const calls: string[] = [];
  const reviewed: string[] = [];
  const gh: any = new Proxy({ setDraft: async () => { calls.push("ready"); if (o.draftFails) throw new Error("graphql"); }, mergePr: async () => { calls.push("merge"); return [true, ""]; },
    removeLabel: async (_: any, l: string) => { calls.push(`-${l}`); }, getIssueComments: async () => [{ ...oldBlock, body: oldBlock.body.replace(OLD.slice(0, 8), sha === NEW ? OLD.slice(0, 8) : NEW.slice(0, 8)).replace("REQUEST_CHANGES", o.known ?? "REQUEST_CHANGES") }], getCombinedStatus: async () => ({ statuses: [] }), getPull: async () => pr,
    getCheckRuns: async () => [{ name: "ci", status: "completed", conclusion: "success", output: {} }], getFiles: async () => [] }, { get: (t: any, k) => (k === "then" ? undefined : t[k] ?? (async () => [])) });
  const tg: any = { botToken: "", chatId: "", sendMessage: async () => true, sendPrNotification: async () => true };
  const a: any = new PRAssistantAgent({ githubClient: gh, telegram: tg, allowlist: {}, aiClient: { generate: async () => "" }, opencodeReviewActive: true } as any);
  a.reviewerList.push("juninmd-bot[bot]");
  a.reviews.o.review = async (_: any, p: any) => { reviewed.push(p.head.sha); if (o.approve) return mkVerdict({ verdict: "APPROVE", summary: "ok" }); return mkVerdict({ verdict: "REQUEST_CHANGES", summary: "s", findings: [mkFinding({ file: "a", severity: "error", issue: "x" })] }); };
  const results: any = { merged: [], pipeline_failures: [], skipped: [], blocked: [] };
  return { a, results, reviewed, calls };
}
test("a PR the gate turned into a draft is reviewed again after a new commit", async () => {
  const pr = mkPr(["review/critical"]), s = setup(pr);
  await s.a.processPr(pr, s.results);
  expect(s.reviewed).toEqual([NEW]);
});
test("the same commit is not reviewed twice, and the author's own draft is still left alone", async () => {
  const same = mkPr(["review/critical"]), s = setup(same, OLD);
  await s.a.processPr(same, s.results);
  expect(s.reviewed).toEqual([]); expect(s.results.skipped[0].reason).toBe("review_blocked");
  const own = mkPr([]), o = setup(own);
  await o.a.processPr(own, o.results);
  expect(o.reviewed).toEqual([]); expect(o.results.skipped[0].reason).toBe("draft_pr");
});
test("leaving draft waits for the checks that only run on ready PRs, instead of merging in the same round", async () => {
  for (const o of [{ approve: true }, { known: "APPROVE" }]) {
    const pr = mkPr(["review/critical"]), s = setup(pr, o.known ? OLD : NEW, o);
    await s.a.processPr(pr, s.results);
    expect(s.calls).toContain("ready"); expect(s.calls).toContain("-review/critical"); expect(s.calls).not.toContain("merge");
    expect(s.results.skipped[0]).toMatchObject({ reason: "checks_pending", retry_after: 120 });
  }
});
test("a failed un-draft keeps review/critical, so the next run tries again", async () => {
  for (const o of [{ approve: true, draftFails: true }, { known: "APPROVE", draftFails: true }]) {
    const pr = mkPr(["review/critical"]), s = setup(pr, o.known ? OLD : NEW, o);
    await s.a.processPr(pr, s.results);
    expect(s.calls).toContain("ready"); expect(s.calls).not.toContain("-review/critical"); expect(s.calls).not.toContain("merge");
  }
});
test("an approval that leaves draft updates the snapshot; a failed one does not", async () => {
  const pr = mkPr(["review/critical"]), gh: any = { createStatus: async () => ({}), setDraft: async () => {}, removeLabel: async () => {} };
  await applyGate(pr, gh, mkVerdict({ verdict: "APPROVE", summary: "ok" }), true, () => {});
  expect(pr.draft).toBe(false);
  const failing = mkPr(["review/critical"]);
  await applyGate(failing, { ...gh, setDraft: async () => { throw new Error("graphql"); } }, mkVerdict({ verdict: "APPROVE", summary: "ok" }), true, () => {});
  expect(failing.draft).toBe(true);
});

const run = (conclusion: string | null, at: string, o: any = {}) => ({ name: "scan", check_suite: { id: Number(at) }, status: conclusion ? "completed" : "in_progress", conclusion, started_at: `2026-12-22T02:07:${at}Z`, output: {}, ...o });
const wf = (over: Record<number, number> = {}) => [5, 40].map((id) => ({ check_suite_id: id, workflow_id: over[id] ?? 1 }));
const state = async (runs: any[], paginate: any = async () => wf()) => (await checkPipelineStatus({ getCombinedStatus: async () => ({ statuses: [] }), getCheckRuns: async () => runs, paginate } as any, mkPr([]))).state;
test("a cancelled check counts only while no newer run of the same workflow really ran", async () => {
  expect(await state([run("success", "40"), run("cancelled", "05")])).toBe("success");
  expect(await state([run("failure", "40"), run("cancelled", "05")])).toBe("failure");
  expect(await state([run(null, "40", { started_at: new Date().toISOString() }), run("cancelled", "05")])).toBe("pending");
  for (const c of ["skipped", "neutral", "cancelled"]) expect(await state([run(c, "40"), run("cancelled", "05")])).toBe("failure");
  expect(await state([run("cancelled", "40"), run("success", "05")])).toBe("failure"); // the newest run is the cancelled one
  expect(await state([run("success", "40", { name: "other" }), run("cancelled", "05")])).toBe("failure");
  // Two workflows may share a job name; a run missing from the workflow list stays a failure.
  expect(await state([run("success", "40"), run("cancelled", "05")], async () => wf({ 40: 2 }))).toBe("failure");
  expect(await state([run("success", "40"), run("cancelled", "05")], async () => [])).toBe("failure");
  // App without Actions: read (private repos): name and app decide, but a skipped replacement still proves nothing.
  const denied = async () => { throw new Error("403"); };
  expect(await state([run("success", "40"), run("cancelled", "05")], denied)).toBe("success");
  expect(await state([run("skipped", "40"), run("cancelled", "05")], denied)).toBe("failure");
});

const SECTIONS = { ".gitignore": "@@ -1 +1,2 @@\n node_modules\n+.env.local" };
const claim = (issue: string) => groundFindings([mkFinding({ file: ".gitignore", line: 2, severity: "error", evidence: ".env.local", issue })], SECTIONS, (p) => (p === ".gitignore" ? "node_modules\n.env.local\n" : null));
test("a claim that an existing file does not exist is dropped; other absences still count", () => {
  expect(claim(".gitignore não existe no repo - ausência crítica").findings).toEqual([]);
  expect(claim("O arquivo `.gitignore` não existe").findings).toEqual([]);
  for (const real of [".gitignore is missing the .env rule", ".gitignore não existe na imagem Docker: COPY não o inclui", ".gitignore não existe: o build falha"]) expect(claim(real).findings).toHaveLength(1);
  expect(claim("config/app.yml não existe, mas .gitignore o referencia").findings).toHaveLength(1);
  expect(claim(".gitignore não cobre .env").findings).toHaveLength(1);
});
test("a confirmed error blocks only with the input that makes it fail", async () => {
  const f = [mkFinding({ file: ".gitignore", line: 2, severity: "error", issue: "A" })];
  const ask = (scenario?: string) => verifyFindings("t", f, SECTIONS, async () => JSON.stringify({ results: [{ id: 1, status: "confirmed", severity: "error", reason: "r", scenario }] }));
  expect((await ask("lista vazia -> divide por zero e retorna NaN")).findings[0]!.severity).toBe("error");
  expect((await ask("n=0 -> NaN")).findings[0]!.severity).toBe("error");
  for (const s of [undefined, "", "-", "N/A", "nenhum."]) expect((await ask(s)).findings[0]!.severity).toBe("warn");
});
