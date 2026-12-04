import { afterEach, expect, mock, test } from "bun:test";
import * as proc from "../src/utils/proc.ts";

// Captured before mock.module: the original run() for every command outside this test (the mock is process-wide).
const realRun = proc.run;
const FAKE = "/fake/bin/opencode-version-probe";
let active = false;
let probes = 0;

mock.module("../src/utils/proc.ts", () => ({
  run: async (cmd: string[], o: any = {}) => {
    if (!active || cmd[0] !== FAKE) return realRun(cmd, o);
    probes++;
    // First probe times out; the harness must not remember that failure.
    if (probes === 1) return { code: 124, stdout: "", stderr: "", timedOut: true };
    return { code: 0, stdout: "opencode 1.2.3\n", stderr: "", timedOut: false };
  },
  runChecked: proc.runChecked,
}));

const { harnessVersion } = await import("../src/agents/opencode/trace.ts");

afterEach(() => { active = false; probes = 0; });

test("a transient --version failure is not cached for the process lifetime", async () => {
  active = true;
  expect(await harnessVersion(FAKE)).toBe("");
  expect(await harnessVersion(FAKE)).toBe("opencode 1.2.3");
  expect(probes).toBe(2);
});
