import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Priorities } from "../src/config/priorities.ts";

function cfg(obj: unknown): string {
  const f = join(mkdtempSync(join(tmpdir(), "prio-")), "priorities.json");
  writeFileSync(f, JSON.stringify(obj));
  return f;
}

test("one invalid pattern does not abort the whole policy load", () => {
  const path = cfg({
    repositories: [{ pattern: "[", priority: 5 }, { pattern: "^acme/", priority: 3 }],
  });
  const p = new Priorities(path);
  expect(p.priorityFor("acme/app#1")).toBe(3);
});

test("invalid label or title pattern is skipped while valid ones still apply", () => {
  const path = cfg({
    labels: [{ pattern: "(", priority: 9 }, { pattern: "^urgent$", priority: 2 }],
    titles: [{ pattern: "*bad", priority: 7 }, { pattern: "hotfix", priority: 4 }],
  });
  const p = new Priorities(path);
  expect(p.priorityFor("a/b#1", { labels: ["urgent"], title: "hotfix now" })).toBe(6);
});
