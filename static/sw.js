
const CACHE_NAME = "campuspass-v1";

const FILES_TO_CACHE = [
    "/",
    "/scanner",
    "/static/style.css",
    "/static/app.js",
    "/static/scanner.js",
    "/static/register-sw.js"
];

self.addEventListener("install", event => {
    event.waitUntil(
        caches.open(CACHE_NAME)
            .then(cache => cache.addAll(FILES_TO_CACHE))
            .then(() => self.skipWaiting())
    );
});

self.addEventListener("activate", event => {
    event.waitUntil(
        caches.keys().then(keys =>
            Promise.all(
                keys
                    .filter(key => key !== CACHE_NAME)
                    .map(key => caches.delete(key))
            )
        ).then(() => self.clients.claim())
    );
});

self.addEventListener("fetch", event => {
    const url = new URL(event.request.url);

    if (event.request.method !== "GET") return;

    if (url.origin === self.location.origin) {
        event.respondWith(
            fetch(event.request)
                .then(response => {
                    if (response.ok) {
                        const copy = response.clone();

                        caches.open(CACHE_NAME).then(cache => {
                            cache.put(event.request, copy);
                        });
                    }

                    return response;
                })
                .catch(async () => {
                    const cached = await caches.match(event.request);

                    if (cached) return cached;

                    return new Response("Offline resource unavailable", {
                        status: 503
                    });
                })
        );
    }
});