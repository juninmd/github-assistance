import { afterEach, describe, expect, test } from "bun:test";
import { SeniorDeveloperAgent } from "../src/agents/senior_developer/agent.ts";
import { RepositoryAllowlist } from "../src/config/allowlist.ts";

const KEY = "SENIOR_DEVELOPER_DAILY_REPO_LIMIT";
const agent = () => new SeniorDeveloperAgent({ githubClient: {}, allowlist: new RepositoryAllowlist("/nonexistent.json"), telegram: {}, targetOwner: "me", aiClient: {} } as any);
const repos = ["a", "b", "c", "d", "e", "f"];

describe("blank daily repo limit falls back to the default", () => {
  const saved = process.env[KEY];
  afterEach(() => { if (saved === undefined) delete process.env[KEY]; else process.env[KEY] = saved; });

  test("empty string uses the default of 5 instead of disabling the run", () => {
    process.env[KEY] = "";
    expect(agent().selectDaily(repos)).toHaveLength(5);
  });
  test("unset uses the default of 5", () => {
    delete process.env[KEY];
    expect(agent().selectDaily(repos)).toHaveLength(5);
  });
  test("explicit 0 still disables the run", () => {
    process.env[KEY] = "0";
    expect(agent().selectDaily(repos)).toEqual([]);
  });
});
