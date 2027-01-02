/* Taccuino - cache offline della pagina, dei moduli Firebase e delle
   risorse essenziali. v37 offline + v36 push: shell servita subito
   dalla cache e aggiornata in background. */
const CACHE_NAME = "taccuino-offline-shell-v158";
/* Copertine Spotify in cache dedicata: sopravvivono ai cambi
   versione della shell, cosi' pillole e anteprime non lampeggiano
   riscaricando la foto a ogni apertura/re-render. */
const SPOTIFY_COVER_CACHE = "taccuino-spotify-covers-v1";
const SPOTIFY_COVER_LIMIT = 240;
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
  new URL("./icon-180.PNG.b64", self.registration.scope).href,
  new URL("./focus-cronometro.png.b64", self.registration.scope).href,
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
  for (const rel of ["./piano.html", "./jspdf.umd.min.js", "./smplr.mjs",
      "./pdfjs/pdf.min.mjs", "./pdfjs/pdf.worker.min.mjs"]) {
    const url = new URL(rel, self.registration.scope).href;
    if (!await cache.match(url)) missing.push(url);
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

function isSpotifyCoverUrl(url) {
  return url.protocol === "https:"
    && /(^|\.)scdn\.co$|(^|\.)spotifycdn\.com$/.test(url.hostname);
}

async function pruneSpotifyCoverCache(cache) {
  try {
    const keys = await cache.keys();
    if (keys.length <= SPOTIFY_COVER_LIMIT) return;
    await Promise.all(keys.slice(0, keys.length - SPOTIFY_COVER_LIMIT)
      .map((request) => cache.delete(request)));
  } catch (_) {}
}

async function spotifyCoverResponse(event, request) {
  const cache = await caches.open(SPOTIFY_COVER_CACHE);
  const cached = await cache.match(request, { ignoreSearch: true });
  /* Cache-first puro: URL CDN immutabili. Niente fetch di
     aggiornamento a ogni richiesta (rete/decodifica inutili e
     possibili lampeggi durante lo scroll). */
  if (cached) return cached;
  try {
    const fresh = await fetch(request);
    if (fresh && (fresh.ok || fresh.type === "opaque")) {
      event.waitUntil((async () => {
        try {
          await cache.put(request, fresh.clone());
          await pruneSpotifyCoverCache(cache);
        } catch (_) {}
      })());
    }
    return fresh;
  } catch (_) {
    return Response.error();
  }
}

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


/* v124 Focus live: stream AAC senza durata (come una radio) servito
   dal service worker, cosi' iPhone/iPad non disegnano linea ne'
   tempo rimanente del loop pioggia finito. I frame pioggia sono
   estratti dal pioggia-focus.mp4 precachato (offline incluso);
   quando l'audio Focus e' spento vengono serviti frame AAC
   silenziosi veri, perche' iOS ignora il volume dell'elemento e
   la pioggia a volume 0.001 si sentiva. Il toggle arriva via
   postMessage e cambia contenuto senza cambiare sorgente, cosi'
   scheda blocco, cronometro e pulsanti non si perdono. */
let focusLiveSilent = true;
/* v127: dopo Termina il client disattiva HLS; eventuali poll iOS
   residui su playlist/segmenti ricevono 410 invece di tenere viva
   la sessione. Una nuova sessione Focus lo riattiva via messaggio. */
let focusLiveActive = true;
let focusRainFramesPromise = null;
const FOCUS_SILENT_FRAME = new Uint8Array([
  0xff, 0xf1, 0x50, 0x80, 0x01, 0xbf, 0xfc, 0x21,
  0x10, 0x00, 0x00, 0x00, 0x1c
]);
self.addEventListener("message", (event) => {
  const data = event.data || {};
  if (data.type === "taccuino-focus-live-audio") {
    focusLiveSilent = Boolean(data.silent);
    if (typeof data.active === "boolean") {
      focusLiveActive = data.active;
    }
  }
});
function focusBoxChildren(view, start, end) {
  const boxes = [];
  let offset = start;
  while (offset + 8 <= end) {
    let size = view.getUint32(offset);
    const type = String.fromCharCode(
      view.getUint8(offset + 4), view.getUint8(offset + 5),
      view.getUint8(offset + 6), view.getUint8(offset + 7));
    let header = 8;
    if (size === 1) {
      size = Number(view.getBigUint64(offset + 8));
      header = 16;
    } else if (size === 0) {
      size = end - offset;
    }
    if (size < header || offset + size > end) break;
    boxes.push({ type, start: offset, content: offset + header, end: offset + size });
    offset += size;
  }
  return boxes;
}
function focusFindBox(view, start, end, path) {
  let boxes = focusBoxChildren(view, start, end);
  for (const type of path) {
    const box = boxes.find((b) => b.type === type);
    if (!box) return null;
    if (type === path[path.length - 1]) return box;
    boxes = focusBoxChildren(view, box.content, box.end);
  }
  return null;
}
async function loadFocusRainFrames() {
  if (focusRainFramesPromise) return focusRainFramesPromise;
  focusRainFramesPromise = (async () => {
    const cache = await caches.open(CACHE_NAME);
    const url = new URL("./pioggia-focus.mp4", self.registration.scope).href;
    let response = await cache.match(url, { ignoreSearch: true });
    if (!response) response = await fetch(url);
    if (!response || !response.ok) throw new Error("pioggia non disponibile");
    const buffer = await response.arrayBuffer();
    const view = new DataView(buffer);
    const moov = focusFindBox(view, 0, buffer.byteLength, ["moov"]);
    if (!moov) throw new Error("moov assente");
    const traks = focusBoxChildren(view, moov.content, moov.end)
      .filter((b) => b.type === "trak");
    for (const trak of traks) {
      const hdlr = focusFindBox(view, trak.content, trak.end, ["mdia", "hdlr"]);
      if (!hdlr) continue;
      const handler = String.fromCharCode(
        view.getUint8(hdlr.content + 8), view.getUint8(hdlr.content + 9),
        view.getUint8(hdlr.content + 10), view.getUint8(hdlr.content + 11));
      if (handler !== "soun") continue;
      const stbl = focusFindBox(view, trak.content, trak.end,
        ["mdia", "minf", "stbl"]);
      if (!stbl) continue;
      const child = (type) => focusBoxChildren(view, stbl.content, stbl.end)
        .find((b) => b.type === type);
      const stsz = child("stsz"), stsc = child("stsc");
      const stco = child("stco") || child("co64");
      if (!stsz || !stsc || !stco) continue;
      const fixedSize = view.getUint32(stsz.content + 4);
      const sampleCount = view.getUint32(stsz.content + 8);
      const sizes = [];
      for (let i = 0; i < sampleCount; i += 1) {
        sizes.push(fixedSize || view.getUint32(stsz.content + 12 + i * 4));
      }
      const chunkCount = view.getUint32(stco.content + 4);
      const chunkOffsets = [];
      for (let i = 0; i < chunkCount; i += 1) {
        chunkOffsets.push(stco.type === "co64"
          ? Number(view.getBigUint64(stco.content + 8 + i * 8))
          : view.getUint32(stco.content + 8 + i * 4));
      }
      const stscCount = view.getUint32(stsc.content + 4);
      const stscEntries = [];
      for (let i = 0; i < stscCount; i += 1) {
        stscEntries.push({
          firstChunk: view.getUint32(stsc.content + 8 + i * 12),
          samplesPerChunk: view.getUint32(stsc.content + 12 + i * 12)
        });
      }
      const offsets = [];
      let sampleIndex = 0;
      for (let chunk = 1; chunk <= chunkCount && sampleIndex < sampleCount; chunk += 1) {
        let perChunk = stscEntries[0] ? stscEntries[0].samplesPerChunk : 1;
        for (const entry of stscEntries) {
          if (entry.firstChunk <= chunk) perChunk = entry.samplesPerChunk;
        }
        let offset = chunkOffsets[chunk - 1];
        for (let i = 0; i < perChunk && sampleIndex < sampleCount; i += 1) {
          offsets.push(offset);
          offset += sizes[sampleIndex];
          sampleIndex += 1;
        }
      }
      if (offsets.length !== sampleCount) continue;
      /* AAC LC 44,1 kHz stereo (configurazione del loop pioggia):
         header ADTS per campione, frame indipendenti ripetibili. */
      const frames = offsets.map((offset, i) => {
        const payload = new Uint8Array(buffer, offset, sizes[i]);
        const frameLength = payload.length + 7;
        const frame = new Uint8Array(frameLength);
        frame[0] = 0xff;
        frame[1] = 0xf1;
        frame[2] = 0x50;
        frame[3] = 0x80 | ((frameLength >> 11) & 0x03);
        frame[4] = (frameLength >> 3) & 0xff;
        frame[5] = ((frameLength & 0x07) << 5) | 0x1f;
        frame[6] = 0xfc;
        frame.set(payload, 7);
        return frame;
      });
      if (frames.length) return frames;
    }
    throw new Error("traccia audio pioggia non trovata");
  })().catch((error) => {
    focusRainFramesPromise = null;
    throw error;
  });
  return focusRainFramesPromise;
}
async function focusLiveResponse() {
  const frames = await loadFocusRainFrames();
  const frameMs = 1024 / 44.1;
  let index = 0;
  let sent = 0;
  let startedAt = Date.now();
  let cancelled = false;
  const stream = new ReadableStream({
    async pull(controller) {
      if (cancelled) return;
      /* Ritmo reale con circa mezzo secondo di anticipo: mai
         scaricare tutto subito (Safari lo leggerebbe come file
         finito) e toggle pioggia/silenzio rapido. */
      const target = Math.floor((Date.now() - startedAt) / frameMs) + 22;
      if (sent >= target) {
        await new Promise((resolve) => setTimeout(resolve, 90));
        if (cancelled) return;
      }
      const batchCount = Math.max(4, Math.min(26, target - sent));
      let total = 0;
      const batch = [];
      for (let i = 0; i < batchCount; i += 1) {
        const frame = focusLiveSilent
          ? FOCUS_SILENT_FRAME
          : frames[index % frames.length];
        index += 1;
        sent += 1;
        batch.push(frame);
        total += frame.length;
      }
      const chunk = new Uint8Array(total);
      let at = 0;
      for (const frame of batch) {
        chunk.set(frame, at);
        at += frame.length;
      }
      try { controller.enqueue(chunk); } catch (_) { cancelled = true; }
    },
    cancel() { cancelled = true; }
  }, { highWaterMark: 1 });
  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "audio/aac",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    }
  });
}


