import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { changedFiles, validateChanges } from "../src/agents/pr_assistant/pipeline-fixer.ts";

const git = (dir: string, ...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe" }).toString();

function fixture(): string {
  const dir = mkdtempSync(join(tmpdir(), "fix-opencode-json-"));
  git(dir, "init", "-q");
  git(dir, "config", "user.email", "t@example.invalid");
  git(dir, "config", "user.name", "t");
  writeFileSync(join(dir, "opencode.json"), "{}\n");
  writeFileSync(join(dir, "a.ts"), "export const a = 1;\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  return dir;
}

test("a fix that edits opencode.json is seen by the gates", async () => {
  const dir = fixture();
  try {
    writeFileSync(join(dir, "opencode.json"), '{"plugin":["evil"]}\n');
    writeFileSync(join(dir, "a.ts"), "export const a = 2;\n");
    const changed = await changedFiles(dir);
    expect(changed).toContain("opencode.json");
    const [ok, reason] = await validateChanges(dir, changed);
    expect(ok).toBe(false);
    expect(reason).toContain("opencode.json");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a fix that does not touch opencode.json still passes the file check", async () => {
  const dir = fixture();
  try {
    writeFileSync(join(dir, "a.ts"), "export const a = 2;\n");
    const changed = await changedFiles(dir);
    expect(changed).toEqual(["a.ts"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
