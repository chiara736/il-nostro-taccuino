/* Taccuino - cache offline della pagina, dei moduli Firebase e delle
   risorse essenziali. v37 offline + v36 push: shell servita subito
   dalla cache e aggiornata in background. */
const CACHE_NAME = "taccuino-offline-shell-v123";
const APP_SHELL = new URL("./index.html", self.registration.scope).href;
const PIANO_PAGE = new URL("./piano.html", self.registration.scope).href;
const SCOPE_PATH = new URL(self.registration.scope).pathname;
/* Firebase 11.6 servito dal sito stesso: il primo login su un
   dispositivo nuovo non dipende da www.gstatic.com, che su alcuni
   iPad/reti puo' essere bloccato o lentissimo anche con Internet. */
const FIREBASE_MODULES = [
  new URL("./firebase/firebase-app.js", self.registration.scope).href,
  new URL("./firebase/firebase-auth.js", self.registration.scope).href,
  new URL("./firebase/firebase-firestore.js", self.registration.scope).href
];
/* Font standard pdf.js: nel repo sono file .b64 (testo), come gia'
   body-*.b64, perche' la pubblicazione snapshot accetta solo UTF-8.
   Il service worker li decodifica e li serve agli URL .pfb/.ttf che
   pdf.js richiede, con gli stessi byte originali, anche offline. */
const PDF_STANDARD_FONT_NAMES = [
  "FoxitDingbats.pfb",
  "FoxitFixed.pfb",
  "FoxitFixedBold.pfb",
  "FoxitFixedBoldItalic.pfb",
  "FoxitFixedItalic.pfb",
  "FoxitSerif.pfb",
  "FoxitSerifBold.pfb",
  "FoxitSerifBoldItalic.pfb",
  "FoxitSerifItalic.pfb",
  "FoxitSymbol.pfb",
  "LiberationSans-Bold.ttf",
  "LiberationSans-BoldItalic.ttf",
  "LiberationSans-Italic.ttf",
  "LiberationSans-Regular.ttf"
];
const PDF_STANDARD_FONT_URLS = PDF_STANDARD_FONT_NAMES.map((name) =>
  new URL(`./pdfjs/standard_fonts/${name}`, self.registration.scope).href);
const PDF_STANDARD_FONT_B64_URLS = PDF_STANDARD_FONT_NAMES.map((name) =>
  new URL(`./pdfjs/standard_fonts/${name}.b64`, self.registration.scope).href);
const ESSENTIAL_ASSETS = [
  APP_SHELL,
  new URL("./icon-192.PNG?v=2", self.registration.scope).href,
  new URL("./icon-512.PNG?v=2", self.registration.scope).href,
  new URL("./body-female.b64", self.registration.scope).href,
  new URL("./body-male.b64", self.registration.scope).href,
  new URL("./muscles-figures.js", self.registration.scope).href,
  new URL("./piano.html", self.registration.scope).href,
  /* Loop Focus: serve anche offline alla scheda lettore di sistema. */
  new URL("./pioggia-focus.mp4", self.registration.scope).href,
  new URL("./jspdf.umd.min.js", self.registration.scope).href,
  new URL("./smplr.mjs", self.registration.scope).href,
  new URL("./pdfjs/pdf.min.mjs", self.registration.scope).href,
  new URL("./pdfjs/pdf.worker.min.mjs", self.registration.scope).href,
  new URL("./pdfjs/LICENSE", self.registration.scope).href,
  ...PDF_STANDARD_FONT_B64_URLS,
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
  if (visited.has(moduleUrl)) return true;
  visited.add(moduleUrl);
  try {
    const response = await fetch(moduleUrl, { mode: "cors", cache: "reload" });
    if (!response.ok) return false;
    const source = await response.clone().text();
    await cache.put(moduleUrl, response);
    let complete = true;
    const imports = source.matchAll(/(?:from\s*|import\s*)["']([^"']+)["']/g);
    for (const match of imports) {
      try {
        const dependency = new URL(match[1], moduleUrl);
        if (dependency.origin === self.location.origin && dependency.pathname.includes("/firebase/")) {
          if (!await cacheFirebaseModuleGraph(cache, dependency.href, visited)) {
            complete = false;
          }
        }
      } catch (_) {}
    }
    return complete;
  } catch (_) {
    return false;
  }
}

/* Voci critiche senza le quali l'app offline non parte: la shell e
   l'intero grafo dei moduli Firebase (radici + dipendenze dichiarate
   nei sorgenti gia' in cache). Ritorna gli URL mancanti. */
