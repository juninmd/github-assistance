import { afterEach, expect, test } from "bun:test";
import { SecretGuardAgent } from "../src/agents/secret_guard/agent.ts";
import { RepositoryAllowlist } from "../src/config/allowlist.ts";

// A former agent name (alias) must honour its stage toggle, exactly like the composite run does.
const telegram: any = { sendMessage: async () => true };
const base = (o: any = {}) => ({ githubClient: {}, allowlist: new RepositoryAllowlist("/nonexistent.json"), telegram, targetOwner: "me", ...o });
afterEach(() => { delete process.env.SECRET_REMOVER_ENABLED; });

test("alias of a disabled stage does not run that stage", async () => {
  process.env.SECRET_REMOVER_ENABLED = "false";
  const a: any = new SecretGuardAgent(base({ stage: "remove", ai: true }));
  const ran: string[] = [];
  a.createStage = async (st: any) => ({ run: async () => { ran.push(st.name); return {}; } });
  const r = await a.run();
  expect(ran).toEqual([]);
  expect(r.skipped).toBe("SECRET_REMOVER_ENABLED=false");
});

test("alias of an enabled stage still runs and returns its result unchanged", async () => {
  const a: any = new SecretGuardAgent(base({ stage: "remove", ai: true }));
  a.createStage = async () => ({ run: async () => ({ removed: 1 }) });
  expect(await a.run()).toEqual({ removed: 1 });
});
