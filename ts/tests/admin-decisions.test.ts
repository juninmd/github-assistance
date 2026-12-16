import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { MergeDecisions } from "../src/insight/decisions.ts";
import { createApp } from "../src/webhooks/server.ts";
import { testSettings, tmp } from "./helpers.ts";

const saved = process.env.WEBHOOK_DATABASE_PATH;
afterEach(() => { if (saved === undefined) delete process.env.WEBHOOK_DATABASE_PATH; else process.env.WEBHOOK_DATABASE_PATH = saved; });

async function app() {
  const dir = tmp();
  process.env.WEBHOOK_DATABASE_PATH = join(dir, "w.db");
  const s = await testSettings({ WEBHOOK_DATABASE_PATH: join(dir, "w.db"), GITHUB_WEBHOOK_SECRET: "shh", ADMIN_API_TOKEN: "tok", WORKER_ENABLED: "false", PRIORITIES_PATH: join(dir, "none.json") });
  const a = createApp(s); a.store.initialize();
  return a;
}
const get = (a: any, p: string, auth = "Bearer tok") => a.fetch(new Request("http://x" + p, { headers: { Authorization: auth } }));

test("/api/decisions lists which PRs were merged without review, newest first", async () => {
  const a = await app();
  const d = new MergeDecisions(); // resolves next to WEBHOOK_DATABASE_PATH, as the agents do
  d.record("waived", { prRef: "o/r#1", reason: "models down" }); d.record("merged", { prRef: "o/r#2" });
  d.close();
  const body = await (await get(a, "/api/decisions?kind=waived")).json();
  expect(body.decisions.map((r: any) => [r.pr_ref, r.reason])).toEqual([["o/r#1", "models down"]]);
});

test("/api/decisions rejects unknown kinds and bad limits, and needs the admin token", async () => {
  const a = await app();
  expect((await get(a, "/api/decisions?kind=bogus")).status).toBe(422);
  expect((await get(a, "/api/decisions?limit=0")).status).toBe(422);
  expect((await get(a, "/api/decisions", "Bearer no")).status).toBe(401);
});
