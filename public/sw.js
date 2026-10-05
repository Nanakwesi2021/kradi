/* KREDI service worker (Phase 6 §33–34).
 *
 * Deliberately small. It caches only what is safe to keep on a shared
 * phone and never what belongs to a signed-in person:
 *   /_next/static/*   build assets (content-hashed, immutable): cache first
 *   /offline          a data-free fallback page, shown when a page cannot load
 * It never caches /api/*, page HTML, or React Server Component payloads, and
 * it never touches IndexedDB: an update cannot remove queued operations.
 *
 * Versioning: registered as /sw.js?v=<app version>. A new version installs
 * beside the old one, takes over, and deletes only the old *caches*.
 */
const VERSION = new URL(self.location.href).searchParams.get("v") || "0";
const STATIC = `kredi-static-${VERSION}`;
const SHELL = `kredi-shell-${VERSION}`;
const OFFLINE_URL = "/offline";

/** Pure routing decision (tested in tests/phase6/service-worker.test.ts). */
function classify(method, url, mode, headers, origin) {
  if (method !== "GET") return "network";
  const u = new URL(url);
  if (u.origin !== origin) return "network";
  if (u.pathname.startsWith("/api/")) return "network";
  if (u.pathname.startsWith("/_next/static/")) return "static";
  if (mode === "navigate") return "navigate";
  return "network"; // RSC payloads, images, everything else: never cached
}

async function cacheShell() {
  const res = await fetch(OFFLINE_URL, { credentials: "same-origin", cache: "no-store" });
  if (!res.ok) return;
  const html = await res.clone().text();
  const shell = await caches.open(SHELL);
  await shell.put(OFFLINE_URL, res);
  const assets = [...new Set(html.match(/\/_next\/static\/[^"'\s)\\]+/g) || [])];
  const stat = await caches.open(STATIC);
  await Promise.all(assets.map((a) => stat.add(a).catch(() => undefined)));
}

self.addEventListener("install", (event) => {
  event.waitUntil(cacheShell().catch(() => undefined).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("kredi-") && k !== STATIC && k !== SHELL).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("message", (event) => {
  // The app asks for a fresh copy of the fallback page (current language, current build).
  if (event.data && event.data.type === "refresh-shell") event.waitUntil(cacheShell().catch(() => undefined));
});

self.addEventListener("fetch", (event) => {
  const r = event.request;
  const kind = classify(r.method, r.url, r.mode, r.headers, self.location.origin);
  if (kind === "static") {
    event.respondWith(
      caches.match(r).then(
        (hit) =>
          hit ||
          fetch(r).then((res) => {
            if (res.ok) {
              const copy = res.clone();
              caches.open(STATIC).then((c) => c.put(r, copy));
            }
            return res;
          }),
      ),
    );
  } else if (kind === "navigate") {
    event.respondWith(fetch(r).catch(() => caches.match(OFFLINE_URL, { cacheName: SHELL }).then((hit) => hit || Response.error())));
  }
});

self.kredisw = { classify, VERSION };
