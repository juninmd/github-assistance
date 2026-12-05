import { afterEach, beforeEach, expect, test } from "bun:test";
import { fixModels } from "../src/agents/pr_assistant/pipeline-fixer.ts";
import { cloudModel, resetModelsCache } from "../src/agents/opencode/models.ts";
import { fakeExecutable, getPathEnv, installFakeWhich, prependPath, restorePathEnv, tmp } from "./helpers.ts";

// A fake `opencode` binary on PATH lists three free models, so fixModels() sees a real model list without the network.
const savedMax = process.env.PIPELINE_FIX_MAX_FREE_MODELS;
let savedPath: string | undefined;
let restoreWhich: (() => void) | undefined;
beforeEach(() => {
  const dir = tmp();
  const exe = fakeExecutable(dir, "opencode",
    "#!/bin/sh\necho opencode/a-free\necho opencode/b-free\necho opencode/c-free\n",
    'console.log("opencode/a-free\\nopencode/b-free\\nopencode/c-free");\n');
  savedPath = prependPath(dir);
  restoreWhich = installFakeWhich({ opencode: exe });
  resetModelsCache();
});
afterEach(() => {
  restoreWhich?.();
  restorePathEnv(savedPath ?? getPathEnv());
  if (savedMax === undefined) delete process.env.PIPELINE_FIX_MAX_FREE_MODELS;
  else process.env.PIPELINE_FIX_MAX_FREE_MODELS = savedMax;
  resetModelsCache();
});

test("fixModels: PIPELINE_FIX_MAX_FREE_MODELS=0 means no free models, only the cloud fallback", async () => {
  process.env.PIPELINE_FIX_MAX_FREE_MODELS = "0";
  expect(await fixModels()).toEqual([cloudModel()]);
});

test("fixModels: unset keeps the default of two free models plus cloud", async () => {
  delete process.env.PIPELINE_FIX_MAX_FREE_MODELS;
  const models = await fixModels(); // shuffled, so only the shape is fixed
  expect(models).toHaveLength(3);
  expect(models.at(-1)).toBe(cloudModel());
  expect(models.slice(0, 2).every((m) => m.startsWith("opencode/") && m.endsWith("-free"))).toBe(true);
});
