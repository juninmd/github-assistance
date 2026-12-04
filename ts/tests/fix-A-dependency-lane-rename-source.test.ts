import { expect, test } from "bun:test";
import { laneCheck } from "../src/agents/pr_assistant/dependency-lane.ts";

const pr: any = { number: 9, head: { sha: "a".repeat(40), ref: "dep", repo: { full_name: "o/r" } }, base: { ref: "main", repo: { full_name: "o/r" } } };
const gh = (files: any[]): any => ({ getFiles: async () => files, getContents: async () => null, pathExists: async () => true });

test("dependency lane: a rename out of a source path is rejected via previous_filename", async () => {
  // A dependency bot renames src/auth.ts to package.json: the deleted source must not slip through the lane.
  const renamed = [{ filename: "package.json", previous_filename: "src/auth.ts", status: "renamed", patch: "" }];
  const res = await laneCheck(gh(renamed), pr);
  expect(res.ok).toBe(false);
  expect(res.reason).toStartWith("dependency_lane_unexpected_files");
  expect(res.reason).toContain("src/auth.ts");
});

test("dependency lane: a rename between two manifest files stays allowed", async () => {
  const renamed = [{ filename: "requirements.txt", previous_filename: "requirements-dev.txt", status: "renamed", patch: "" }];
  expect((await laneCheck(gh(renamed), pr)).ok).toBe(true);
});
