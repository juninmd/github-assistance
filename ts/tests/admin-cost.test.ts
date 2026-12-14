import { afterEach, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createApp } from "../src/webhooks/server.ts";
import { testSettings, tmp } from "./helpers.ts";

const saved = process.env.AI_USAGE_LOG;
afterEach(() => { if (saved === undefined) delete process.env.AI_USAGE_LOG; else process.env.AI_USAGE_LOG = saved; });

async function app() {
  const dir = tmp();
  const s = await testSettings({ WEBHOOK_DATABASE_PATH: join(dir, "w.db"), GITHUB_WEBHOOK_SECRET: "shh", ADMIN_API_TOKEN: "tok", WORKER_ENABLED: "false", PRIORITIES_PATH: join(dir, "none.json") });
  const a = createApp(s);
  a.store.initialize();
  return { a, dir };
}
const get = (a: any, path: string) => a.fetch(new Request("http://x" + path, { headers: { Authorization: "Bearer tok" } }));

test("/api/cost reports the ledger per agent so the dashboard can show spend", async () => {
  const { a, dir } = await app();
  const log = join(dir, "usage.jsonl");
  const now = Math.round(Date.now() / 1000);
  writeFileSync(log, [{ ts: now, agent: "pr-assistant", calls: 2, tokens_in: 100, tokens_out: 50, cache_hits: 1, tokens_saved: 40 }, { ts: now, agent: "builder", calls: 1, tokens_in: 10, tokens_out: 5 }].map((r) => JSON.stringify(r)).join("\n"));
  process.env.AI_USAGE_LOG = log;
  const body = await (await get(a, "/api/cost?hours=24")).json();
  expect(body.enabled).toBe(true);
  expect(body.agents.map((r: any) => [r.agent, r.tokens])).toEqual([["pr-assistant", 150], ["builder", 15]]);
});

test("/api/cost says the ledger is off instead of failing, and rejects a bad window", async () => {
  const { a } = await app();
  delete process.env.AI_USAGE_LOG;
  const body = await (await get(a, "/api/cost")).json();
  expect(body).toMatchObject({ enabled: false, agents: [] });
  expect((await get(a, "/api/cost?hours=0")).status).toBe(422);
});
