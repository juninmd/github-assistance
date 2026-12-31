import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { createApp } from "../src/webhooks/server.ts";
import { testSettings, tmp } from "./helpers.ts";

const STATIC_DIR = resolve(import.meta.dir, "../static");
const get = (app: any, path: string) => app.fetch(new Request("http://x" + path, { method: "GET" }));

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

test("dashboard PWA: manifest, icons, service worker and CSP headers", async () => {
  const app = await dashboardApp();

  const page = await get(app, "/dashboard/");
  expect(page.status).toBe(200);
  const csp = page.headers.get("content-security-policy") ?? "";
  expect(csp).toContain("default-src 'none'");
  expect(csp).toContain("manifest-src 'self'");
  expect(csp).toContain("worker-src 'self'");
  expect(csp).not.toContain("'unsafe-inline'");

  const html = await page.text();
  expect(html).toContain('rel="manifest" href="manifest.webmanifest"');
  expect(html).toContain('rel="apple-touch-icon"');
  expect(html).toContain('name="theme-color"');
  expect(html).not.toMatch(/<style[\s>]/i);
  expect(html).not.toMatch(/<script(?![^>]*src=)[^>]*>/i);

  const manifestRes = await get(app, "/dashboard/manifest.webmanifest");
  expect(manifestRes.status).toBe(200);
  expect(manifestRes.headers.get("content-type")).toContain("application/manifest+json");
  const manifest = await manifestRes.json() as {
    id?: string; name: string; short_name: string; start_url: string; scope: string; display: string;
    categories?: string[]; shortcuts?: Array<{ name: string; url: string }>;
    icons: Array<{ src: string; sizes: string; purpose?: string }>;
  };
  expect(manifest.id).toBe("/dashboard/");
  expect(manifest.display).toBe("standalone");
  expect(manifest.start_url).toBe("/dashboard/");
  expect(manifest.scope).toBe("/dashboard/");
  expect(manifest.categories?.length).toBeGreaterThan(0);
  expect(manifest.shortcuts?.length).toBeGreaterThanOrEqual(3);
  for (const shortcut of manifest.shortcuts ?? []) {
    expect(shortcut.url.startsWith("/dashboard/")).toBe(true);
  }
  expect(manifest.icons.some((i) => i.sizes === "192x192")).toBe(true);
  expect(manifest.icons.some((i) => i.sizes === "512x512" && i.purpose === "maskable")).toBe(true);
  for (const icon of manifest.icons) {
    const iconRes = await get(app, `/dashboard/${icon.src}`);
    expect(iconRes.status).toBe(200);
  }

  const swRes = await get(app, "/dashboard/sw.js");
  expect(swRes.status).toBe(200);
  expect(swRes.headers.get("content-type")).toContain("javascript");
  const swText = await swRes.text();
  expect(swText).toContain('url.pathname.startsWith("/dashboard/")');
  expect(swText).toContain("SKIP_WAITING");
  expect(swText).toContain("icon-maskable-512.png");
  // Every asset listed in SHELL_ASSETS must exist on disk so SW install never fails.
  const shellMatch = /const SHELL_ASSETS = \[([\s\S]*?)\];/.exec(swText);
  expect(shellMatch).not.toBeNull();
  const assets = [...shellMatch![1].matchAll(/"\.\/([^"]*)"/g)].map((m) => m[1] || "index.html");
  expect(assets.length).toBeGreaterThan(25);
  for (const asset of assets) {
    expect(existsSync(join(STATIC_DIR, asset))).toBe(true);
  }
});
