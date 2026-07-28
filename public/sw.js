const CACHE_NAME = "part-finder-v2";

self.addEventListener("install", (event) => {
  const scope = new URL(self.registration.scope);
  const shell = [
    scope.pathname,
    new URL("manifest.webmanifest", scope).pathname,
    new URL("favicon.svg", scope).pathname,
  ];
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(shell)));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)),
        ),
      ),
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;

  event.respondWith(
    fetch(event.request)
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
        }
        return response;
      })
      .catch(async () => {
        const cached = await caches.match(event.request);
        if (cached) return cached;
        const scope = new URL(self.registration.scope);
        return caches.match(scope.pathname);
      }),
  );
});
