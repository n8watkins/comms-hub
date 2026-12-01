// The Hub's service worker: the app shell opens offline, and nothing private is ever cached here.
//
// - Page loads go to the network first; when it does not answer within 4 seconds (or at all), the last
//   saved shell is used, so nobody is pinned to old HTML while online.
// - Hashed files under /assets/ never change, so they are served from the cache once fetched.
// - /api/ is never touched: calls, recordings and tokens always come from the server. The last call
//   list for offline use is kept by the app itself, and cleared on sign-out.

const SHELL = "hub-shell-v1";
const ASSETS = "hub-assets-v1";

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(SHELL)
      .then((c) => c.addAll(["/", "/manifest.webmanifest", "/favicon.svg", "/theme-init.js"]))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== SHELL && k !== ASSETS).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

function timeout(ms) {
  return new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), ms));
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/cdn-cgi/")) return;

  if (request.mode === "navigate") {
    event.respondWith(
      Promise.race([fetch(request), timeout(4000)])
        .then((response) => {
          // A redirect to the Access sign-in page is passed through as it is, never cached.
          if (response.ok && response.type === "basic") {
            const copy = response.clone();
            void caches.open(SHELL).then((c) => c.put("/", copy));
          }
          return response;
        })
        .catch(() => caches.match("/").then((cached) => cached || fetch(request))),
    );
    return;
  }

  if (url.pathname.startsWith("/assets/")) {
    event.respondWith(
      caches.open(ASSETS).then((cache) =>
        cache.match(request).then(
          (hit) =>
            hit ||
            fetch(request).then((response) => {
              if (response.ok) void cache.put(request, response.clone());
              return response;
            }),
        ),
      ),
    );
  }
});
