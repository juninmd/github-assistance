import { expect, test } from "bun:test";
import { ciHealth } from "../src/insight/ci-health.ts";
import { paginateWith } from "../src/github/client-request.ts";
import { GithubClient } from "../src/github/client.ts";
import { problemsOf } from "../src/insight/repo-health.ts";

const HOUR = 3_600_000, DIR = ".github/workflows";
const BILLING = "The job was not started because an Actions budget is preventing further use.";
let seq = 0;
/** One completed run on the default branch, `h` hours ago. */
const run = (name: string, conclusion: string, h: number, over: Record<string, any> = {}) => {
  const id = ++seq;
  return { id, name, workflow_id: name, event: "push", path: `${DIR}/${name}.yml`, head_sha: `sha${id}`, check_suite_id: id, conclusion, created_at: new Date(Date.now() - h * HOUR).toISOString(), ...over };
};
function gh(runs: any[], o: { files?: string[]; states?: Record<string, string>; refused?: number[] } = {}) {
  const calls: Record<string, number> = {}, asked: any[] = [], names = [...new Set(runs.map((r) => r.name))];
  const hit = <T>(name: string, value: T) => { calls[name] = (calls[name] ?? 0) + 1; return value; };
  const client: any = {
    getWorkflowRuns: async (_r: string, q: any) => { asked.push(q); return hit(q.workflow ? "one" : "runs", runs.filter((r) => !q.workflow || r.workflow_id === q.workflow).slice(0, q.limit)); },
    listContents: async () => hit("files", (o.files ?? names).map((n) => ({ path: `${DIR}/${n}.yml` }))),
    getWorkflows: async () => hit("workflows", names.map((n) => ({ id: n, path: runs.find((r) => r.name === n).path, state: o.states?.[n] ?? "active" }))),
    getCheckRuns: async (_r: string, sha: string) => hit("checks", runs.filter((r) => r.head_sha === sha).map((r) => ({ id: r.id, name: "job", conclusion: r.conclusion, check_suite: { id: r.check_suite_id }, output: { summary: null, annotations_count: 1 } }))),
    paginate: async (p: string) => hit("notes", [{ message: o.refused?.includes(Number(/check-runs\/(\d+)/.exec(p)?.[1])) ? BILLING : "Process completed with exit code 1." }]),
  };
  return { client, calls, asked };
}
const state = async (runs: any[], o = {}) => { const { state, failing } = await ciHealth(gh(runs, o).client, "o/r", "main"); return { state, failing }; };