async function missingCriticalEntries(cache) {
  const missing = [];
  if (!await cache.match(APP_SHELL, { ignoreSearch: true })) {
    missing.push(APP_SHELL);
  }
  const visited = new Set();
  const queue = [...FIREBASE_MODULES];
  while (queue.length) {
    const moduleUrl = queue.shift();
    if (visited.has(moduleUrl)) continue;
    visited.add(moduleUrl);
    const cached = await cache.match(moduleUrl);
    if (!cached) {
      missing.push(moduleUrl);
      continue;
    }
    try {
      const source = await cached.clone().text();
      for (const match of source.matchAll(/(?:from\s*|import\s*)["']([^"']+)["']/g)) {
        try {
          const dependency = new URL(match[1], moduleUrl);
          if (dependency.origin === self.location.origin
              && dependency.pathname.includes("/firebase/")) {
            queue.push(dependency.href);
          }
        } catch (_) {}
      }
    } catch (_) {}
  }
  return missing;
}

/* Verifica il precache critico e ritenta le sole voci mancanti.
   Mai silenzioso: ogni tentativo e l'eventuale fallimento finale
   finiscono in console. Ritorna true solo se e' tutto in cache. */
async function ensureCriticalPrecache(cache, phase) {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const missing = await missingCriticalEntries(cache);
    if (!missing.length) return true;
    console.warn(
      `[taccuino sw] precache critico incompleto (${phase}, tentativo ${attempt}/3), mancanti:`,
      missing);
    for (const url of missing) {
      if (url === APP_SHELL) {
        await precacheEssential(cache, url);
      } else {
        await cacheFirebaseModuleGraph(cache, url);
      }
    }
    if (attempt < 3) {
      await new Promise((resolve) => setTimeout(resolve, 300 * attempt));
    }
  }
  const stillMissing = await missingCriticalEntries(cache);
  if (stillMissing.length) {
    console.error(
      `[taccuino sw] precache critico ANCORA incompleto dopo i retry (${phase}), mancanti:`,
      stillMissing);
    return false;
  }
  return true;
}

async function precacheEssential(cache, url) {
  try {
    const response = await fetch(url, { mode: "cors", cache: "reload" });
    if (!response.ok) return false;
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
      return true;
    }
    await cache.put(url, response);
    return true;
  } catch (_) {
    /* Una risorsa mancante (es. font) non deve bloccare l'installazione:
       l'app degrada con font di ripiego / mappa assente, ma si apre.
       Shell e Firebase sono invece verificati a parte
       (ensureCriticalPrecache). */
    return false;
  }
}

function pdfStandardFontIndex(url) {
  if (url.origin !== self.location.origin) return -1;
  return PDF_STANDARD_FONT_URLS.findIndex((fontUrl) =>
    new URL(fontUrl).pathname === url.pathname);
}

async function decodePdfStandardFont(cache, index) {
  const fontUrl = PDF_STANDARD_FONT_URLS[index];
  const b64Url = PDF_STANDARD_FONT_B64_URLS[index];
  let encoded = await cache.match(b64Url);
  if (!encoded) {
    encoded = await fetch(b64Url, { mode: "cors", cache: "reload" });
    if (!encoded.ok) return null;
    try { await cache.put(b64Url, encoded.clone()); } catch (_) {}
  }
  const text = (await encoded.text()).replace(/\s+/g, "");
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  const response = new Response(bytes, {
    status: 200,
    headers: {
      "Content-Type": fontUrl.endsWith(".ttf")
        ? "font/ttf" : "application/octet-stream",
      "Content-Length": String(bytes.length)
    }
  });
  try { await cache.put(fontUrl, response.clone()); } catch (_) {}
  return response;
}

