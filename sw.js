/* Taccuino - cache offline della pagina e dei moduli Firebase */
const CACHE_NAME = "taccuino-offline-shell-v16";
const APP_SHELL = new URL("./index.html", self.registration.scope).href;
const FIREBASE_MODULES = [
  "https://www.gstatic.com/firebasejs/11.6.0/firebase-app.js",
  "https://www.gstatic.com/firebasejs/11.6.0/firebase-auth.js",
  "https://www.gstatic.com/firebasejs/11.6.0/firebase-firestore.js"
];

async function cacheFirebaseModuleGraph(cache, moduleUrl, visited = new Set()) {
  if (visited.has(moduleUrl)) return;
  visited.add(moduleUrl);
  try {
    const response = await fetch(moduleUrl, { mode: "cors", cache: "reload" });
    if (!response.ok) return;
    const copy = response.clone();
    await cache.put(moduleUrl, copy);
    const source = await response.text();
    const imports = source.matchAll(/(?:from\s*|import\s*)["']([^"']+)["']/g);
    for (const match of imports) {
      try {
        const dependency = new URL(match[1], moduleUrl);
        if (dependency.origin === "https://www.gstatic.com" && dependency.pathname.includes("/firebasejs/")) {
          await cacheFirebaseModuleGraph(cache, dependency.href, visited);
        }
      } catch (_) {}
    }
  } catch (_) {}
}

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    try {
      const page = await fetch(APP_SHELL, { cache: "reload" });
      if (page.ok) await cache.put(APP_SHELL, page);
    } catch (_) {}
    // Precarica i moduli Firebase e le loro dipendenze statiche, così la pagina
    // può riaprire la scheda anche offline dopo la prima installazione online.
    for (const url of FIREBASE_MODULES) {
      await cacheFirebaseModuleGraph(cache, url);
    }
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((name) => name.startsWith("taccuino-offline-") && name !== CACHE_NAME).map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  if (request.headers.has("range")) return; // i video usano richieste Range: non intercettarle
  const url = new URL(request.url);
  // Il manifest non va mai servito dalla cache: Chrome deve rileggerlo
  // aggiornato (orientamento, scorciatoie) a ogni installazione.
  if (url.origin === self.location.origin && url.pathname.endsWith("/manifest.json")) return;
  const isAppPage = url.origin === self.location.origin && request.mode === "navigate";
  const isLocalAsset = url.origin === self.location.origin;
  const isFirebaseModule = url.origin === "https://www.gstatic.com" && url.pathname.includes("/firebasejs/");
  if (!isAppPage && !isLocalAsset && !isFirebaseModule) return;

  if (isAppPage) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      try {
        const hasCached = !!((await cache.match(request)) || (await cache.match(APP_SHELL)));
        const fresh = await Promise.race([
          fetch(request),
          new Promise((_, reject) => setTimeout(reject, hasCached ? 4000 : 20000))
        ]);
        if (fresh && fresh.ok) await cache.put(request, fresh.clone());
        return fresh;
      } catch (_) {
        return (await cache.match(request)) || (await cache.match(APP_SHELL)) || Response.error();
      }
    })());
    return;
  }

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(request);
    if (cached) {
      // Aggiorna la cache in background quando la rete è disponibile.
      fetch(request).then((fresh) => {
        if (fresh && (fresh.ok || fresh.type === "opaque")) cache.put(request, fresh);
      }).catch(() => {});
      return cached;
    }
    try {
      const fresh = await fetch(request);
      if (fresh && (fresh.ok || fresh.type === "opaque")) await cache.put(request, fresh.clone());
      return fresh;
    } catch (_) {
      return Response.error();
    }
  })());
});
