import { expect, test } from "bun:test";
import { join } from "node:path";
import { tmp } from "./helpers.ts";

// Missing allowlist means an empty list; the homologation scripts must fail instead of reporting success.
// No repositories are listed, so the scripts make no GitHub API calls.
const scriptsDir = join(import.meta.dir, "../scripts");

async function runScript(name: string) {
  const env = {
    PATH: process.env.PATH ?? "",
    HOME: process.env.HOME ?? "",
    GITHUB_TOKEN: "test-token",
    REPOSITORY_ALLOWLIST_PATH: join(tmp(), "missing-repositories.json"),
  };
  const proc = Bun.spawn([process.execPath, join(scriptsDir, name)], {
    cwd: join(import.meta.dir, ".."), env, stdout: "pipe", stderr: "pipe",
  });
  const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  return { code: await proc.exited, output: stdout + stderr };
}

test("readme-score exits non-zero when there are no repositories to process", async () => {
  const { code, output } = await runScript("readme-score.ts");
  expect(output).toContain("No repositories in the allowlist");
  expect(code).not.toBe(0);
});

test("dependency-dry-run exits non-zero when there are no repositories to process", async () => {
  const { code, output } = await runScript("dependency-dry-run.ts");
  expect(output).toContain("No repositories in the allowlist");
  expect(code).not.toBe(0);
});
