import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scanRepository } from "../src/agents/security_scanner/scanner.ts";
import { tmp } from "./helpers.ts";

// Fake git (clone creates an empty dir) and gitleaks (exit 1 = leaks found, writes no report).
describe("gitleaks exit 1 without a report", () => {
  const savedPath = process.env.PATH;
  const savedToken = process.env.GITHUB_TOKEN;
  beforeEach(() => {
    const bin = tmp();
    writeFileSync(join(bin, "git"), '#!/bin/sh\nfor last; do :; done\nmkdir -p "$last"\nexit 0\n');
    writeFileSync(join(bin, "gitleaks"), "#!/bin/sh\nexit 1\n");
    chmodSync(join(bin, "git"), 0o755); chmodSync(join(bin, "gitleaks"), 0o755);
    process.env.PATH = `${bin}:${savedPath}`;
    process.env.GITHUB_TOKEN = "test-token";
  });
  afterEach(() => { process.env.PATH = savedPath; if (savedToken === undefined) delete process.env.GITHUB_TOKEN; else process.env.GITHUB_TOKEN = savedToken; });

  test("is not recorded as a clean scan", async () => {
    const r = await scanRepository("o/b", "main", () => {});
    expect(r.scanned).toBe(false);
    expect(r.error).toBe("Gitleaks reported findings but wrote no report");
  });
});