test("a repository fixed an hour ago is healthy again, without waiting 24 h", async () => {
  expect(await state([run("Validate", "success", 1), run("Validate", "failure", 2)])).toEqual({ state: "ok", failing: [] });
});
test("a repository broken three days ago still shows, whatever the age of the run", async () => {
  expect(await state([run("Validate", "failure", 72), run("Validate", "success", 90)])).toEqual({ state: "failing", failing: ["Validate"] });
});
test("each workflow answers for itself: a green one does not hide a red one", async () => {
  expect(await state([run("Release", "success", 1), run("Validate", "success", 1), run("SAST", "timed_out", 2)])).toEqual({ state: "failing", failing: ["SAST"] });
});
test("cancelled and skipped runs leave the previous verdict in place, in both directions", async () => {
  expect((await state([run("Validate", "cancelled", 1), run("Validate", "failure", 2)])).state).toBe("failing");
  expect((await state([run("Validate", "skipped", 1), run("Validate", "success", 2)])).state).toBe("ok");
  expect((await state([run("Validate", "cancelled", 1)])).state).toBe("unknown");
});
test("only the default branch counts: PR runs, also from a fork branch with the same name, are left out", async () => {
  const { client, asked } = gh([run("Validate", "failure", 1, { event: "pull_request" }), run("Validate", "success", 5)]);
  expect((await ciHealth(client, "o/r", "main")).state).toBe("ok");
  expect(asked).toEqual([{ status: "completed", branch: "main", limit: 100 }]);
});
test("a deleted or disabled workflow and Dependabot's own jobs cannot stay red forever", async () => {
  const old = [run("Validate", "success", 1), run("docker-build", "failure", 900)];
  expect((await state(old, { files: ["Validate"] })).state).toBe("ok");
  expect((await state(old, { states: { "docker-build": "disabled_manually" } })).state).toBe("ok");
  expect((await state([run("npm in /", "failure", 1, { event: "dynamic", path: "dynamic/dependabot/dependabot-updates" })])).state).toBe("none");
});
test("a run that billing refused to start is not a broken CI: the run before it decides", async () => {
  const refused = run("Validate", "failure", 1);
  expect((await state([refused, run("Validate", "success", 9)], { refused: [refused.id] })).state).toBe("ok");
  expect((await state([refused, run("Validate", "failure", 9)], { refused: [refused.id] })).state).toBe("failing");
  expect((await state([refused], { refused: [refused.id] })).state).toBe("unknown");
});
test("a healthy repository costs one call; lookups for refused runs are capped", async () => {
  const ok = gh([run("Validate", "success", 1), run("SAST", "success", 1)]);
  await ciHealth(ok.client, "o/r", "main");
  expect(ok.calls).toEqual({ runs: 1 });
  const runs = Array.from({ length: 30 }, (_, i) => run("Validate", "failure", i));
  const bad = gh(runs, { refused: runs.map((r) => r.id) });
  expect((await ciHealth(bad.client, "o/r", "main")).state).toBe("unknown");
  expect(bad.calls).toEqual({ runs: 1, files: 1, workflows: 1, checks: 3, notes: 3 });
});
test("a workflow pushed out of the page by a chatty one is still judged", async () => {
  const noise = Array.from({ length: 120 }, (_, i) => run("Comments", "success", i / 100, { event: "issue_comment" }));
  const { client, calls } = gh([...noise, run("Validate", "failure", 72)]);
  expect(await ciHealth(client, "o/r", "main")).toMatchObject({ state: "failing", failing: ["Validate"], runs: [{ workflow_id: "Validate" }] });
  expect(calls).toMatchObject({ runs: 1, one: 1 });
  expect((await state([...noise, run("Validate", "success", 72)])).state).toBe("ok");
  const cancelled = (n: number) => Array.from({ length: n }, (_, i) => run("Validate", "cancelled", 50 + i));
  expect((await state([...noise, ...cancelled(8), run("Validate", "failure", 72)])).state).toBe("failing");
  expect((await state([...noise, ...cancelled(20), run("Validate", "failure", 72)])).state).toBe("unknown");
  expect((await state([...noise, run("CodeQL", "failure", 72, { event: "dynamic", path: "dynamic/github-code-scanning/codeql" })])).failing).toEqual(["CodeQL"]);
});
test("a lookup that fails is never a guess: the caller gets the error and shows unknown", async () => {
  const refused = run("Validate", "failure", 1);
  for (const broken of ["getCheckRuns", "paginate", "listContents", "getWorkflows"]) {
    const { client } = gh([refused, run("Validate", "success", 9)], { refused: [refused.id] });
    client[broken] = async () => { throw new Error("403"); };
    await expect(ciHealth(client, "o/r", "main")).rejects.toThrow("403");
  }
});
test("a workflow billing kept from running leaves the repository unverified, not healthy", async () => {
  const refused = [1, 2, 3].map((h) => run("Validate", "failure", h)), o = { refused: refused.map((r) => r.id) };
  expect((await state([...refused, run("Validate", "failure", 9), run("Labeler", "success", 1)], o)).state).toBe("unknown");
});
test("workflows of the same push share one check-run lookup", async () => {
  const same = { head_sha: "abc" }, { client, calls } = gh([run("A", "failure", 1, same), run("B", "failure", 1, same), run("C", "failure", 1, same)]);
  expect((await ciHealth(client, "o/r", "main")).failing).toEqual(["A", "B", "C"]);
  expect(calls.checks).toBe(1);
});
test("no runs at all is none, and the problem names at most three workflows", async () => {
  expect(await state([])).toEqual({ state: "none", failing: [] });
  const base = { repo: "o/r", agents_md: true, readme_score: 95, readme_missing: [], ci: "failing" as const, stale_prs: 0, open_prs: 0, blocked_jobs: 0 };
  expect(problemsOf({ ...base, ci_failing: ["A", "B", "C", "D"] })).toEqual(["CI com falha na branch principal: A, B, C e mais 1"]);
  expect(problemsOf(base)).toEqual(["CI com falha na branch principal"]);
});
test("the client asks GitHub for the branch, escaped", async () => {
  const c = new GithubClient("t", null), urls: string[] = [];
  c.paginate = (async (p: string) => { urls.push(p); return []; }) as any;
  await c.getWorkflowRuns("o/r", { status: "completed", branch: "release/1&x", limit: 100 });
  await c.getWorkflowRuns("o/r");
  await c.getWorkflowRuns("o/r", { workflow: 7 });
  expect(urls).toEqual(["/repos/o/r/actions/runs?status=completed&branch=release%2F1%26x", "/repos/o/r/actions/runs", "/repos/o/r/actions/workflows/7/runs"]);
});
test("a short list asks for a short page; a long one still pages by 100", async () => {
  const urls: string[] = [], request: any = async (_m: string, p: string) => { urls.push(p); return Response.json({ items: [1] }); };
  for (const limit of [5, 100, 250, undefined]) await paginateWith(request, "/x?a=1", { key: "items", limit });
  expect(urls).toEqual(["/x?a=1&per_page=5", ...Array(3).fill("/x?a=1&per_page=100")]);
});
