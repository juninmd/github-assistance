import { describe, expect, test } from "bun:test";
import { IntelligenceStandardizerAgent } from "../src/agents/intelligence_standardizer/agent.ts";
import { RepositoryAllowlist } from "../src/config/allowlist.ts";

const telegram: any = { sendMessage: async () => true };
const repoOf = (n: string) => ({ owner: { login: "me" }, full_name: n, name: n.split("/")[1], default_branch: "main", updated_at: "2026-01-01T00:00:00Z" });

function agentWith(oc: Record<string, unknown>) {
  const gh: any = { getUserRepos: async () => [repoOf("me/bad")], pathExists: async () => false, getPulls: async () => [] };
  const a = new IntelligenceStandardizerAgent({ githubClient: gh, allowlist: new RepositoryAllowlist("/nonexistent.json"), telegram, targetOwner: "me" } as any);
  a.loadTaskInstructions = () => "instr";
  a.runOpencodeOnRepo = async () => oc as any;
  return a;
}

describe("intelligence_standardizer outcome routing", () => {
  test("no_changes is not counted as a standardized PR", async () => {
    const r = await agentWith({ status: "no_changes" }).run();
    expect(r.processed).toEqual([]);
    expect(r.skipped).toEqual([{ repository: "me/bad", reason: "no_changes" }]);
  });

  test("blocked push is reported as failed, not processed", async () => {
    const r = await agentWith({ status: "push_blocked_secret" }).run();
    expect(r.processed).toEqual([]);
    expect(r.failed).toEqual([{ repository: "me/bad", error: "push_blocked_secret" }]);
  });
});
