import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scanClone } from "../src/utils/secret-scan.ts";

test("oversized file is reported, not silently treated as clean", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ss-"));
  const big = "x".repeat(5 * 1024 * 1024) + "\nghp_" + "A".repeat(36) + "\n";
  writeFileSync(join(dir, "big.txt"), big);
  const findings = await scanClone(dir, { known: [] });
  expect(findings.some((f) => f.file === "big.txt")).toBe(true);
});
