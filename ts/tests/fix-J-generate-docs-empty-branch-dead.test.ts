import { expect, test } from "bun:test";
import { documentRepo, type DocsDeps } from "../scripts/missing-docs.ts";

function deps(overrides: Partial<DocsDeps> = {}) {
  const puts: string[] = [];
  const logs: string[] = [];
  const d: DocsDeps = {
    getContents: async () => null,
    listContents: async () => [],
    put: async (path) => { puts.push(path); return {}; },
    generate: async () => "# generated",
    log: (m) => { logs.push(m); },
    ...overrides,
  };
  return { d, puts, logs };
}

test("an empty repository (size 0) gets no generated docs", async () => {
  const { d, puts, logs } = deps();
  await documentRepo({ full_name: "u/empty", name: "empty", description: null, default_branch: "main", size: 0 }, d);
  expect(puts).toEqual([]);
  expect(logs).toContain("  -> Repository is empty, skipping.");
});

test("a non-empty repository without README still gets README and AGENTS", async () => {
  const { d, puts } = deps();
  await documentRepo({ full_name: "u/app", name: "app", description: "x", default_branch: "main", size: 12 }, d);
  expect(puts.length).toBe(2);
  expect(puts[0]).toContain("README.md");
});
