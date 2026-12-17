'use strict';

// Only a synthetic recovery screen enters Cache Storage. Its key, HTML and
// response metadata contain no viewer path, session ID, camera name or feed.
const OFFLINE_CACHE = 'glance-hosted-offline-v2';
const OFFLINE_KEY = new URL('/.glance-offline/recovery', self.location.origin).href;
const SCOPE = new URL('./', self.registration.scope);

function recovery() {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta http-equiv="refresh" content="5"><meta name="theme-color" content="#ffffff"><title>Glance is offline</title>
<style>
:root{color-scheme:light;background:#ffffff;color:#202026;font:17px system-ui,sans-serif}
body{display:grid;min-height:100vh;min-height:100dvh;margin:0;place-items:center}
main{max-width:22rem;padding:28px;text-align:center}h1{letter-spacing:-.04em;font-size:1.8rem}
p{color:#696973;line-height:1.5}
</style></head><body><main><h1>Glance is offline</h1>
<p>Glance will reopen automatically when your connection returns.</p>
</main></body></html>`,
    {
      status: 503,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy':
          "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
      },
    }
  );
}
async function cacheRecovery() {
  try {
    const cache = await caches.open(OFFLINE_CACHE);
    await cache.put(OFFLINE_KEY, recovery());
  } catch {
    /* A storage restriction should never prevent online playback. */
  }
}
async function readRecovery() {
  try {
    const cache = await caches.open(OFFLINE_CACHE);
    return (await cache.match(OFFLINE_KEY)) || recovery();
  } catch {
    return recovery();
  }
}
self.addEventListener('install', (event) => {
  event.waitUntil(Promise.all([self.skipWaiting(), cacheRecovery()]));
});
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== SCOPE.origin) return;
  if (request.mode !== 'navigate' || url.pathname !== SCOPE.pathname) return;
  // Only navigation failures can use the offline page. Pass access errors through.
  event.respondWith(
    fetch(request, { cache: 'no-store' }).then(
      (r) => ([502, 503, 504].includes(r.status) ? readRecovery() : r),
      readRecovery
    )
  );
});
