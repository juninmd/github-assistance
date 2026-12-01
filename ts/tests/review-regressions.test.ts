import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deletedPaths, deletedReferences } from "../src/agents/pr_assistant/review-regressions.ts";

const sh = async (cwd: string, ...args: string[]) => {
  const p = Bun.spawn(args, { cwd, stdout: "pipe", stderr: "pipe" });
  const out = await new Response(p.stdout).text();
  await p.exited;
  return out;
};
const SECTION = "diff --git a/apk.env b/apk.env\ndeleted file mode 100644\n--- a/apk.env\n+++ /dev/null\n@@ -1 +0,0 @@\n-TOKEN=x\n";

test("a deleted file still referenced by CI is an error; a docs reference only warns", async () => {
  const dir = mkdtempSync(join(tmpdir(), "refs-"));
  await sh(dir, "git", "init", "-q");
  await sh(dir, "git", "config", "user.email", "t@t"); await sh(dir, "git", "config", "user.name", "t");
  writeFileSync(join(dir, "apk.env"), "TOKEN=x\n");
  writeFileSync(join(dir, "README.md"), "Preencha `apk.env` localmente.\n");
  mkdirSync(join(dir, ".github", "workflows"), { recursive: true });
  writeFileSync(join(dir, ".github", "workflows", "apk.yml"), "run: grep -v '^#' apk.env >> \"$GITHUB_ENV\"\n");
  await sh(dir, "git", "add", "-A"); await sh(dir, "git", "commit", "-qm", "base");
  await sh(dir, "git", "rm", "-q", "apk.env"); await sh(dir, "git", "commit", "-qm", "remove");

  expect(deletedPaths({ "apk.env": SECTION })).toEqual(["apk.env"]);
  const found = await deletedReferences(dir, { "apk.env": SECTION });
  expect(found.find((f) => f.file.endsWith("apk.yml"))).toMatchObject({ severity: "error", line: 1 });
  expect(found.find((f) => f.file.endsWith("apk.yml"))!.issue).toContain("linha 1");
  expect(found.find((f) => f.file === "README.md")).toMatchObject({ severity: "warn" });
  expect(found.length).toBe(2);
});
