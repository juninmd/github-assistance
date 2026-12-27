import { expect, test } from "bun:test";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { buildHealthReport, formatHealthReport, parseHealthSnapshot } from "../src/insight/repo-health-report.ts";
import type { RepoHealth } from "../src/insight/repo-health.ts";
import { tmp } from "./helpers.ts";

const base = (repo: string, over: Partial<RepoHealth> = {}): RepoHealth => ({
  repo, agents_md: true, readme_score: 95, readme_missing: [], ci: "ok", stale_prs: 0, open_prs: 0, blocked_jobs: 0, problems: [], ...over,
});
const unhealthy: RepoHealth = base("me/bad", {
  agents_md: false, readme_score: 40, ci: "failing", stale_prs: 2, blocked_jobs: 1,
  problems: [
    "AGENTS.md ausente: o bot não aprova nem mescla PRs aqui",
    "README com nota 40/100 (mínimo 70)",
    "CI com falha na branch principal",
    "1 PR(s) bloqueados na fila",
    "2 PR(s) sem atualização há mais de 24 h",
  ],
});

test("buildHealthReport ranks unhealthy repos first and summarizes priorities", () => {
  const now = Date.parse("2026-12-24T12:00:00Z");
  const report = buildHealthReport([base("me/good"), unhealthy], now);
  expect(report.generated_at).toBe("2026-12-24T12:00:00.000Z");
  expect(report).toMatchObject({ total: 2, healthy: 1, unhealthy: 1, problems_total: 5 });
  expect(report.repos.map((r) => r.repo)).toEqual(["me/bad", "me/good"]);
  expect(report.priorities).toEqual([
    { code: "agents_md", label: "AGENTS.md ausente", repos: 1 },
    { code: "readme", label: "README abaixo da nota mínima", repos: 1 },
    { code: "ci", label: "CI com falha na branch principal", repos: 1 },
    { code: "blocked_jobs", label: "PRs bloqueados na fila", repos: 1 },
    { code: "stale_prs", label: "PRs sem atualização há mais de 24 h", repos: 1 },
  ]);
});

test("formatHealthReport is readable for empty, healthy and unhealthy portfolios", () => {
  expect(formatHealthReport(buildHealthReport([]))).toContain("Nenhum repositório encontrado.");
  const text = formatHealthReport(buildHealthReport([base("me/good"), unhealthy]));
  expect(text).toContain("SAÚDE DO PORTFÓLIO — 2 repositório(s)");
  expect(text).toContain("Saudáveis: 1 | Com problemas: 1 | Problemas: 5");
  expect(text).toContain("Prioridades:");
  expect(text).toContain("1. me/bad — 5 problema(s)");
  expect(text).toContain("2. me/good — saudável");
  expect(text).toContain("• AGENTS.md ausente");
  expect(formatHealthReport(buildHealthReport([base("me/good")]))).not.toContain("Prioridades:");
});

test("parseHealthSnapshot accepts report output and recomputes problems from fields", () => {
  const roundTrip = parseHealthSnapshot(JSON.stringify(buildHealthReport([unhealthy])));
  expect(roundTrip).toHaveLength(1);
  expect(roundTrip[0]!.repo).toBe("me/bad");
  expect(roundTrip[0]!.problems).toHaveLength(5);

  const array = parseHealthSnapshot(JSON.stringify([{ ...base("me/x"), problems: ["mentira"], agents_md: false }]));
  expect(array[0]!.problems).toEqual(["AGENTS.md ausente: o bot não aprova nem mescla PRs aqui"]);

  const bad = [
    "not json", "{}", "42", "[null]",
    JSON.stringify([{ ...base("me/x"), ci: "weird" }]),
    JSON.stringify([{ ...base("me/x"), stale_prs: -1 }]),
    JSON.stringify([{ ...base("me/x"), agents_md: "yes" }]),
    JSON.stringify([{ ...base("me/x"), repo: " " }]),
    JSON.stringify([{ ...base("me/x"), readme_missing: [1] }]),
  ];
  for (const raw of bad) expect(() => parseHealthSnapshot(raw)).toThrow();
});

test("pr-insight health renders snapshots, supports --json and --strict", () => {
  const dir = tmp(), snapshot = join(dir, "health.json");
  writeFileSync(snapshot, JSON.stringify(buildHealthReport([base("me/good"), unhealthy])));
  const cwd = join(import.meta.dir, "..");
  const env = { ...process.env, LOG_LEVEL: "ERROR" };
  const run = (...args: string[]) => Bun.spawnSync(["bun", "src/cli/insight.ts", "health", ...args], { cwd, env });

  const text = run("--input", snapshot);
  expect(text.exitCode).toBe(0);
  expect(text.stdout.toString()).toContain("1. me/bad — 5 problema(s)");

  const json = run("--input", snapshot, "--json");
  expect(json.exitCode).toBe(0);
  expect(JSON.parse(json.stdout.toString()).unhealthy).toBe(1);

  const strict = run("--input", snapshot, "--strict");
  expect(strict.exitCode).toBe(1);

  const healthy = join(dir, "healthy.json");
  writeFileSync(healthy, JSON.stringify([base("me/good")]));
  expect(run("--input", healthy, "--strict").exitCode).toBe(0);

  const invalid = join(dir, "invalid.json");
  writeFileSync(invalid, "{}");
  const rejected = run("--input", invalid);
  expect(rejected.exitCode).toBe(2);
  expect(rejected.stderr.toString()).toContain("Invalid snapshot");
});

test("a workflow name in a snapshot cannot forge lines of the report", () => {
  const [r] = parseHealthSnapshot(JSON.stringify([base("me/x", { ci: "failing", ci_failing: ["A\n  2. me/fake: saudável"] })]));
  expect(formatHealthReport(buildHealthReport([r!])).split("\n").filter((l) => l.includes("me/fake"))).toEqual(["     • CI com falha na branch principal: A  2. me/fake: saudável"]);
});
