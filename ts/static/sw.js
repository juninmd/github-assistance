// Service Worker for the static dashboard shell.
// Never caches /api/* responses (sensitive admin data, requires live auth token).
const CACHE_NAME = "ga-dashboard-v2";
const SHELL_ASSETS = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./favicon.svg",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-maskable-512.png",
  "./css/tokens.css",
  "./css/base.css",
  "./css/layout.css",
  "./css/components.css",
  "./css/charts.css",
  "./css/motion.css",
  "./js/main.js",
  "./js/api.js",
  "./js/dom.js",
  "./js/format.js",
  "./js/motion.js",
  "./js/pwa.js",
  "./js/status.js",
  "./js/theme.js",
  "./js/tooltip.js",
  "./js/charts/bars.js",
  "./js/charts/columns.js",
  "./js/charts/scale.js",
  "./js/charts/segmented.js",
  "./js/charts/sparkline.js",
  "./js/components/auth.js",
  "./js/components/drawer.js",
  "./js/components/shortcuts.js",
  "./js/components/toast.js",
  "./js/views/overview.js",
  "./js/views/jobs.js",
  "./js/views/prs.js",
  "./js/views/repos.js",
  "./js/views/decisions.js",
  "./js/views/fleet.js",
  "./js/views/cost.js",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS)),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("message", (event) => {
  if (event.data?.type === "SKIP_WAITING") self.skipWaiting();
});

function isCacheable(response) {
  return Boolean(response && response.ok && response.status === 200 && response.type === "basic");
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // Never cache admin API, health probes, webhooks, or metrics.
  if (!url.pathname.startsWith("/dashboard/")) return;

  // Navigation requests: network-first so updates land quickly, offline fallback to cached shell.
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (isCacheable(response)) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put("./index.html", copy));
          }
          return response;
        })
        .catch(() => caches.match("./index.html")),
    );
    return;
  }

  // Static shell assets: stale-while-revalidate for fast repeat loads.
  const cacheKey = url.pathname;
  event.respondWith(
    caches.open(CACHE_NAME).then(async (cache) => {
      const cached = await cache.match(cacheKey);
      const network = fetch(request)
        .then((response) => {
          if (isCacheable(response)) cache.put(cacheKey, response.clone());
          return response;
        })
        .catch(() => cached);
      return cached ?? network;
    }),
  );
});
