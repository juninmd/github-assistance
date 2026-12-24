import { expect, test } from "bun:test";
import { join } from "node:path";
import { MergeDecisions } from "../src/insight/decisions.ts";
import { buildDecisionsReport, formatDecisionsReport } from "../src/insight/decisions-report.ts";
import { tmp } from "./helpers.ts";

const HOUR = 3_600_000;

test("decisions report counts, filters by kind, hours and limit", () => {
  const store = new MergeDecisions(":memory:"), now = 1_800_000_000_000;
  try {
    store.record("merged", { prRef: "o/r#1", sha: "abcdef1234567", reason: "checks verdes" }, now - 2 * HOUR);
    store.record("waived", { prRef: "o/r#2", sha: "1234567abcdef", reason: "modelo indisponível" }, now - 1 * HOUR);
    store.record("billing_blocked", { prRef: "o/r#3", reason: "billing" }, now - 30 * HOUR);

    const day = buildDecisionsReport(store, { hours: 24, now });
    expect(day.total).toBe(2);
    expect(day.counts).toEqual({ merged: 1, waived: 1, billing_blocked: 0 });
    expect(day.decisions.map((d) => d.pr_ref)).toEqual(["o/r#2", "o/r#1"]);
    expect(day.kind).toBeNull();

    const waived = buildDecisionsReport(store, { hours: 24, kind: "waived", now });
    expect(waived.total).toBe(2);
    expect(waived.decisions.map((d) => d.pr_ref)).toEqual(["o/r#2"]);

    const twoDays = buildDecisionsReport(store, { hours: 48, now });
    expect(twoDays.total).toBe(3);
    expect(twoDays.decisions).toHaveLength(3);

    const one = buildDecisionsReport(store, { hours: 48, limit: 1, now });
    expect(one.decisions.map((d) => d.pr_ref)).toEqual(["o/r#2"]);
  } finally { store.close(); }
});

test("formatDecisionsReport is readable, sanitizes reasons and handles empty windows", () => {
  const store = new MergeDecisions(":memory:"), now = 1_800_000_000_000;
  try {
    store.record("waived", { prRef: "o/r#7", sha: "deadbeefcafe", reason: "linha1\nlinha2\tfim" }, now - HOUR);
    const text = formatDecisionsReport(buildDecisionsReport(store, { hours: 24, now }));
    expect(text).toContain("DECISÕES DE MERGE");
    expect(text).toContain("Total: 1 | Mergeadas: 0 | Revisão dispensada: 1 | Billing: 0");
    expect(text).toContain("[revisão dispensada]  o/r#7  sha=deadbee");
    expect(text).toContain("Motivo: linha1 linha2 fim");

    const filtered = formatDecisionsReport(buildDecisionsReport(store, { hours: 24, kind: "waived", now }));
    expect(filtered).toContain("Filtro: revisão dispensada (1 de 1)");

    const empty = formatDecisionsReport(buildDecisionsReport(store, { hours: 1, now: now + 5 * HOUR }));
    expect(empty).toContain("Nenhuma decisão registrada na janela.");

    const emptyKind = formatDecisionsReport(buildDecisionsReport(store, { hours: 1, kind: "merged", now: now + 5 * HOUR }));
    expect(emptyKind).toContain("Nenhuma decisão de mergeadas na janela.");
  } finally { store.close(); }
});

test("pr-insight decisions CLI supports text, --json, filters and rejects invalid flags", () => {
  const dir = tmp(), now = Date.now();
  const seed = new MergeDecisions(join(dir, "merge-decisions.db"));
  try {
    seed.record("merged", { prRef: "o/r#1", sha: "aaaaaaa1111111", reason: "ok" }, now - 2 * HOUR);
    seed.record("waived", { prRef: "o/r#2", sha: "bbbbbbb2222222", reason: "sem modelo" }, now - 30 * 60_000);
  } finally { seed.close(); }
  const cwd = join(import.meta.dir, "..");
  const env = { ...process.env, WEBHOOK_DATABASE_PATH: join(dir, "webhooks.db"), LOG_LEVEL: "ERROR" };

  const json = Bun.spawnSync(["bun", "src/cli/insight.ts", "decisions", "--json"], { cwd, env });
  expect(json.exitCode).toBe(0);
  const report = JSON.parse(json.stdout.toString());
  expect(report.total).toBe(2);
  expect(report.counts.waived).toBe(1);

  const waived = Bun.spawnSync(["bun", "src/cli/insight.ts", "decisions", "--kind=waived"], { cwd, env });
  expect(waived.exitCode).toBe(0);
  expect(waived.stdout.toString()).toContain("[revisão dispensada]  o/r#2");
  expect(waived.stdout.toString()).not.toContain("o/r#1");

  const hour = Bun.spawnSync(["bun", "src/cli/insight.ts", "decisions", "--hours=1", "--json"], { cwd, env });
  expect(JSON.parse(hour.stdout.toString()).total).toBe(1);

  for (const args of [["--kind=nope"], ["--hours=0"], ["--hours=abc"], ["--hours=9999"], ["--limit=500"], ["--limit=0"]]) {
    const r = Bun.spawnSync(["bun", "src/cli/insight.ts", "decisions", ...args], { cwd, env });
    expect(r.exitCode).toBe(2);
  }
});
