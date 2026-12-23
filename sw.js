// Awara Guest Register service worker.
// PRIVACY RULE: kabhi bhi API, guest data, ID photo ya receipt cache nahi hota.
// Sirf static shell (offline page, icon, manifest) cache hota hai.
const CACHE = "awara-register-shell-v1";
const SHELL = ["/offline.html", "/manifest.webmanifest", "/awara-logo.jpg", "/icon-maskable.svg"];
self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  // API / login data / ID photo / receipt: hamesha network, kabhi cache nahi.
  if (event.request.method !== "GET" || url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;
  if (event.request.mode === "navigate") {
    // Page hamesha fresh network se; internet na ho to offline page.
    event.respondWith(fetch(event.request).catch(() => caches.match("/offline.html")));
    return;
  }
  if (SHELL.includes(url.pathname)) {
    event.respondWith(
      caches.match(event.request).then((hit) => hit || fetch(event.request).then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(event.request, copy));
        return res;
      }))
    );
  }
  // Baaki sab (staff.js, photos, receipts): network only, cache nahi.
});
