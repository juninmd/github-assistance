import { afterEach, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { makeAi } from "../src/agents/agent-types.ts";
import { reviewAttempts, taskModel } from "../src/agents/opencode/models.ts";
import { fixModels } from "../src/agents/pr_assistant/pipeline-fixer.ts";

const KEYS = ["OPENCODE_MODEL", "OPENCODE_REVIEW_MODEL"] as const;
const saved = KEYS.map((k) => process.env[k]);
afterEach(() => KEYS.forEach((k, i) => { if (saved[i] === undefined) delete process.env[k]; else process.env[k] = saved[i]; }));

test("every opencode path runs on cloud/auto when nothing overrides it", () => {
  for (const k of KEYS) delete process.env[k];
  expect(new Set([taskModel(), ...reviewAttempts(), ...fixModels()])).toEqual(new Set(["litellm/cloud/auto"]));
  // A crashed or unfinished answer needs a second attempt: there is no other model left to take over.
  expect(reviewAttempts()).toHaveLength(2);
});
test("a blank override means unset; a real one wins", () => {
  process.env.OPENCODE_MODEL = ""; process.env.OPENCODE_REVIEW_MODEL = "";
  expect([taskModel(), reviewAttempts()[0]]).toEqual(["litellm/cloud/auto", "litellm/cloud/auto"]);
  process.env.OPENCODE_MODEL = "a/task"; process.env.OPENCODE_REVIEW_MODEL = "a/review";
  expect([taskModel(), reviewAttempts()[0]]).toEqual(["a/task", "a/review"]);
});
test("agents without AI options use LiteLLM cloud/auto; an explicit provider keeps its own default model", () => {
  expect(makeAi().label).toBe("litellm/cloud/auto");
  expect(makeAi({}).label).toBe("litellm/cloud/auto");
  expect(makeAi({ provider: "ollama" }).label).toBe("ollama/qwen3:1.7b");
});
test("no source file picks a free opencode model again", () => {
  const files = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? files(p) : [p]; });
  const bad = files(resolve(import.meta.dir, "../src")).filter((f) => f.endsWith(".ts") && /opencode\/[\w.-]*-free|big-pickle/.test(readFileSync(f, "utf8")));
  expect(bad).toEqual([]);
});
