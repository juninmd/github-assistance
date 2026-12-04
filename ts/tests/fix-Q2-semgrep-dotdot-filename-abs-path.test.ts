import { describe, expect, test } from "bun:test";
import { parseSemgrep } from "../src/utils/sast-scan.ts";

describe("sast path normalisation", () => {
  test("a file whose name starts with '..' is reported relative to the root", () => {
    const raw = JSON.stringify({ results: [{ path: "/tmp/root/..env", start: { line: 3 }, extra: { severity: "ERROR" }, check_id: "x" }] });
    expect(parseSemgrep(raw, "/tmp/root")).toEqual([{ file: "..env", line: 3, rule_id: "semgrep:x" }]);
  });

  test("a file outside the root keeps its absolute path", () => {
    const raw = JSON.stringify({ results: [{ path: "/etc/passwd", start: { line: 1 }, extra: { severity: "ERROR" }, check_id: "x" }] });
    expect(parseSemgrep(raw, "/tmp/root")[0].file).toBe("/etc/passwd");
  });
});
