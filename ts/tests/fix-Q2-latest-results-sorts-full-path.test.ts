import { afterEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { findLatestResults } from "../src/agents/secret_remover/utils.ts";
import { tmp } from "./helpers.ts";

// Q2: the newest scan must win by its timestamp in the name, not by its absolute directory path.
const prevCwd = process.cwd();
afterEach(() => { process.chdir(prevCwd); delete process.env.RESULTS_DIR; });

function scan(dir: string, name: string, marker: string) {
  mkdirSync(join(dir, "results"), { recursive: true });
  writeFileSync(join(dir, "results", name), JSON.stringify({ repositories_with_findings: [], marker }));
}

test("findLatestResults picks the newest scan by filename timestamp, not by directory path", () => {
  const cwdDir = tmp();
  const resultsDir = tmp();
  // RESULTS_DIR sorts first as an absolute path, so the old path-based sort returned the 12-01 scan.
  scan(cwdDir, "security-scanner_2026-12-04.json", "newest-12-04");
  scan(resultsDir, "security-scanner_2026-12-01.json", "older-12-01");
  process.chdir(cwdDir);
  process.env.RESULTS_DIR = resultsDir;
  const r = findLatestResults(() => {}, "results/security-scanner_*.json");
  expect(r?.marker).toBe("newest-12-04");
});
