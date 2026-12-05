import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { removeSecretFromHistory } from "../src/agents/secret_remover/git-utils.ts";
import { fakeExecutable, prependPath, restorePathEnv, tmp } from "./helpers.ts";

const git = (cwd: string, args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe" }).toString();

// The secret lives on feature/x; the processor's clone is --single-branch on the default branch only.
function setup() {
  const root = tmp();
  const origin = join(root, "origin.git"), work = join(root, "work"), clone = join(root, "clone"), bin = join(root, "bin");
  const record = join(root, "refs-seen.txt");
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
  git(work, ["checkout", "-q", "-b", "feature/x"]);
  writeFileSync(join(work, "secret.ts"), "const k = 1\n");
  git(work, ["add", "secret.ts"]);
  git(work, ["commit", "-qm", "leak"]);
  git(work, ["push", "-q", "origin", "feature/x"]);
  git(root, ["clone", "-q", "--single-branch", "--branch", "main", origin, clone]);
  // Stand-in for git-filter-repo: records the local branches it was given, then detaches the origin remote as the real tool does.
  mkdirSync(bin);
  fakeExecutable(bin, "git-filter-repo",
    `#!/bin/sh\ngit for-each-ref --format='%(refname)' refs/heads > '${record}'\ngit remote rm origin\n`,
    `import { execFileSync } from "node:child_process";\nimport { writeFileSync } from "node:fs";\nconst refs = execFileSync("git", ["for-each-ref", "--format=%(refname)", "refs/heads"], { encoding: "utf8" });\nwriteFileSync(${JSON.stringify(record)}, refs);\nexecFileSync("git", ["remote", "rm", "origin"]);\n`);
  return { clone, bin, record };
}

test("history rewrite covers every branch, not only the default one", async () => {
  const { clone, bin, record } = setup();
  const oldPath = prependPath(bin);
  try {
    const ok = await removeSecretFromHistory("o/r", { file: "secret.ts" }, clone, () => {}, "");
    expect(ok).toBe(true);
    expect(readFileSync(record, "utf8")).toContain("refs/heads/feature/x");
  } finally {
    restorePathEnv(oldPath);
  }
});