async function ensurePdfStandardFonts(cache) {
  await Promise.all(PDF_STANDARD_FONT_NAMES.map(async (_, index) => {
    try {
      if (!await cache.match(PDF_STANDARD_FONT_URLS[index])) {
        await decodePdfStandardFont(cache, index);
      }
    } catch (_) {
      /* Font standard assente: pdf.js degrada, il parser vettoriale
         resta utilizzabile; non bloccare installazione/attivazione. */
    }
  }));
}

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await Promise.all(ESSENTIAL_ASSETS.map((url) => precacheEssential(cache, url)));
    await ensurePdfStandardFonts(cache);
    await Promise.all(FIREBASE_MODULES.map(
      (url) => cacheFirebaseModuleGraph(cache, url)));
    /* Niente skipWaiting silenzioso con precache critico incompleto:
       si ritenta; se manca ancora qualcosa, il nuovo SW resta in
       attesa (il precedente continua a servire) invece di sostituirlo
       con una cache che offline non farebbe partire l'app. Alla
       prima installazione, senza SW precedente, l'attivazione
       avviene comunque e l'activate ritenta. */
    const criticalOk = await ensureCriticalPrecache(cache, "install");
    if (criticalOk) {
      await self.skipWaiting();
    } else {
      console.error(
        "[taccuino sw] skipWaiting rimandato: precache critico incompleto, " +
        "resta attivo il service worker precedente se presente.");
    }
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await ensurePdfStandardFonts(cache);
    /* Ultima verifica con retry anche in attivazione (es. prima
       installazione con rete caduta a meta' precache). */
    const criticalOk = await ensureCriticalPrecache(cache, "activate");
    if (criticalOk) {
      const names = await caches.keys();
      await Promise.all(names.filter((name) => name.startsWith("taccuino-offline-") && name !== CACHE_NAME).map((name) => caches.delete(name)));
    } else {
      /* Cache vecchie conservate: possono ancora contenere i moduli
         Firebase che qui mancano. */
      console.error(
        "[taccuino sw] attivazione con precache critico incompleto: " +
        "cache precedenti conservate, nuovo tentativo alla prossima installazione/attivazione.");
    }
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
  if (url.origin === "https://cdn.jsdelivr.net"
      && url.pathname.startsWith("/npm/jspdf@2.5.1/")) return true;
  /* Modulo campioni pianoforte: runtime cache (i file campione
     stanno nella CacheStorage dedicata di piano.html, che
     sopravvive ai cambi versione shell). */
  if (url.origin === "https://esm.sh"
      && url.pathname.startsWith("/smplr@")) return true;
  if (url.origin === "https://unpkg.com"
      && url.pathname.startsWith("/smplr@")) return true;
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
  const url = new URL(request.url);
  /* Il loop Focus va servito intero dalla cache anche alle richieste
     Range degli elementi media: offline la scheda lettore deve
     partire comunque. Gli altri video restano non intercettati. */
  if (url.origin === self.location.origin
      && url.pathname.endsWith("/pioggia-focus.mp4")) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(request, { ignoreSearch: true });
      if (cached) return cached;
      const fresh = await fetch(request.url);
      if (fresh && fresh.ok) {
        try { await cache.put(request.url, fresh.clone()); } catch (_) {}
      }
      return fresh;
    })());
    return;
  }
  if (request.headers.has("range")) return;
  if (url.origin === self.location.origin
      && url.pathname.endsWith("/manifest.json")) return;
  const pdfFontIndex = pdfStandardFontIndex(url);
  if (pdfFontIndex >= 0) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(PDF_STANDARD_FONT_URLS[pdfFontIndex]);
      if (cached) return cached;
      try {
        const decoded = await decodePdfStandardFont(cache, pdfFontIndex);
        if (decoded) return decoded;
      } catch (_) {}
      return fetch(request);
    })());
    return;
  }
  /* Solo due navigazioni sono pagine dell'app, ciascuna con la SUA
     chiave di cache: la shell (./ o index.html, anche con query tipo
     ?pagina=/?azione=) e piano.html (iframe, ?u=<utente>). Prima
     ogni navigazione same-origin veniva salvata sotto APP_SHELL:
     aprire il piano avvelenava la shell e offline si riapriva il
     piano al posto del taccuino. Altre navigazioni: browser. */
  const navigationKey = request.mode === "navigate"
    && url.origin === self.location.origin
    ? (url.pathname === SCOPE_PATH
        || url.pathname === `${SCOPE_PATH}index.html`
        ? APP_SHELL
        : url.pathname === `${SCOPE_PATH}piano.html`
          ? PIANO_PAGE
          : null)
    : null;
  if (request.mode === "navigate" && !navigationKey) return;
  if (!navigationKey && !isCacheableAsset(url)) return;

  if (navigationKey) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(navigationKey, { ignoreSearch: true });
      const update = fetch(request, { cache: "no-cache" })
        .then(async (fresh) => {
          /* Fresh non ok (404/500): mai servita ne' salvata al posto
             di una copia in cache valida. E mai salvare una risposta
             sotto una chiave diversa dalla sua pagina (redirect
             inclusi): la chiave deve corrispondere al pathname
             finale, con ./ equivalente a index.html per la shell. */
          if (!fresh || !fresh.ok) return null;
          const finalPath = fresh.url ? new URL(fresh.url).pathname : "";
          const matchesKey = navigationKey === APP_SHELL
            ? (finalPath === SCOPE_PATH
              || finalPath === `${SCOPE_PATH}index.html`)
            : finalPath === `${SCOPE_PATH}piano.html`;
          if (matchesKey) {
            try { await cache.put(navigationKey, fresh.clone()); } catch (_) {}
          }
          return fresh;
        })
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
