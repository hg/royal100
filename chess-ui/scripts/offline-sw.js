// The build prepends the release version and the precache manifest.
const cachePrefix = "royal100-offline-";
const cacheName = cachePrefix + version;
const index = "/index.html";
const screens = /^\/(?:index\.html|online|game\/[\w-]+)?$/;

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    // Install the whole release or none of it, even during a deployment.
    await cache.addAll([...assets].map(([url, integrity]) =>
      new Request(url, { cache: "reload", integrity })
    ));
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter(name => name.startsWith(cachePrefix) && name !== cacheName)
      .map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", event => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;

  if (request.mode === "navigate" && screens.test(url.pathname)) {
    // Keep online navigation current. The cached document preserves the
    // cross-origin isolation headers required by the threaded WASM engine.
    event.respondWith(fetch(request).catch(async () => {
      const cache = await caches.open(cacheName);
      return await cache.match(index) ?? Response.error();
    }));
  } else if (!url.search && assets.has(url.pathname)) {
    event.respondWith((async () => {
      const cache = await caches.open(cacheName);
      // Match the URL used at install, including for CORS-mode modules and CSS.
      return await cache.match(url.pathname) ?? fetch(request);
    })());
  }
});
