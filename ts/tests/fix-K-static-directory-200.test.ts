import { expect, test } from "bun:test";
import { join } from "node:path";
import { createApp } from "../src/webhooks/server.ts";
import { testSettings, tmp } from "./helpers.ts";

const get = (app: any, path: string) => app.fetch(new Request("http://x" + path, { method: "GET", headers: {} }));

async function dashboardApp() {
  const dir = tmp();
  const s = await testSettings({
    WEBHOOK_DATABASE_PATH: join(dir, "w.db"), GITHUB_WEBHOOK_SECRET: "shh", ADMIN_API_TOKEN: "tok",
    WORKER_ENABLED: "false", PRIORITIES_PATH: join(dir, "none.json"), DASHBOARD_ENABLED: "true",
  });
  const app = createApp(s);
  app.store.initialize();
  return app;
}

test("dashboard: a directory under /dashboard/ is 404, not a 200 with an unreadable body", async () => {
  const app = await dashboardApp();
  // Directories exist on disk (static/css, static/js); they are not files and must not be served.
  expect((await get(app, "/dashboard/css")).status).toBe(404);
  expect((await get(app, "/dashboard/js")).status).toBe(404);
  // Regular files in the same tree keep working.
  expect((await get(app, "/dashboard/css/base.css")).status).toBe(200);
});
