// ====================================================
// OFFLINE MODE for the attendance scanner (a "service worker"), and what lets it be installed as an app.
// The browser keeps its own copy of the page, the QR reader, the sounds and the pictures, so the scanner opens
// even without internet. Put this file next to index.html.
//   - The page itself (index.html, css/style.css, js/script.js): the newest version from the internet first
//     (waiting at most 4 seconds); the saved copy when there is no internet or it is slow. Updates still arrive.
//   - The QR reader, Bootstrap, the sounds and the pictures (all inside this folder): the saved copy first.
//   - The fonts (Google Fonts) are used only when a training's look asks for one: kept when loaded once; the default look uses the device's own fonts.
//   - The Google Sheet (scans, numbers, logos): never kept here. Scans made offline wait on the device.
// The files marked REQUIRED must all be saved for the installation of this version to succeed. If one cannot be
// saved (for example no internet at the first visit), the browser tries again at the next visit, so a half-saved
// scanner never replaces a working one.
// When any file of the scanner changes, raise the version below so devices take the new list.
// ====================================================
const COA_CACHE = "coa-scanner-v6";
const COA_PAGE_TIMEOUT_MS = 4000;

// REQUIRED: without these the scanner cannot start offline
const COA_REQUIRED = [
  "./",
  "index.html",
  "css/style.css",
  "js/config.js",
  "js/feedback.js",
  "js/db.js",
  "js/script.js",
  "js/local.js",
  "js/sync.js",
  "js/recovery.js",
  "js/ui.js",
  "manifest.webmanifest",
  "vendor/html5-qrcode.min.js",
  "vendor/bootstrap.min.css",
  "assets/sounds/barcode_sound_effect_1.mp3",
  "assets/sounds/errorsound.wav",
  "assets/sounds/chime.mp3",
  "assets/sounds/beep.mp3",
  "assets/sounds/ding.mp3",
  "assets/icons/icon-192.png",
  "assets/icons/icon-512.png",
  "assets/icons/maskable-192.png",
  "assets/icons/maskable-512.png",
  "assets/icons/apple-touch-icon.png",
  "assets/icons/favicon.png"
];
// OPTIONAL: nice to have (the background; fonts are kept as they are loaded)
const COA_OPTIONAL = [
  "assets/background/coafacade.png"
];
// files from the internet that may be kept (the fonts)
const COA_KEEP_HOSTS = ["fonts.googleapis.com", "fonts.gstatic.com"];

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(COA_CACHE);
    await cache.addAll(COA_REQUIRED.map(url => new Request(url, { cache: "reload" })));     // one failure = this version is not installed
    await Promise.all(COA_OPTIONAL.map(url => cache.add(new Request(url, { cache: "reload" })).catch(() => { /* optional */ })));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith("coa-scanner-") && k !== COA_CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function coaPut_(key, res) {
  if (!res || (res.status !== 200 && res.type !== "opaque")) return res;
  const copy = res.clone();
  caches.open(COA_CACHE).then(c => c.put(key, copy)).catch(() => {});
  return res;
}

// the page: the newest from the internet; the saved copy when offline or when the internet answers too slowly
function coaPageFirst_(req, isNavigation) {
  const key = isNavigation ? new Request(new URL("index.html", self.registration.scope).href) : req;   // every link of the scanner (?scriptUrl=...) shares one saved page
  const saved = () => caches.match(key, { ignoreSearch: true }).then(hit => hit || (isNavigation ? caches.match("./") : undefined));
  return new Promise(resolve => {
    let done = false;
    const finish = res => { if (!done && res) { done = true; resolve(res); } };
    const timer = setTimeout(() => { saved().then(finish); }, COA_PAGE_TIMEOUT_MS);
    fetch(req).then(res => {
      clearTimeout(timer);
      coaPut_(key, res);
      finish(res);
    }).catch(() => {
      clearTimeout(timer);
      saved().then(hit => { if (hit) finish(hit); else if (!done) { done = true; resolve(Response.error()); } });
    });
  });
}

self.addEventListener("fetch", event => {
  const req = event.request;
  if (req.method !== "GET") return;                                              // scans are sent by the page, not kept here
  const url = new URL(req.url);
  if (/(^|\.)script\.google(usercontent)?\.com$/.test(url.hostname)) return;     // the Google Sheet: always live
  const sameSite = url.origin === self.location.origin;
  if (!sameSite && COA_KEEP_HOSTS.indexOf(url.hostname) < 0) return;

  const isNavigation = req.mode === "navigate";
  const isPage = isNavigation || (sameSite && /\.(html|css|js|webmanifest)$/.test(url.pathname) && url.pathname.indexOf("/vendor/") < 0) || (sameSite && url.pathname.endsWith("/"));
  if (isPage) { event.respondWith(coaPageFirst_(req, isNavigation)); return; }

  // the QR reader, Bootstrap, fonts, sounds and pictures: the saved copy first, kept fresh from the internet in the background
  event.respondWith(
    caches.match(req).then(hit => {
      const live = fetch(req).then(res => coaPut_(req, res)).catch(() => hit || Response.error());
      return hit || live;
    })
  );
});
