// ====================================================
// OFFLINE MODE for the attendance scanner (a "service worker").
// The browser keeps its own copy of the page, the QR reader, the sounds, the fonts, the icons and the pictures,
// so the scanner opens even without internet. Put this file next to index.html on GitHub.
//   - The page itself (index.html, css/style.css, js/script.js): the newest version from the internet first;
//     the saved copy only when there is no internet. So updates on GitHub still arrive.
//   - The QR reader, Bootstrap, the fonts, the sounds and the pictures: the saved copy first (they rarely change).
//   - The Google Sheet (scans, numbers, logos): never kept here. Scans made offline wait on the device as before.
// When this file changes, raise the version below so devices take the new list.
// ====================================================
// All sites of one GitHub account share the browser's storage, so a copy published elsewhere (DEV) names its saved files after its own folder
// and never deletes those of the published scanner.
const COA_HOME = new URL("./", self.location).pathname, COA_MINE = COA_HOME === "/attendance-scanner/" ? "coa-scanner-" : "coa-scanner@" + COA_HOME + ":";
const COA_CACHE = COA_MINE + "v11";

// saved when the scanner is first opened with internet
const COA_CORE = [
  "./",
  "index.html",
  "css/style.css",
  "js/script.js",
  "assets/sounds/barcode_sound_effect_1.mp3",
  "assets/sounds/errorsound.wav",
  "assets/sounds/chime.mp3",
  "assets/sounds/beep.mp3",
  "assets/sounds/ding.mp3",
  "assets/icons/favicon.png",
  "assets/icons/apple-touch-icon.png",
  "assets/background/coafacade.png",
  "https://cdnjs.cloudflare.com/ajax/libs/html5-qrcode/2.3.8/html5-qrcode.min.js",
  "https://cdn.jsdelivr.net/npm/bootstrap@5.3.3/dist/css/bootstrap.min.css",
  "https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&family=Merriweather:wght@700;900&display=swap"
];
// files from the internet that may be kept (the QR reader, Bootstrap, the fonts)
const COA_KEEP_HOSTS = ["cdnjs.cloudflare.com", "cdn.jsdelivr.net", "fonts.googleapis.com", "fonts.gstatic.com"];

self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(COA_CACHE).then(cache => Promise.all(COA_CORE.map(url =>
      cache.add(new Request(url, { cache: "reload" })).catch(() => { /* one missing file does not stop the rest */ })
    ))).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith(COA_MINE) && k !== COA_CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function coaPut_(req, res) {
  if (!res || (res.status !== 200 && res.type !== "opaque")) return res;
  const copy = res.clone();
  caches.open(COA_CACHE).then(c => c.put(req, copy)).catch(() => {});
  return res;
}

self.addEventListener("fetch", event => {
  const req = event.request;
  if (req.method !== "GET") return;                                              // scans are sent by the page, not kept here
  const url = new URL(req.url);
  if (/(^|\.)script\.google(usercontent)?\.com$/.test(url.hostname)) return;     // the Google Sheet: always live
  const sameSite = url.origin === self.location.origin;
  if (!sameSite && COA_KEEP_HOSTS.indexOf(url.hostname) < 0) return;

  const isPage = req.mode === "navigate" || (sameSite && /\.(html|css|js)$/.test(url.pathname)) || (sameSite && url.pathname.endsWith("/"));
  if (isPage) {
    // the newest page first; the saved copy without internet (a page opened with ?scriptUrl=... matches the saved index.html)
    event.respondWith(
      fetch(req).then(res => coaPut_(req, res)).catch(() =>
        caches.match(req, { ignoreSearch: true }).then(hit => hit ||
          (req.mode === "navigate" ? caches.match("index.html", { ignoreSearch: true }).then(h => h || caches.match("./")) : undefined)))
    );
    return;
  }
  // the QR reader, fonts, sounds and pictures: the saved copy first, kept fresh from the internet in the background
  event.respondWith(
    caches.match(req).then(hit => {
      const live = fetch(req).then(res => coaPut_(req, res)).catch(() => hit);
      return hit || live;
    })
  );
});
