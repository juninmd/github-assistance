import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { AutonomyPolicy } from "../src/config/autonomy.ts";
import { tmp } from "./helpers.ts";

// A quoted "false" in the policy file is truthy in JS; auto-merge must only follow a real boolean.
const policyWith = (body: object) => {
  const file = join(tmp(), "autonomy.json");
  writeFileSync(file, JSON.stringify(body));
  return file;
};

test("merge given as the string 'false' does not enable auto-merge", () => {
  const file = policyWith({ repositories: { "o/r": { mode: "merge", merge: "false" } } });
  expect(new AutonomyPolicy(file, "me").allowMerge("o/r")).toBe(false);
});

test("defaults merge given as the string 'false' does not enable auto-merge", () => {
  const file = policyWith({ defaults: { mode: "merge", merge: "false" }, repositories: { "o/r": { mode: "merge" } } });
  expect(new AutonomyPolicy(file, "me").allowMerge("o/r")).toBe(false);
});

test("a real boolean true still enables auto-merge", () => {
  const file = policyWith({ repositories: { "o/r": { mode: "merge", merge: true } } });
  expect(new AutonomyPolicy(file, "me").allowMerge("o/r")).toBe(true);
});
