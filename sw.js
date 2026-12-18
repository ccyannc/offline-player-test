// keeps the page on the phone so it opens with no signal
// network first (so updates show while developing), saved copy when offline
const CACHE = "phase0-v1";
const FILES = ["./", "index.html", "test.js"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", e => {
  e.waitUntil((async () => {
    for (const key of await caches.keys()) if (key !== CACHE) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", e => {
  const url = new URL(e.request.url);
  // only the page's own files; songs live in the database, test data isn't needed offline
  if (e.request.method !== "GET" || url.origin !== location.origin || url.pathname.includes("/data/")) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const fresh = await fetch(e.request, { cache: "no-store" });
      if (fresh.ok) await cache.put(e.request, fresh.clone());
      return fresh;
    } catch {
      const saved = await cache.match(e.request, { ignoreSearch: true });
      if (saved) return saved;
      throw new Error("offline and not cached: " + url.pathname);
    }
  })());
});
