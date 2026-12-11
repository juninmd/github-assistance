import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { saveResults } from "../src/agents/core/reporting.ts";
import { changedFiles, validateChanges } from "../src/agents/pr_assistant/pipeline-fixer.ts";
import { tmp } from "./helpers.ts";

const git = (dir: string, ...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe" }).toString();

// #178: results/*.json nunca grava segredo em claro (defesa em profundidade).
test("saveResults redacts secrets from the serialized JSON", () => {
  const dir = tmp();
  const secret = ["ghp", "_1234567890abcdefghij"].join(""); // montado: evita o literal no fonte (gitleaks do CI)
  const file = saveResults("secret_remover", {
    errors: [{ repository: "o/r", error: `clone failed for ${secret} GITHUB_TOKEN=fake-token-123` }],
  }, dir);
  const text = readFileSync(file, "utf8");
  expect(text).not.toContain(secret);
  expect(text).not.toContain("fake-token-123");
  expect(readdirSync(dir).length).toBe(1);
});

// #180: teto de arquivos/bytes e rejeição de binários no auto-fix.
function fixture(): string {
  const dir = mkdtempSync(join(tmpdir(), "fix-180-"));
  git(dir, "init", "-q");
  git(dir, "config", "user.email", "t@example.invalid");
  git(dir, "config", "user.name", "t");
  writeFileSync(join(dir, "a.ts"), "export const a = 1;\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  return dir;
}

test("validateChanges rejects more than REVIEW_FIX_MAX_FILES (default 10)", async () => {
  const dir = fixture();
  try {
    for (let i = 0; i < 11; i++) writeFileSync(join(dir, `f${i}.ts`), `export const x${i} = ${i};\n`);
    const [ok, reason] = await validateChanges(dir, await changedFiles(dir));
    expect(ok).toBe(false);
    expect(reason).toContain("limit 10");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("validateChanges rejects binary files", async () => {
  const dir = fixture();
  try {
    writeFileSync(join(dir, "blob.bin"), Buffer.from([0x50, 0x4b, 0x00, 0x01, 0x02]));
    const [ok, reason] = await validateChanges(dir, await changedFiles(dir));
    expect(ok).toBe(false);
    expect(reason).toContain("binary");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("validateChanges rejects oversize fixes via REVIEW_FIX_MAX_BYTES override", async () => {
  const dir = fixture();
  const prev = process.env.REVIEW_FIX_MAX_BYTES;
  process.env.REVIEW_FIX_MAX_BYTES = "100";
  try {
    writeFileSync(join(dir, "big.ts"), "x".repeat(500) + "\n");
    const [ok, reason] = await validateChanges(dir, await changedFiles(dir));
    expect(ok).toBe(false);
    expect(reason).toContain("bytes changed (limit 100)");
  } finally {
    if (prev === undefined) delete process.env.REVIEW_FIX_MAX_BYTES; else process.env.REVIEW_FIX_MAX_BYTES = prev;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("validateChanges still accepts a small ordinary fix", async () => {
  const dir = fixture();
  try {
    writeFileSync(join(dir, "a.ts"), "export const a = 2;\n");
    writeFileSync(join(dir, "b.ts"), "export const b = 1;\n");
    const [ok] = await validateChanges(dir, await changedFiles(dir));
    expect(ok).toBe(true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