/* v125: su iPhone lo stream AAC progressivo non partiva e il
   ripiego silenzioso finito da 30 s ridisegnava linea/rimanente.
   Apple riceve quindi HLS live nativo generato dal service worker:
   playlist senza ENDLIST, finestra scorrevole di circa 6 s (sotto
   la soglia DVR), segmenti AAC packed-audio. I frame sono gli
   stessi pioggia/silenzio vero; il toggle cambia i segmenti
   successivi senza cambiare sorgente. Offline: pioggia precachata.
   v129: segmenti da circa 1 s e partenza circa 4 s dietro il bordo
   live. Con segmenti da 2 s e partenza a -2 s il lettore iOS era
   incollato al bordo live e disegnava la freccia avanti (nexttrack
   = Termina) grigia/non toccabile mentre il Focus scorreva; dopo
   la pausa, restando indietro rispetto al bordo, la stessa freccia
   diventava toccabile (foto Chiara 2027-01-01). Stando stabilmente
   dietro il bordo, avanti resta bianco e Termina funziona subito
   senza pausa preliminare; il toggle pioggia/silenzio lato client
   salta vicino al bordo per non aspettare i 4 s di margine. */
const FOCUS_HLS_FRAMES_PER_SEGMENT = 43;
const FOCUS_HLS_SEGMENT_SECONDS =
  FOCUS_HLS_FRAMES_PER_SEGMENT * 1024 / 44100;
