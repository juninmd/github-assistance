import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { detectCommands } from "../src/agents/pr_assistant/build-check.ts";
import { tmp } from "./helpers.ts";

const project = (pkg: string) => {
  const dir = tmp();
  writeFileSync(join(dir, "package.json"), pkg);
  mkdirSync(join(dir, "node_modules"));
  return dir;
};
const npmLabels = (dir: string) => detectCommands(dir).map(([l]) => l).filter((l) => l.startsWith("npm"));

test("a quoted word in package.json that is not a scripts key does not trigger npm test", () => {
  expect(npmLabels(project(JSON.stringify({ name: "lib", keywords: ["test"] })))).toEqual([]);
});

test("a real scripts.test entry still triggers npm test", () => {
  expect(npmLabels(project(JSON.stringify({ name: "lib", scripts: { test: "vitest" } })))).toEqual(["npm test"]);
});

test("a malformed package.json is skipped instead of throwing", () => {
  expect(npmLabels(project("{ not json"))).toEqual([]);
});
