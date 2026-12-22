import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { moveDir } from "../src/agents/core/agent-contract.ts";

const fail = (code: string) => () => { throw Object.assign(new Error(code), { code }); };

describe("moveDir", () => {
  test("copies and deletes when rename fails with EXDEV", () => {
    const root = mkdtempSync(join(tmpdir(), "move-"));
    mkdirSync(join(root, "a"));
    writeFileSync(join(root, "a", "f"), "x");
    moveDir(join(root, "a"), join(root, "b"), fail("EXDEV") as any);
    expect(existsSync(join(root, "a"))).toBe(false);
    expect(readFileSync(join(root, "b", "f"), "utf8")).toBe("x");
    rmSync(root, { recursive: true, force: true });
  });
  test("rethrows other errors", () => {
    expect(() => moveDir("a", "b", fail("EACCES") as any)).toThrow("EACCES");
  });
});