const FOCUS_HLS_WINDOW_SEGMENTS = 6;
function focusHlsCurrentSequence(now = Date.now()) {
  return Math.floor(now / (FOCUS_HLS_SEGMENT_SECONDS * 1000));
}
function focusHlsPlaylistResponse() {
  const current = focusHlsCurrentSequence();
  const first = current - FOCUS_HLS_WINDOW_SEGMENTS + 1;
  const lines = [
    "#EXTM3U",
    "#EXT-X-VERSION:3",
    "#EXT-X-TARGETDURATION:1",
    `#EXT-X-MEDIA-SEQUENCE:${first}`,
    "#EXT-X-START:TIME-OFFSET=-4.0,PRECISE=YES"
  ];
  for (let seq = first; seq <= current; seq += 1) {
    lines.push(`#EXTINF:${FOCUS_HLS_SEGMENT_SECONDS.toFixed(3)},`);
    lines.push(`focus-live/segment-${seq}.aac`);
  }
  return new Response(lines.join("\n") + "\n", {
    status: 200,
    headers: {
      "Content-Type": "application/vnd.apple.mpegurl",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    }
  });
}
async function focusHlsSegmentResponse(sequence) {
  const frames = await loadFocusRainFrames();
  const batch = [];
  let total = 0;
  for (let i = 0; i < FOCUS_HLS_FRAMES_PER_SEGMENT; i += 1) {
    const absolute = sequence * FOCUS_HLS_FRAMES_PER_SEGMENT + i;
    const frame = focusLiveSilent
      ? FOCUS_SILENT_FRAME
      : frames[((absolute % frames.length) + frames.length) % frames.length];
    batch.push(frame);
    total += frame.length;
  }
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const frame of batch) {
    bytes.set(frame, at);
    at += frame.length;
  }
  return new Response(bytes, {
    status: 200,
    headers: {
      "Content-Type": "audio/aac",
      "Content-Length": String(bytes.length),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    }
  });
}
async function focusArtwork180Response(b64Name) {
  const cache = await caches.open(CACHE_NAME);
  const b64Url = new URL("./" + (b64Name || "icon-180.PNG.b64"), self.registration.scope).href;
  let encoded = await cache.match(b64Url);
  if (!encoded) {
    encoded = await fetch(b64Url, { cache: "reload" });
    if (!encoded.ok) return encoded;
    try { await cache.put(b64Url, encoded.clone()); } catch (_) {}
  }
  const text = (await encoded.text()).replace(/\s+/g, "");
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Response(bytes, {
    status: 200,
    headers: {
      "Content-Type": "image/png",
      "Content-Length": String(bytes.length),
      "Cache-Control": "public, max-age=31536000, immutable"
    }
  });
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  /* Video: richieste Range non intercettate. Offline il video puo' non
     partire: Respiro/Focus restano usabili con fondo e testi (degrado
     elegante lato app), senza precache pesante degli mp4. */
  const url = new URL(request.url);
  if (isSpotifyCoverUrl(url)) {
    event.respondWith(spotifyCoverResponse(event, request));
    return;
  }
  if (url.origin === self.location.origin
      && url.pathname.endsWith("/icon-180.PNG")) {
    event.respondWith(focusArtwork180Response().catch(() =>
      new Response("", { status: 503 })));
    return;
  }
  if (url.origin === self.location.origin
      && url.pathname.endsWith("/focus-cronometro.png")) {
    event.respondWith(focusArtwork180Response("focus-cronometro.png.b64").catch(() =>
      new Response("", { status: 503 })));
    return;
  }
  if (url.origin === self.location.origin
      && url.pathname.endsWith("/focus-live.m3u8")) {
    event.respondWith(Promise.resolve(focusLiveActive
      ? focusHlsPlaylistResponse()
      : new Response("", { status: 410, headers: { "Cache-Control": "no-store" } })));
    return;
  }
  const focusSegment = url.origin === self.location.origin
    ? url.pathname.match(/\/focus-live\/segment-(\d+)\.aac$/)
    : null;
  if (focusSegment) {
    event.respondWith(focusLiveActive
      ? focusHlsSegmentResponse(Number(focusSegment[1]))
          .catch(() => new Response("", { status: 503 }))
      : Promise.resolve(new Response("", {
          status: 410, headers: { "Cache-Control": "no-store" }
        })));
    return;
  }
  if (url.origin === self.location.origin
      && url.pathname.endsWith("/focus-live.aac")) {
    event.respondWith(focusLiveActive
      ? focusLiveResponse().catch(() => new Response("", { status: 503 }))
      : Promise.resolve(new Response("", {
          status: 410, headers: { "Cache-Control": "no-store" }
        })));
    return;
  }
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
  /* v129 Raggruppamento: count>1 aggiorna la notifica esistente
     (stesso tag) senza nuovo suono/vibrazione. Il count arriva dal
     payload Worker; fallback dal testo per Worker non aggiornato. */
  let count = Math.max(1, Math.floor(Number(data.count) || 1));
  if (count === 1) {
    const m = body.match(/ha pubblicato (\d+) pagine/);
    if (m) count = Math.max(1, Number(m[1]) || 1);
  }
  event.waitUntil(self.registration.showNotification(title, {
    body,
    icon: new URL("./icon-192.PNG?v=2", self.registration.scope).href,
    badge: new URL("./icon-192.PNG?v=2", self.registration.scope).href,
    tag: typeof data.tag === "string" && data.tag ? data.tag : "taccuino-nuova-pagina",
    renotify: count <= 1,
    data: { entryId, url: targetUrl, count }
  }));
});

