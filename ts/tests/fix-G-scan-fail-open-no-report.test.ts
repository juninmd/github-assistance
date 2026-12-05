import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { scanRepository } from "../src/agents/security_scanner/scanner.ts";
import { fakeExecutable, getPathEnv, prependPath, restorePathEnv, tmp } from "./helpers.ts";

// Fake git (clone creates an empty dir) and gitleaks (exit 1 = leaks found, writes no report).
describe("gitleaks exit 1 without a report", () => {
  let savedPath: string | undefined;
  const savedToken = process.env.GITHUB_TOKEN;
  beforeEach(() => {
    const bin = tmp();
    fakeExecutable(bin, "git",
      '#!/bin/sh\nfor last; do :; done\nmkdir -p "$last"\nexit 0\n',
      'import { mkdirSync } from "node:fs";\nmkdirSync(process.argv.at(-1), { recursive: true });\n');
    fakeExecutable(bin, "gitleaks", "#!/bin/sh\nexit 1\n", "process.exit(1);\n");
    savedPath = prependPath(bin);
    process.env.GITHUB_TOKEN = "test-token";
  });
  afterEach(() => { restorePathEnv(savedPath ?? getPathEnv()); if (savedToken === undefined) delete process.env.GITHUB_TOKEN; else process.env.GITHUB_TOKEN = savedToken; });

  test("is not recorded as a clean scan", async () => {
    const r = await scanRepository("o/b", "main", () => {});
    expect(r.scanned).toBe(false);
    expect(r.error).toBe("Gitleaks reported findings but wrote no report");
  });
});
