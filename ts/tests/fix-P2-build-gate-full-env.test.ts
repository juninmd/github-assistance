import { afterEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runProjectChecks, gateEnv } from "../src/agents/pr_assistant/build-check.ts";
import { fakeExecutable, installFakeWhich, prependPath, resetFakeWhich, tmp } from "./helpers.ts";

// PR test code runs inside the build gate: it must not see the bot's credentials.
const saved = { ...process.env };
afterEach(() => { for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]; Object.assign(process.env, saved); resetFakeWhich(); });

const TOKEN = "ghp_" + "0123456789abcdefghijklmnopqrstuvwx";
async function projectEchoingEnv(): Promise<string> {
  const dir = tmp(), bin = tmp();
  // npm test prints the token it can see, then fails, so the failure text carries it.
  const exe = fakeExecutable(bin, "npm",
    `#!/bin/sh\necho "leak=$GITHUB_TOKEN"\nexit 1\n`,
    `console.log("leak=" + (process.env.GITHUB_TOKEN ?? ""));\nprocess.exit(1);\n`);
  prependPath(bin);
  installFakeWhich({ npm: exe });
  const proj = join(dir, "p"); mkdirSync(join(proj, "node_modules"), { recursive: true });
  writeFileSync(join(proj, "package.json"), '{"scripts":{"test":"x"}}');
  await Bun.spawn(["git", "init", "-q", proj]).exited;
  return proj;
}

test("build gate does not expose bot credentials to PR test code", async () => {
  process.env.GITHUB_TOKEN = TOKEN;
  const proj = await projectEchoingEnv();
  const [ok, msg] = await runProjectChecks(proj, gateEnv());
  expect(ok).toBe(false);
  expect(msg).toContain("npm test failed");
  expect(msg).not.toContain(TOKEN);
});

test("gate env is scrubbed of tokens and LiteLLM key", () => {
  process.env.GITHUB_TOKEN = TOKEN;
  process.env.LITELLM_API_KEY = "sk-test-" + "0123456789abcdefghijkl";
  const env = gateEnv();
  expect(env.GITHUB_TOKEN).toBeUndefined();
  expect(env.LITELLM_API_KEY).toBeUndefined();
  expect(env.PATH).toBeTruthy();
});
