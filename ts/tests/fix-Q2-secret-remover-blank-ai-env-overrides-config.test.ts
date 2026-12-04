import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { SecretRemoverAgent } from "../src/agents/secret_remover/agent.ts";
import { RepositoryAllowlist } from "../src/config/allowlist.ts";

const telegram: any = { sendMessage: async () => true };
const base = { githubClient: {} as any, allowlist: new RepositoryAllowlist("/nonexistent.json"), telegram, targetOwner: "me", telegramApprovals: { poll: async () => new Set<string>() } };
const KEYS = ["SECRET_REMOVER_AI_PROVIDER", "SECRET_REMOVER_AI_MODEL"] as const;
const saved: Record<string, string | undefined> = {};

describe("secret_remover blank AI env overrides", () => {
  beforeEach(() => { for (const k of KEYS) { saved[k] = process.env[k]; } });
  afterEach(() => { for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });

  test("blank provider env falls back to the configured provider instead of throwing", () => {
    process.env.SECRET_REMOVER_AI_PROVIDER = ""; process.env.SECRET_REMOVER_AI_MODEL = "";
    const a = new SecretRemoverAgent({ ...base, ai: { provider: "ollama", model: "llama-x" } } as any);
    expect((a.processor as any).ai.model).toBe("llama-x");
  });

  test("blank model env keeps the configured model", () => {
    process.env.SECRET_REMOVER_AI_MODEL = "";
    const a = new SecretRemoverAgent({ ...base, ai: { provider: "ollama", model: "llama-x" } } as any);
    expect((a.processor as any).ai.model).toBe("llama-x");
  });
});
