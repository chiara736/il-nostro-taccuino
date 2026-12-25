/* Taccuino - cache offline della pagina, dei moduli Firebase e delle
   risorse essenziali. v37 offline + v36 push: shell servita subito
   dalla cache e aggiornata in background. */
const CACHE_NAME = "taccuino-offline-shell-v76";
const APP_SHELL = new URL("./index.html", self.registration.scope).href;
const FIREBASE_MODULES = [
  "https://www.gstatic.com/firebasejs/11.6.0/firebase-app.js",
  "https://www.gstatic.com/firebasejs/11.6.0/firebase-auth.js",
  "https://www.gstatic.com/firebasejs/11.6.0/firebase-firestore.js"
];
const ESSENTIAL_ASSETS = [
  APP_SHELL,
  new URL("./icon-192.PNG?v=2", self.registration.scope).href,
  new URL("./icon-512.PNG?v=2", self.registration.scope).href,
  new URL("./body-female.b64", self.registration.scope).href,
  new URL("./body-male.b64", self.registration.scope).href,
  new URL("./muscles-female.b64", self.registration.scope).href,
  new URL("./muscles-male.b64", self.registration.scope).href,
  "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css",
  "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js",
  "https://fonts.googleapis.com/css2?family=Cormorant+Garamond:ital,wght@0,500;0,600;0,700;1,400;1,600&family=Playfair+Display:ital,wght@0,500;0,600;0,700;1,400&family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=swap"
];

async function putIfOk(cache, request, response) {
  const reqUrl = typeof request === "string" ? request : request.url;
  const isTile = /arcgisonline\.com|tile\.openstreetmap\.org/.test(reqUrl);
  if (response && (response.ok || (!isTile && response.type === "opaque"))) {
    try { await cache.put(request, response.clone()); } catch (_) {}
  }
  return response;
}

async function cacheFirebaseModuleGraph(cache, moduleUrl, visited = new Set()) {
  if (visited.has(moduleUrl)) return;
  visited.add(moduleUrl);
  try {
    const response = await fetch(moduleUrl, { mode: "cors", cache: "reload" });
    if (!response.ok) return;
    const source = await response.clone().text();
    await cache.put(moduleUrl, response);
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

async function precacheEssential(cache, url) {
  try {
    const response = await fetch(url, { mode: "cors", cache: "reload" });
    if (!response.ok) return;
    if (url.startsWith("https://fonts.googleapis.com/")) {
      const css = await response.clone().text();
      await cache.put(url, response);
      const fontUrls = [...css.matchAll(/url\((https:\/\/fonts\.gstatic\.com\/[^)]+)\)/g)]
        .map((m) => m[1]);
      await Promise.all(fontUrls.map(async (fontUrl) => {
        try {
          const font = await fetch(fontUrl, { mode: "cors", cache: "reload" });
          await putIfOk(cache, fontUrl, font);
        } catch (_) {}
      }));
      return;
    }
    await cache.put(url, response);
  } catch (_) {
    /* Una risorsa mancante (es. font) non deve bloccare l'installazione:
       l'app degrada con font di ripiego / mappa assente, ma si apre. */
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await Promise.all(ESSENTIAL_ASSETS.map((url) => precacheEssential(cache, url)));
    await Promise.all(FIREBASE_MODULES.map(
      (url) => cacheFirebaseModuleGraph(cache, url)));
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

function isCacheableAsset(url) {
  if (url.origin === self.location.origin) {
    return !url.pathname.endsWith("/manifest.json")
      && !url.pathname.endsWith(".mp4");
  }
  if (url.origin === "https://www.gstatic.com"
      && url.pathname.includes("/firebasejs/")) return true;
  if (url.origin === "https://unpkg.com"
      && url.pathname.startsWith("/leaflet@1.9.4/")) return true;
  if (url.origin === "https://fonts.googleapis.com"
      || url.origin === "https://fonts.gstatic.com") return true;
  /* Tile mappa gia' viste: runtime cache, cosi' offline resta almeno
     la zona gia' consultata. Nessun precache di tile. */
  if (url.origin === "https://server.arcgisonline.com") return true;
  return false;
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  /* Video: richieste Range non intercettate. Offline il video puo' non
     partire: Respiro/Focus restano usabili con fondo e testi (degrado
     elegante lato app), senza precache pesante degli mp4. */
  if (request.headers.has("range")) return;
  const url = new URL(request.url);
  if (url.origin === self.location.origin
      && url.pathname.endsWith("/manifest.json")) return;
  const isAppPage = url.origin === self.location.origin
    && request.mode === "navigate";
  if (!isAppPage && !isCacheableAsset(url)) return;

  if (isAppPage) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = (await cache.match(request))
        || (await cache.match(APP_SHELL));
      const update = fetch(request, { cache: "no-cache" })
        .then((fresh) => putIfOk(cache, APP_SHELL, fresh))
        .catch(() => null);
      if (cached) {
        /* v51: online la shell nuova arriva subito (rete con breve
           attesa), offline/lenta si apre dalla cache. Cosi' gli
           aggiornamenti pubblicati si vedono alla prima riapertura. */
        const fresh = await Promise.race([
          update,
          new Promise((resolve) => setTimeout(() => resolve(null), 1500))
        ]);
        if (fresh) return fresh;
        event.waitUntil(update);
        return cached;
      }
      const fresh = await Promise.race([
        update,
        new Promise((resolve) => setTimeout(() => resolve(null), 8000))
      ]);
      return fresh || Response.error();
    })());
    return;
  }

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(request);
    const update = fetch(request)
      .then((fresh) => putIfOk(cache, request, fresh))
      .catch(() => null);
    if (cached) {
      event.waitUntil(update);
      return cached;
    }
    const fresh = await update;
    return fresh || Response.error();
  })());
});

/* v36 Notifiche push nuova pagina (locale, non pubblicato).
   Mostra sempre la notifica (anche con app aperta, come chiesto);
   al tocco mette a fuoco la finestra esistente e le chiede di aprire
   Pagine evidenziando la pagina, altrimenti apre l'app con ?pagina=. */
self.addEventListener("push", (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch (_) { data = {}; }
  const title = typeof data.title === "string" && data.title ? data.title : "Vent'anni";
  const body = typeof data.body === "string" && data.body
    ? data.body : "Una nuova pagina nel taccuino";
  const entryId = typeof data.entryId === "string" ? data.entryId : "";
  const targetUrl = new URL(
    entryId ? `./?pagina=${encodeURIComponent(entryId)}` : "./",
    self.registration.scope
  ).href;
  event.waitUntil(self.registration.showNotification(title, {
    body,
    icon: new URL("./icon-192.PNG?v=2", self.registration.scope).href,
    badge: new URL("./icon-192.PNG?v=2", self.registration.scope).href,
    tag: typeof data.tag === "string" && data.tag ? data.tag : "taccuino-nuova-pagina",
    renotify: true,
    data: { entryId, url: targetUrl }
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const entryId = event.notification.data?.entryId || "";
  const targetUrl = event.notification.data?.url
    || new URL("./", self.registration.scope).href;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({
      type: "window", includeUncontrolled: true
    });
    const scope = self.registration.scope;
    const existing = windows.find((client) => client.url.startsWith(scope));
    if (existing) {
      await existing.focus();
      if (entryId) {
        existing.postMessage({ type: "taccuino-open-entry", entryId });
      }
      return;
    }
    await self.clients.openWindow(targetUrl);
  })());
});