/* v129 Subscription scaduta/rinnovata dal browser: ri-sottoscrivi
   con le stesse opzioni e lascia la nuova subscription in una
   cache dedicata; la pagina, al prossimo ingresso dell'account
   proprietario, la salva nella propria mappa Firestore. Il SW non
   ha credenziali e non scrive dati di nessuno. */
self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil((async () => {
    const oldSubscription = event.oldSubscription || null;
    let newSubscription = event.newSubscription || null;
    if (!newSubscription && oldSubscription?.options) {
      try {
        newSubscription = await self.registration.pushManager.subscribe(
          oldSubscription.options);
      } catch (_) { newSubscription = null; }
    }
    if (!newSubscription) return;
    try {
      const cache = await caches.open("taccuino-push-pending-v1");
      const key = new URL("./__push_pending_subscription",
        self.registration.scope).href;
      await cache.put(key, new Response(JSON.stringify({
        oldEndpoint: oldSubscription?.endpoint || "",
        subscription: typeof newSubscription.toJSON === "function"
          ? newSubscription.toJSON() : newSubscription,
        at: Date.now()
      }), { headers: { "Content-Type": "application/json" } }));
    } catch (_) {}
    const windows = await self.clients.matchAll({
      type: "window", includeUncontrolled: true
    });
    windows.forEach((client) => client.postMessage(
      { type: "taccuino-push-subscription-changed" }));
  })());
});

self.addEventListener("notificationclick", (event) => {
  /* v129 scelta B: pulsanti Pausa/Riprendi/Termina della notifica
     Focus Android/PC. L'azione va alla finestra esistente senza
     portarla in primo piano; il tocco sul corpo apre l'app. La
     notifica resta finche' il Focus e' attivo (la chiude il client
     a Termina), quindi sui pulsanti non si chiude qui. */
  if (event.notification.data?.focusNotification) {
    const actionMap = {
      "focus-pause": "pause",
      "focus-resume": "play",
      "focus-stop": "nexttrack"
    };
    const action = actionMap[event.action] || "";
    event.waitUntil((async () => {
      const windows = await self.clients.matchAll({
        type: "window", includeUncontrolled: true
      });
      const scope = self.registration.scope;
      const existing = windows.find((client) => client.url.startsWith(scope));
      if (existing && action) {
        existing.postMessage({ type: "taccuino-focus-action", action });
        return;
      }
      if (existing) { await existing.focus(); return; }
      await self.clients.openWindow(
        new URL("./", self.registration.scope).href);
    })());
    return;
  }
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
