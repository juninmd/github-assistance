import { expect, test } from "bun:test";
import { countJobs } from "../src/queue/read.ts";
import { newStore } from "./helpers.ts";

test("countJobs honors the key filter, matching listJobs", () => {
  const s = newStore();
  s.enqueue("pr", "acme/web#1", {}, { repo: "acme/web", now: 1 });
  s.enqueue("pr", "acme/web#2", {}, { repo: "acme/web", now: 2 });
  s.enqueue("pr", "acme/web#3", {}, { repo: "acme/web", now: 3 });
  expect(countJobs(s.path, { key: "acme/web#2" })).toBe(1);
  expect(countJobs(s.path, { key: "acme/web#2" })).toBe(s.list({ key: "acme/web#2" }).length);
});
