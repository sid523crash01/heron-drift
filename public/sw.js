// Always ask the network first so updates arrive at once; the saved copy is only for a weak signal.
const C = "heron-6", CORE = ["/", "/online.js", "/three.min.js", "/icon-192.png"];
self.addEventListener("install", e => { self.skipWaiting(); e.waitUntil(caches.open(C).then(c => c.addAll(CORE))); });
self.addEventListener("activate", e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(n => n !== C).map(n => caches.delete(n)))).then(() => self.clients.claim())));
self.addEventListener("fetch", e => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin || u.pathname.startsWith("/api/")) return;
  const key = e.request.mode === "navigate" ? "/" : u.pathname;
  const save = r => { if (r.ok) { const k = r.clone(); e.waitUntil(caches.open(C).then(c => c.put(key, k))); } return r; };
  if (key === "/three.min.js" || key.startsWith("/fx/")) return e.respondWith(caches.match(key).then(m => m || fetch(e.request).then(save)));
  e.respondWith(fetch(e.request).then(save).catch(async err => { const m = await caches.match(key); if (m) return m; throw err; }));
});
