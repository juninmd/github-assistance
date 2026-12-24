import { expect, test } from "bun:test";
import { join } from "node:path";
import { classifyError, normalizeError, redactError, type ErrorCategory } from "../src/insight/triage-errors.ts";
import { buildTriage, triageStore, type TriageJob } from "../src/insight/triage.ts";
import { formatAge, formatTriage } from "../src/insight/triage-format.ts";
import { newStore, tmp } from "./helpers.ts";

const job = (over: Partial<TriageJob> = {}): TriageJob => ({
  kind: "pr", key: "o/r#1", repo: "o/r", status: "blocked", attempts: 3, max_attempts: 3,
  last_error: "GitHub API 502 Bad Gateway while fetching check runs", updated_at: 1_000, ...over,
});

test("normalizeError groups variable data and redacts credentials", () => {
  const a = "GitHub API 502 Bad Gateway at https://api.github.com/repos/o/r/pulls/1?sha=abc1234def5678 for /tmp/clone-abc/repo";
  const b = "GitHub API 503 Bad Gateway at https://api.github.com/repos/o/r/pulls/99?sha=deadbeef00112233 for /var/work/123";
  expect(normalizeError(a)).toBe(normalizeError(b));
  expect(normalizeError(a)).toContain("<url>");
  expect(normalizeError(a)).toContain("<path>");
  expect(normalizeError(a)).toContain("N Bad Gateway");
  expect(normalizeError("commit deadbeef00112233 failed for /tmp/clone-abc/repo")).toContain("<sha>");
  // Build fake credentials at runtime so secret scanners never flag the fixture literal.
  const bearer = ["super", "secret", "token", "123456"].join("");
  const pat = ["ghp_", "abcdefghijklmnopqrstuvwxyz0123456789"].join("");
  const sample = ["abc", "def", "123", "4567890"].join("");
  for (const raw of [
    `Authorization: Bearer ${bearer}`,
    `push failed with ${pat}`,
    `api_key${"="}${sample}`,
  ]) {
    const out = redactError(raw);
    expect(out).toContain("REDACTED");
    expect(out).not.toContain("supersecrettoken");
    expect(out).not.toContain(pat);
    expect(out).not.toContain(sample);
  }
  expect(normalizeError("")).toBe("(sem mensagem de erro)");
});

test("classifyError maps causes and recommended action categories", () => {
  const cases: [string, ErrorCategory][] = [
    ["recent account payments have failed; spending limit needs to be increased", "billing"],
    ["API rate limit exceeded", "rate_limit"],
    ["403 Forbidden: bad credentials", "auth"],
    ["gitleaks found secret in commit", "security"],
    ["merge_conflicts: branch cannot be updated against base", "conflict"],
    ["AGENTS.md ausente no repositório", "policy"],
    ["Command timed out after 1800s", "timeout"],
    ["GitHub API 502 Bad Gateway", "transient"],
    ["lease expired", "transient"],
    ["opencode returned exit code 1", "ai"],
    ["tests failed: 2 failing", "checks"],
    ["unexpected mystery", "other"],
  ];
  for (const [text, expected] of cases) expect(classifyError(text)).toBe(expected);
});

test("buildTriage clusters by signature, sorts by count/age and computes rates", () => {
  const now = 1_000 + 10 * 3600;
  const blocked = [
    job({ key: "o/a#1", repo: "o/a", updated_at: now - 2 * 3600 }),
    job({ key: "o/b#2", repo: "o/b", last_error: "GitHub API 503 Bad Gateway while fetching check runs", updated_at: now - 8 * 3600 }),
    job({ repo: null, kind: "issue", last_error: "AGENTS.md ausente", updated_at: now - 30 * 3600 }),
    job({ repo: "o/a", last_error: null, updated_at: now - 1 * 3600 }),
  ];
  const r = buildTriage(blocked, 20, { now, hours: 48 });
  expect(r.total_jobs).toBe(20);
  expect(r.blocked_jobs).toBe(4);
  expect(r.blocked_rate).toBe(0.2);
  expect(r.window_hours).toBe(48);
  expect(r.oldest_blocked_hours).toBe(30);
  expect(r.clusters.map((c) => [c.count, c.category, c.oldest_hours])).toEqual([
    [2, "transient", 8], [1, "policy", 30], [1, "other", 1],
  ]);
  expect(r.clusters[0]!.repos).toEqual(["o/a", "o/b"]);
  expect(r.clusters[1]!.repos).toEqual([]);
  expect(r.clusters[0]!.retryable).toBe(true);
  expect(r.clusters[1]!.action).toContain("AGENTS.md");
  const empty = buildTriage([], 0, { now });
  expect(empty.blocked_rate).toBe(0);
  expect(empty.clusters).toEqual([]);
});

