import { beforeEach, expect, test } from "bun:test";
import { join } from "node:path";
import { ciState, clearRepoHealthCache, problemsOf, repoHealth } from "../src/insight/repo-health.ts";
import { testSettings, tmp } from "./helpers.ts";

beforeEach(clearRepoHealthCache);
const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
const GOOD_README = `# Proj\n\n${"Uma descrição longa do projeto. ".repeat(6)}\n\n![b](https://img.shields.io/x.svg)\n\n## Instalação\ninstall\n\n## Uso\nuso\n\n## Configuração\nconfig\n\n## Licença\nMIT\n\n## Contribuindo\nok\n\n![shot](a.png)\n`;

test("ciState: failure only counts inside 24 h, no runs means none", () => {
  expect(ciState([])).toBe("none");
  expect(ciState([{ conclusion: "failure", created_at: hoursAgo(2) }])).toBe("failing");
  expect(ciState([{ conclusion: "failure", created_at: hoursAgo(30) }, { conclusion: "success", created_at: hoursAgo(1) }])).toBe("ok");
});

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
    getUserRepos: async () => [{ owner: { login: "me" }, full_name: "me/good" }, { owner: { login: "me" }, full_name: "me/bad" }, { owner: { login: "me" }, full_name: "me/old", archived: true }, { owner: { login: "other" }, full_name: "other/x" }],
    searchPrs: async () => [{ repository_url: "https://api.github.com/repos/me/bad", updated_at: hoursAgo(48), number: 1 }],
    pathExists: async (r: string) => { calls++; return r === "me/good"; },
    getReadme: async (r: string) => (r === "me/good" ? { path: "README.md", content: GOOD_README } : null),
    getWorkflowRuns: async (r: string) => (r === "me/bad" ? [{ conclusion: "failure", created_at: hoursAgo(1) }] : [{ conclusion: "success", created_at: hoursAgo(1) }]),
  };
  const out = await repoHealth(s, gh);
  expect(out.map((r) => r.repo)).toEqual(["me/bad", "me/good"]);
  expect(out[0]).toMatchObject({ agents_md: false, readme_score: 0, ci: "failing", stale_prs: 1, open_prs: 1 });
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
