import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RepositoryAllowlist } from "../src/config/allowlist.ts";
import { tmp } from "./helpers.ts";

// A corrupt allowlist must be left for a human to repair, not overwritten with one entry.
test("a write after a failed load does not overwrite the corrupt allowlist file", () => {
  const file = join(tmp(), "repositories.json");
  const corrupt = '{"repositories": ["a/b", "c/d"';
  writeFileSync(file, corrupt);
  const al = new RepositoryAllowlist(file, true);
  expect(al.addRepository("x/y")).toBe(false);
  expect(readFileSync(file, "utf8")).toBe(corrupt);
});
