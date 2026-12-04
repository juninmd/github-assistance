import { afterEach, expect, test } from "bun:test";
import { SeniorDeveloperBurstManager } from "../src/agents/senior_developer/burst-manager.ts";

const ORIGINAL = { max: process.env.SENIOR_DEVELOPER_BURST_MAX_ACTIONS, trigger: process.env.SENIOR_DEVELOPER_BURST_TRIGGER_HOUR_UTC_MINUS_3 };
afterEach(() => {
  for (const [k, v] of [["SENIOR_DEVELOPER_BURST_MAX_ACTIONS", ORIGINAL.max], ["SENIOR_DEVELOPER_BURST_TRIGGER_HOUR_UTC_MINUS_3", ORIGINAL.trigger]] as const) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

// Six analyzers/creators, each flagging work; a burst longer than the analyzer cycle must not repeat (repo, analyzer).
test("burst does not run the same analyzer twice for one repo in a single run", async () => {
  process.env.SENIOR_DEVELOPER_BURST_MAX_ACTIONS = "7";
  process.env.SENIOR_DEVELOPER_BURST_TRIGGER_HOUR_UTC_MINUS_3 = "0";
  const flagged = { needs_attention: true, needs_improvement: true, needs_modernization: true, needs_optimization: true, has_features: true };
  const names = ["analyzeSecurity", "analyzeCicd", "analyzeTechDebt", "analyzeModernization", "analyzePerformance", "analyzeRoadmapFeatures"];
  const analyzer: any = Object.fromEntries(names.map((n) => [n, async () => flagged]));
  const calls: string[] = [];
  const creator: any = {
    createSecurityTask: async (repo: string) => { calls.push(repo); return { ok: true }; },
    createCicdTask: async () => ({ ok: true }), createTechDebtTask: async () => ({ ok: true }),
    createModernizationTask: async () => ({ ok: true }), createPerformanceTask: async () => ({ ok: true }),
    createFeatureImplementationTask: async () => ({ ok: true }),
  };
  const out = await new SeniorDeveloperBurstManager({} as any, analyzer, creator).runBurst(["me/only"]);
  expect(calls).toEqual(["me/only"]);
  expect(out.filter((r) => r.skipped).length).toBe(1);
});
