import { expect, test } from "bun:test";
import { join } from "node:path";
import { createApp } from "../src/webhooks/server.ts";
import { connection } from "../src/queue/schema.ts";
import { testSettings, tmp } from "./helpers.ts";

const AUTH = { Authorization: "Bearer tok" };

test("reprocess-errored with limit requeues errored blocked jobs even when newer blocked jobs lack an error", async () => {
  const dir = tmp();
  const s = await testSettings({
    WEBHOOK_DATABASE_PATH: join(dir, "w.db"), GITHUB_WEBHOOK_SECRET: "shh", ADMIN_API_TOKEN: "tok",
    WORKER_ENABLED: "false", PRIORITIES_PATH: join(dir, "none.json"),
  });
  const app = createApp(s);
  app.store.initialize();
  const db = connection(app.store.path);
  const insert = db.query("INSERT INTO jobs (id, kind, key, payload, next_run_at, status, last_error, created_at, updated_at) VALUES (?, 'pr', ?, '{}', 0, 'blocked', ?, ?, ?)");
  insert.run("old-errored", "acme/api#1", "boom", 1, 1);
  for (let i = 0; i < 3; i++) insert.run(`new-${i}`, `acme/api#${10 + i}`, null, 100 + i, 100 + i);

  const res = await app.fetch(new Request("http://x/api/jobs/reprocess-errored?limit=3", { method: "POST", headers: AUTH }));
  expect(await res.json()).toEqual({ requeued: 1, found: 1 });
});
