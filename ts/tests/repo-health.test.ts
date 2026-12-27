import { beforeEach, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { clearRepoHealthCache, problemsOf, repoHealth } from "../src/insight/repo-health.ts";
import { testSettings, tmp } from "./helpers.ts";

beforeEach(clearRepoHealthCache);
const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
const GOOD_README = `# Proj\n\n${"Uma descrição longa do projeto. ".repeat(6)}\n\n![b](https://img.shields.io/x.svg)\n\n## Instalação\ninstall\n\n## Uso\nuso\n\n## Configuração\nconfig\n\n## Licença\nMIT\n\n## Contribuindo\nok\n\n![shot](a.png)\n`;

test("problemsOf puts the merge blocker first and stays empty when healthy", () => {
  const ok = { repo: "o/r", agents_md: true, readme_score: 95, readme_missing: [], ci: "ok" as const, stale_prs: 0, open_prs: 0, blocked_jobs: 0 };
  expect(problemsOf(ok)).toEqual([]);
  const p = problemsOf({ ...ok, agents_md: false, readme_score: 40, stale_prs: 2 });
  expect(p[0]).toContain("AGENTS.md ausente");
  expect(p).toHaveLength(3);
  expect(problemsOf({ ...ok, agents_md: null, readme_score: null, ci: "unknown" })).toEqual([]);
});

test("repoHealth joins the signals per repo, ranks unhealthy first and caches", async () => {
  const dir = tmp();
  const s = await testSettings({ WEBHOOK_DATABASE_PATH: join(dir, "w.db"), GITHUB_OWNER: "me", REPOSITORY_ALLOWLIST_PATH: join(dir, "none.json") });
  let calls = 0;
  const gh: any = {
    getUserRepos: async () => [{ owner: { login: "me" }, full_name: "me/good", default_branch: "main" }, { owner: { login: "me" }, full_name: "me/bad", default_branch: "main" }, { owner: { login: "me" }, full_name: "me/old", archived: true }, { owner: { login: "other" }, full_name: "other/x" }],
    searchPrs: async () => [{ repository_url: "https://api.github.com/repos/me/bad", updated_at: hoursAgo(48), number: 1 }],
    pathExists: async (r: string) => { calls++; return r === "me/good"; },
    getReadme: async (r: string) => (r === "me/good" ? { path: "README.md", content: GOOD_README } : null),
    getWorkflowRuns: async (r: string) => [{ id: 1, workflow_id: 1, name: "Validate", event: "push", path: ".github/workflows/validate.yml", head_sha: "s", conclusion: r === "me/bad" ? "failure" : "success", created_at: hoursAgo(1) }],
    listContents: async () => [{ path: ".github/workflows/validate.yml" }], getWorkflows: async () => [{ id: 1, path: ".github/workflows/validate.yml", state: "active" }], getCheckRuns: async () => [],
  };
  const out = await repoHealth(s, gh);
  expect(out.map((r) => r.repo)).toEqual(["me/bad", "me/good"]);
  expect(out[0]).toMatchObject({ agents_md: false, readme_score: 0, ci: "failing", ci_failing: ["Validate"], stale_prs: 1, open_prs: 1 });
  expect(out[0]!.problems).toContain("CI com falha na branch principal: Validate");
  expect(out[1]!.problems).toEqual([]);
  await repoHealth(s, gh);
  expect(calls).toBe(2);
});

test("a failing lookup becomes unknown, not a false alarm", async () => {
  const dir = tmp();
  const s = await testSettings({ WEBHOOK_DATABASE_PATH: join(dir, "w.db"), GITHUB_OWNER: "me", REPOSITORY_ALLOWLIST_PATH: join(dir, "none.json") });
  const gh: any = {
    getUserRepos: async () => [{ owner: { login: "me" }, full_name: "me/r" }], searchPrs: async () => [],
    pathExists: async () => { throw new Error("rate"); }, getReadme: async () => { throw new Error("rate"); }, getWorkflowRuns: async () => { throw new Error("rate"); },
  };
  const [r] = await repoHealth(s, gh);
  expect(r).toMatchObject({ agents_md: null, readme_score: null, ci: "unknown", problems: [] });
});

const settings = (dir: string, allowlist = "none.json") => testSettings({ WEBHOOK_DATABASE_PATH: join(dir, "w.db"), GITHUB_OWNER: "me", REPOSITORY_ALLOWLIST_PATH: join(dir, allowlist) });
const portfolio = (repos: any[]) => {
  const calls = { files: 0, runs: 0 };
  const gh: any = {
    getUserRepos: async () => repos, searchPrs: async () => [], getRepo: async () => ({ default_branch: "main" }),
    pathExists: async () => { calls.files++; return true; }, getReadme: async () => { calls.files++; return { path: "README.md", content: GOOD_README }; },
    getWorkflowRuns: async () => { calls.runs++; return []; },
  };
  return { gh, calls };
};
const mine = (name: string, pushed_at = "2026-01-01T00:00:00Z", extra = {}) => ({ owner: { login: "me" }, full_name: `me/${name}`, default_branch: "main", pushed_at, ...extra });

test("every repository of a large portfolio is reported, not only the first 40 by name", async () => {
  const { gh } = portfolio(Array.from({ length: 117 }, (_, i) => mine(`r${String(i).padStart(3, "0")}`)));
  expect(await repoHealth(await settings(tmp()), gh)).toHaveLength(117);
});

test("an allowlisted repo is not repeated when GitHub uses capitals, and an archived one stays out", async () => {
  const dir = tmp();
  writeFileSync(join(dir, "allow.json"), JSON.stringify({ repositories: ["me/ApexSociety", "me/old", "me/extra"], users: [] }));
  const { gh } = portfolio([mine("ApexSociety"), mine("old", undefined, { archived: true })]);
  expect((await repoHealth(await settings(dir, "allow.json"), gh)).map((r) => r.repo)).toEqual(["me/ApexSociety", "me/extra"]);
});

test("a refresh reads AGENTS.md and README again only for repos that were pushed", async () => {
  const s = await settings(tmp()), repos = [mine("a"), mine("b")], { gh, calls } = portfolio(repos);
  const t = Date.now(), later = 6 * 60_000;
  await repoHealth(s, gh, t);
  expect(calls).toEqual({ files: 4, runs: 2 });
  await repoHealth(s, gh, t + later);
  expect(calls).toEqual({ files: 4, runs: 4 });
  repos[0]!.pushed_at = "2026-01-02T00:00:00Z";
  await repoHealth(s, gh, t + 2 * later);
  expect(calls).toEqual({ files: 6, runs: 6 });
});

test("a failed file lookup is tried again on the next refresh", async () => {
  const s = await settings(tmp()), { gh } = portfolio([mine("a")]);
  const real = gh.pathExists, t = Date.now();
  gh.pathExists = async () => { throw new Error("rate"); };
  expect((await repoHealth(s, gh, t))[0]!.agents_md).toBeNull();
  gh.pathExists = real;
  expect((await repoHealth(s, gh, t + 6 * 60_000))[0]!.agents_md).toBe(true);
});

test("concurrent requests on a cold cache share one sweep", async () => {
  const s = await settings(tmp()), { gh, calls } = portfolio([mine("a")]);
  await Promise.all([repoHealth(s, gh), repoHealth(s, gh)]);
  expect(calls).toEqual({ files: 2, runs: 1 });
});
