import { describe, expect, test } from "bun:test";
import { SecurityScannerAgent } from "../src/agents/security_scanner/agent.ts";
import { RepositoryAllowlist } from "../src/config/allowlist.ts";

describe("security scanner repo metadata failure", () => {
  test("a repo whose metadata fetch fails is counted as a failed scan, not dropped", async () => {
    const sent: string[] = [];
    const telegram: any = { sendMessage: async (m: string) => { sent.push(m); return true; } };
    const gh: any = {
      getRepo: async (name: string) => { if (name === "o/b") throw new Error("HTTP 500"); return { default_branch: "main" }; },
      getUserRepos: async () => [],
    };
    const a = new SecurityScannerAgent({ githubClient: gh, allowlist: new RepositoryAllowlist("/nonexistent.json"), telegram, targetOwner: "o" });
    a.ensureGitleaksInstalled = async () => true;
    a.scanRepository = async (n: string) => ({ scanned: true, findings: [], cron_workflows: [], error: null, repository: n });
    (a as any).getAllowedRepositories = async () => ["o/a", "o/b"];

    const r = await a.run();
    expect(r.total_repositories).toBe(2);
    expect(r.scanned).toBe(1);
    expect(r.failed).toBe(1);
    expect(r.scan_errors.map((e: any) => e.repository)).toEqual(["o/b"]);
  });
});
