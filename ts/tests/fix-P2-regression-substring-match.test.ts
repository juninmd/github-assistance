import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deletedReferences } from "../src/agents/pr_assistant/review-regressions.ts";

const sh = async (cwd: string, ...args: string[]) => {
  const p = Bun.spawn(args, { cwd, stdout: "pipe", stderr: "pipe" });
  await new Response(p.stdout).text();
  await p.exited;
};
const SECTION = "diff --git a/a.ts b/a.ts\ndeleted file mode 100644\n--- a/a.ts\n+++ /dev/null\n@@ -1 +0,0 @@\n-export const a = 1;\n";

async function repoWith(files: Record<string, string>): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "substr-"));
  await sh(dir, "git", "init", "-q");
  await sh(dir, "git", "config", "user.email", "t@t"); await sh(dir, "git", "config", "user.name", "t");
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body);
  await sh(dir, "git", "add", "-A"); await sh(dir, "git", "commit", "-qm", "base");
  await sh(dir, "git", "rm", "-q", "a.ts"); await sh(dir, "git", "commit", "-qm", "remove");
  return dir;
}

test("a deleted path is not reported when only a longer sibling path references it", async () => {
  const dir = await repoWith({ "a.ts": "export const a = 1;\n", "a.tsx": "export const b = 2;\n", "main.ts": 'import { b } from "./a.tsx";\n' });
  expect(await deletedReferences(dir, { "a.ts": SECTION })).toEqual([]);
});

test("a real reference to the deleted path is still reported", async () => {
  const dir = await repoWith({ "a.ts": "export const a = 1;\n", "main.ts": 'import { a } from "./a.ts";\n' });
  const found = await deletedReferences(dir, { "a.ts": SECTION });
  expect(found.map((f) => f.file)).toEqual(["main.ts"]);
});
