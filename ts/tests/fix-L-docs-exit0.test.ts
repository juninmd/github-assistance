import { expect, test } from "bun:test";
import { join } from "node:path";

const SCRIPT = join(import.meta.dir, "..", "scripts", "generate-missing-docs.ts");

// Runs the script with AI enabled but no token: it must fail (non-zero) so CI does not show green.
test("generate-missing-docs exits non-zero when GITHUB_TOKEN is missing", async () => {
  const env: Record<string, string> = { ENABLE_AI: "true", PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" };
  const proc = Bun.spawn(["bun", SCRIPT], { env, stdout: "pipe", stderr: "pipe" });
  const [stdout, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  expect(stdout).toContain("GITHUB_TOKEN is not set");
  expect(code).not.toBe(0);
});