test("triageStore reads the durable queue and honors --hours", () => {
  const dir = tmp(), store = newStore(dir, "queue.db"), now = 10_000;
  const seed = (key: string, error: string | null, at: number, status = "blocked") => {
    const [id] = store.enqueue("pr", key, {}, { now: at, repo: key.split("#")[0]! });
    store.claim(at, 1);
    store.complete(id, status, { error, now: at + 1 });
  };
  seed("o/old#1", "Command timed out after 1800s", now - 100 * 3600);
  seed("o/new#2", "GitHub API 502 Bad Gateway", now - 2 * 3600);
  seed("o/new#3", "GitHub API 502 Bad Gateway", now - 1 * 3600);
  seed("o/new#4", null, now - 3 * 3600, "succeeded");
  const all = triageStore(store.path, { now });
  expect([all.total_jobs, all.blocked_jobs, all.clusters.length]).toEqual([4, 3, 2]);
  expect(all.clusters[0]!.count).toBe(2);
  const day = triageStore(store.path, { now, hours: 24 });
  expect([day.total_jobs, day.blocked_jobs, day.window_hours]).toEqual([3, 2, 24]);
  expect(day.clusters.map((c) => c.category)).toEqual(["transient"]);
});

test("formatTriage prints an actionable report and formatAge handles boundaries", () => {
  expect([formatAge(0), formatAge(0.9), formatAge(5), formatAge(24), formatAge(30)]).toEqual(["<1h", "<1h", "5h", "1d", "1d 6h"]);
  const r = buildTriage([job({ updated_at: 1_000 - 7_200 })], 5, { now: 1_000, hours: 12 });
  const text = formatTriage(r);
  expect(text).toContain("DIAGNÓSTICO DA FILA");
  expect(text).toContain("Bloqueados: 1 (20.0%)");
  expect(text).toContain("1x Transitória");
  expect(text).toContain("Ação: Falha temporária");
  expect(text).toContain("(reprocessável)");
  expect(formatTriage(buildTriage([], 3, { now: 1_000 }))).toContain("Fila saudável");
});

test("queue triage CLI supports --json, text and rejects invalid --hours", () => {
  const dir = tmp(), store = newStore(dir, "queue.db"), now = Date.now() / 1000;
  for (let i = 0; i < 2; i++) {
    const [id] = store.enqueue("pr", `o/r#${i + 1}`, {}, { now, repo: "o/r" });
    store.claim(now, 1);
    store.complete(id, "blocked", { error: `AGENTS.md ausente (tentativa ${i + 1})`, now });
  }
  const cwd = join(import.meta.dir, "..");
  const env = { ...process.env, GITHUB_TOKEN: "t", FEATURES_FILE: "/nonexistent.toml", WEBHOOK_DATABASE_PATH: store.path, LOG_LEVEL: "ERROR" };
  const json = Bun.spawnSync(["bun", "src/cli/queue.ts", "triage", "--json"], { cwd, env });
  expect(json.exitCode).toBe(0);
  const report = JSON.parse(json.stdout.toString());
  expect(report.blocked_jobs).toBe(2);
  expect(report.clusters[0].category).toBe("policy");
  expect(report.clusters[0].count).toBe(2);
  const text = Bun.spawnSync(["bun", "src/cli/queue.ts", "triage", "--hours=1"], { cwd, env });
  expect(text.exitCode).toBe(0);
  expect(text.stdout.toString()).toContain("DIAGNÓSTICO DA FILA");
  for (const bad of ["0", "-1", "abc", ""]) {
    const r = Bun.spawnSync(["bun", "src/cli/queue.ts", "triage", `--hours=${bad}`], { cwd, env });
    expect(r.exitCode).toBe(2);
    expect(r.stderr.toString()).toContain("--hours");
  }
});
