import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildAllowlistEntries, buildAllowlistToml, removeSecretFromHistory, verifyPushedRefs } from "../src/agents/secret_remover/git-utils.ts";
import { sanitizeFindings } from "../src/agents/security_scanner/scanner.ts";
import { fakeExecutable, prependPath, restorePathEnv, tmp } from "./helpers.ts";

const git = (cwd: string, args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe" }).toString();

// #183: fingerprint por ocorrência, dedupe e nada de allowlist por caminho solto.
test("buildAllowlistEntries: fingerprints per occurrence, deduped, unscoped skipped", () => {
  const findings = [
    { rule_id: "generic-api-key", file: "app/config.py", line: 10, full_commit: "aaaa1111" },
    { rule_id: "generic-api-key", file: "app/config.py", line: 20, full_commit: "bbbb2222" },
    { rule_id: "generic-api-key", file: "app/config.py", line: 10, full_commit: "aaaa1111" },
    { rule_id: "x", file: "no-commit.ts", line: 1 },
    { rule_id: "y", file: "explicit.ts", fingerprint: "deadbeef:explicit.ts:y:9" },
  ];
  const { fingerprints, tomlFindings, skipped } = buildAllowlistEntries(findings);
  expect(fingerprints).toEqual([
    "aaaa1111:app/config.py:generic-api-key:10",
    "bbbb2222:app/config.py:generic-api-key:20",
    "deadbeef:explicit.ts:y:9",
  ]);
  expect(tomlFindings).toEqual([]);
  expect(skipped).toBe(1);
});

test("buildAllowlistToml: commits restriction and dedupe against existing content", () => {
  const f = { rule_id: "r1", file: "a/b.txt", full_commit: "abc123" };
  const once = buildAllowlistToml("", [f]);
  expect(once).toContain('commits = ["abc123"]');
  expect(buildAllowlistToml(once, [f])).toBe(once);
  // Sem commit não há escopo seguro: nenhum bloco novo.
  expect(buildAllowlistToml("", [{ rule_id: "r1", file: "a/b.txt" }])).toBe("");
});

test("sanitizeFindings carries the gitleaks fingerprint (no secret material)", () => {
  const [f] = sanitizeFindings([{ RuleID: "r", File: "a.ts", StartLine: 2, Commit: "abc1234full", Fingerprint: "abc1234full:a.ts:r:2", Secret: "S3CR3T" }]);
  expect(f!.fingerprint).toBe("abc1234full:a.ts:r:2");
  expect(JSON.stringify(f)).not.toContain("S3CR3T");
});

// #182: bundle antes da reescrita + verificação pós-push + dry-run sem push.
function setup() {
  const root = tmp();
  const origin = join(root, "origin.git"), work = join(root, "work"), clone = join(root, "clone"), bin = join(root, "bin");
  const record = join(root, "filter-repo-ran.txt");
  git(root, ["init", "--bare", "-q", "-b", "main", origin]);
  mkdirSync(work);
  git(work, ["init", "-q", "-b", "main"]);
  git(work, ["config", "user.email", "t@t"]);
  git(work, ["config", "user.name", "t"]);
  writeFileSync(join(work, "a.txt"), "a\n");
  git(work, ["add", "a.txt"]);
  git(work, ["commit", "-qm", "init"]);
  git(work, ["remote", "add", "origin", origin]);
  git(work, ["push", "-q", "origin", "main"]);
  git(work, ["tag", "v1"]);
  git(work, ["push", "-q", "origin", "v1"]);
  git(root, ["clone", "-q", "--single-branch", "--branch", "main", origin, clone]);
  mkdirSync(bin);
  fakeExecutable(bin, "git-filter-repo",
    `#!/bin/sh\ntouch '${record}'\ngit remote rm origin\n`,
    `import { execFileSync } from "node:child_process";\nimport { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(record)}, "ran");\nexecFileSync("git", ["remote", "rm", "origin"]);\n`);
  return { root, origin, clone, bin, record };
}

const withEnv = async (vars: Record<string, string>, fn: () => Promise<void>) => {
  const prev = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  Object.assign(process.env, vars);
  try { await fn(); } finally {
    for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
};

test("removeSecretFromHistory creates a bundle before rewriting and verifies refs", async () => {
  const { root, clone, bin } = setup();
  const backupDir = join(root, "backups");
  const oldPath = prependPath(bin);
  try {
    await withEnv({ SECRET_REMOVER_BACKUP_DIR: backupDir }, async () => {
      const ok = await removeSecretFromHistory("o/r", { file: "secret.ts" }, clone, () => {}, "");
      expect(ok).toBe(true);
    });
    const bundles = readdirSync(backupDir).filter((f) => f.endsWith(".bundle"));
    expect(bundles.length).toBe(1);
    expect(await verifyPushedRefs(clone)).toBe(true);
  } finally { restorePathEnv(oldPath); }
});

test("bundle failure aborts before git-filter-repo runs", async () => {
  const { root, clone, bin, record } = setup();
  const notADir = join(root, "not-a-dir");
  writeFileSync(notADir, "x");
  const oldPath = prependPath(bin);
  try {
    await withEnv({ SECRET_REMOVER_BACKUP_DIR: join(notADir, "sub") }, async () => {
      expect(await removeSecretFromHistory("o/r", { file: "secret.ts" }, clone, () => {}, "")).toBe(false);
    });
    expect(existsSync(record)).toBe(false);
  } finally { restorePathEnv(oldPath); }
});

test("dry-run rewrites locally but never pushes", async () => {
  const { root, clone, bin, record, origin } = setup();
  const before = git(root, ["ls-remote", origin]).toString();
  const oldPath = prependPath(bin);
  try {
    await withEnv({ SECRET_REMOVER_BACKUP_DIR: join(root, "backups"), SECRET_REMOVER_DRY_RUN: "true" }, async () => {
      expect(await removeSecretFromHistory("o/r", { file: "secret.ts" }, clone, () => {}, "")).toBe(false);
    });
    expect(existsSync(record)).toBe(true); // filter-repo rodou no clone local
    expect(git(root, ["ls-remote", origin]).toString()).toBe(before);
  } finally { restorePathEnv(oldPath); }
});

test("verifyPushedRefs detects an unpushed local tag", async () => {
  const { clone } = setup();
  git(clone, ["tag", "v2"]);
  expect(await verifyPushedRefs(clone, "")).toBe(false);
});
