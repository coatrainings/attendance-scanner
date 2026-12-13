// 1. Script URL: ?scriptUrl= (the training's link), else the one this device used last, else the default.
// Only a Google Apps Script web app address is accepted, so a crafted link cannot send scans, the security code or walk-in
// details to another server. The chosen address is remembered, so the installed app (which opens without the link's
// "?scriptUrl=...") goes back to the same training.
const urlParams = new URLSearchParams(window.location.search);
const COA_URL_OK = /^https:\/\/script\.google\.com\/(a\/macros\/[\w.-]+|macros)\/s\/[\w-]+\/exec$/;
const COA_URL_KEY = "coaScriptUrl";
const COA_URL_DEFAULT = "https://script.google.com/macros/s/AKfycbxCO3nqijuCoC3Cw-Oi9VMMWDSXnPZkCqYlRv_mhJ3AJr5_YKYPZBJ5IpUNeQO2souPfw/exec";
const SCRIPT_URL = (function () {
  const asked = (urlParams.get("scriptUrl") || "").trim();
  if (asked) {
    if (COA_URL_OK.test(asked)) { try { localStorage.setItem(COA_URL_KEY, asked); } catch (e) { /* this time only */ } return asked; }
    console.warn("The scriptUrl in the link is not a Google Apps Script web app address, so it was ignored.");
  }
  let kept = ""; try { kept = localStorage.getItem(COA_URL_KEY) || ""; } catch (e) { kept = ""; }
  return COA_URL_OK.test(kept) ? kept : COA_URL_DEFAULT;
})();

// Live preview inside the Coordinator Console (Customize Scanner): ?preview=1 shows sample data, uses no camera,
// sends nothing to the sheet and takes the look from the console (window messages) instead of the saved one
const COA_PREVIEW = urlParams.get("preview") === "1";

// 2. Secret Security Token (Must match SECRET_API_KEY in Code.gs)
const API_KEY = "COA_SEMINAR_2026_SECURE_TOKEN_9981";

const DEPLOYMENT_ID = (SCRIPT_URL.split("/s/")[1] || SCRIPT_URL).split("/")[0];
const QUEUE_STORAGE_KEY = "attendance_offline_queue_" + DEPLOYMENT_ID;
const COA_SYNC_LOG_KEY = "attendance_sync_log_" + DEPLOYMENT_ID;     // what happened to scans that were saved on the device (no names)
const COA_LASTSYNC_KEY = "attendance_last_sync_" + DEPLOYMENT_ID;
const COA_CFG = window.COA_SCANNER_CONFIG || {};                      // branding and version (js/config.js)
const COA_VERSION = String(COA_CFG.version || "dev");
const COA_ID_OK = /^[A-Za-z0-9_-]{1,40}$/;                            // what a participant code looks like once the number is taken out of it

// ---- INSTANT NAMES: this training's participant list kept on the device, so the name shows the moment a QR code is read.
// The sheet still checks and records every scan; its answer (Recorded, Late, Already Logged...) follows a moment later.
// The list is given once for the security code (unlocking Manual Check, or the lightning button), then kept up to date with a
// device key until two days after the training. Without it, the scanner simply waits for the sheet as before.
const COA_ROSTER_KEY = "coaRoster_" + DEPLOYMENT_ID;
let coaRoster = null;                 // { key, exp, at, map: { "14": { c: "K7Q2", n: "Juan D. Cruz", o: "Office" } } }
let coaScanSeq = 0;                   // the newest scan on this device (an older scan's answer does not replace the newer name)
function coaRosterLoad_() {
  coaRoster = null;
  try { const r = JSON.parse(localStorage.getItem(COA_ROSTER_KEY) || "null"); if (r && r.map && Number(r.exp) > Date.now()) coaRoster = r; else localStorage.removeItem(COA_ROSTER_KEY); } catch (e) { coaRoster = null; }
  coaRosterPaint_();
}
function coaRosterSave_(d) {
  const map = {};
  (Array.isArray(d.list) ? d.list : []).forEach(p => { if (p && p.i) map[String(p.i)] = { c: String(p.c || "").toUpperCase(), n: String(p.n || ""), o: String(p.o || "") }; });
  coaRoster = { key: String(d.key || ""), exp: Number(d.exp) || 0, at: Date.now(), map: map };
  try { localStorage.setItem(COA_ROSTER_KEY, JSON.stringify(coaRoster)); } catch (e) { /* this session only */ }
  coaRosterPaint_();
}
function coaRosterClear_() { coaRoster = null; try { localStorage.removeItem(COA_ROSTER_KEY); } catch (e) { /* gone */ } coaRosterPaint_(); }
// with the security code (first time) or the device key (updates); true when the list was received
async function coaRosterFetch_(pin) {
  if (COA_PREVIEW || !navigator.onLine) return false;
  if (!pin && !(coaRoster && coaRoster.key)) return false;
  const r = await postToBackend(pin ? { action: "roster", pin: pin } : { action: "roster", key: coaRoster.key });
  if (r && r.status === "success" && Array.isArray(r.list)) { coaRosterSave_(r); return true; }
  if (!pin && r && r.status === "error") coaRosterClear_();                     // the key expired or this is a new training: ask for the code again
  coaRosterWhy = (r && r.message) || "The sheet did not send the participant list.";
  return false;
}
let coaRosterWhy = "";                // the sheet's reason when the list could not be loaded
// the message after turning instant names on
function coaInstantResult_(ok) {
  if (ok) {
    const n = coaRoster ? Object.keys(coaRoster.map).length : 0;
    playSuccess(n + " participant" + (n === 1 ? "" : "s") + " loaded. Names now show the moment a QR code is read on this device.", { title: "Instant Names On", keep: true });
  } else {
    playError(coaRosterWhy || "The participant list could not be loaded. Try again in a moment.", { title: "Instant Names Not On", keep: true });
  }
}
function coaRosterRefresh_() { if (coaRoster) coaRosterFetch_().catch(() => { /* next time */ }); }
// "14-K7Q2" -> { id, name, office } when it is on the list and its check code is right
function coaRosterFind_(text) {
  if (!coaRoster || Number(coaRoster.exp) < Date.now()) return null;
  const m = /^(.+)-([A-Za-z0-9]{4})$/.exec(String(text || "").trim()); if (!m) return null;
  const id = m[1].trim(), p = coaRoster.map[id];
  return p && p.n && p.c === m[2].toUpperCase() ? { id: id, name: p.n, office: p.o } : null;
}
function coaRosterPaint_() {
  const b = document.getElementById("coa-instant"); if (!b) return;
  const on = !!coaRoster;
  b.classList.toggle("on", on);
  b.title = on ? "Instant names are on for this device (until " + new Date(coaRoster.exp).toLocaleDateString("en-US", { month: "short", day: "numeric" }) + "). Click to turn them off."
               : "Instant names: show the participant's name the moment the QR code is read. Click and type the security code once.";
  b.setAttribute("aria-pressed", on ? "true" : "false");
}
let coaInstantAsk = false;            // Manual Check was opened from the lightning button: close it once unlocked
function coaInstantClick_() {
  if (coaRoster) {
    if (window.confirm("Turn off instant names on this device? The scanner will wait for the sheet before showing a name.")) coaRosterClear_();
    return;
  }
  if (!navigator.onLine) { playError("Turning on instant names needs an internet connection."); return; }
  if (manualPin) {                                                              // Manual Check is already unlocked on this device
    coaRosterWhy = "";
    coaRosterFetch_(manualPin).then(coaInstantResult_).catch(() => { coaRosterWhy = "Connection problem. Try again in a moment."; coaInstantResult_(false); });
    return;
  }
  openManualModal();
  coaInstantAsk = true;
  const tt = document.getElementById("manual-title"); if (tt) tt.textContent = "Turn On Instant Names";
}

// ---- INSTALL AS AN APP (Chrome, Edge, Android: the browser's install prompt; iPhone and iPad: Add to Home Screen)
let coaInstallEvt = null;
function coaStandalone_() { try { return window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true; } catch (e) { return false; } }
function coaIos_() { return /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1); }
function coaInstallPaint_() {
  const b = document.getElementById("coa-install"); if (!b) return;
  b.hidden = COA_PREVIEW || coaStandalone_() || !(coaInstallEvt || coaIos_());
}
window.addEventListener("beforeinstallprompt", e => { e.preventDefault(); coaInstallEvt = e; coaInstallPaint_(); });
window.addEventListener("appinstalled", () => {
  coaInstallEvt = null; coaInstallPaint_();
  showScanResult({ kind: "success", title: "App Installed", msg: "The scanner is now on this device. Open it from the home screen, the desktop or the Start menu.", keep: true, sound: false });
  try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) { /* the browser decides */ }
});
async function coaInstallClick_() {
  if (coaInstallEvt) {
    const evt = coaInstallEvt; coaInstallEvt = null; coaInstallPaint_();
    try { evt.prompt(); await evt.userChoice; } catch (e) { /* closed */ }
    return;
  }
  if (coaIos_()) showScanResult({ kind: "info", title: "Install on iPhone or iPad", msg: "Tap the <b>Share</b> button in Safari, then choose <b>Add to Home Screen</b>.", keep: true, sound: false });
}

// Local Audio Elements & Status Badge
const successAudio = document.getElementById("scan-sound");
const errorAudio = document.getElementById("error-sound");
const queueBadge = document.getElementById("queue-status-badge");

// Global timer variable for clearing results
let resultDisplayTimeout = null;

// ---- Phase 3: scans are TRANSACTIONS in IndexedDB (js/db.js, js/local.js); js/sync.js sends them (js/config.js > backend).
// offlineQueue is only a MIRROR of the unconfirmed delivery rows, refreshed by CoaLocal.refreshMirror(); never written here.
// Each item: { lid (transaction ID), id (participant number), name, timestamp, station, mode, tries, lastError, lastTry, net, recovered, state, validation, foreign }
let offlineQueue = [];
let isSyncing = false;                                                    // true while CoaSync runs (painted by the status bar)
function coaNewLid_() { return (window.CoaLocal && CoaLocal.uuid) ? CoaLocal.uuid() : Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
let coaServerFail = false, coaLastSync = 0, coaSyncFailShown = false;
try { coaLastSync = Number(localStorage.getItem(COA_LASTSYNC_KEY)) || 0; } catch (e) { coaLastSync = 0; }
// the server answered a scan: the last synchronization time moves, and the server counts as reachable
function coaMarkSync_() {
  coaLastSync = Date.now(); coaServerFail = false;
  try { localStorage.setItem(COA_LASTSYNC_KEY, String(coaLastSync)); } catch (e) { /* this session only */ }
}
// a line in the synchronization log (IndexedDB "syncLog"; numbers only, no names)
function coaSyncLogAdd_(e) {
  if (window.CoaLocal) CoaLocal.addLog("tx", { txId: e.lid || "", outcome: e.outcome, message: String(e.msg || "").slice(0, 200) });
}
let coaStorageOk = true;                                                  // false when the local database could not be opened


// Network Status Listeners
window.addEventListener("online", updateNetworkUI);                     // js/sync.js starts a run when the connection returns
window.addEventListener("offline", updateNetworkUI);

// ====================================================
// PRIMARY SCAN & NETWORK ENGINE
// ====================================================

function onScanSuccess(decodedText, decodedResult) {
  // Cooldown Lock: Prevent rapid double-scans (also paused while the Manual Check-in window is open)
  if (window.isProcessingScan || manualOpen) return;
  window.isProcessingScan = true;

  coaSubmit_(decodedText, "camera");

  // Release camera cooldown lock after 3 seconds
  setTimeout(() => {
    window.isProcessingScan = false;
  }, 3000);
}

// One scan, from the camera, a handheld scanner or the typed-code box.
// Phase 3 order: (1) validate against the training package, if one is loaded; (2) WRITE the transaction to IndexedDB;
// (3) only then tell the operator. Online, the new transaction is sent at once and the server's answer is shown;
// offline (or when the server cannot be reached) the card says "Saved on This Device" - never "Recorded".
// If the write fails, the card says NOT SAVED and gives the paper procedure (SCANNER_RECOVERY_GUIDE.md §3).
async function coaSubmit_(decodedText, source) {
  // Clean raw scanned text (supports raw IDs and URLs containing ?id=)
  let scannedId = String(decodedText || "").trim();
  if (scannedId.includes("id=")) {
    scannedId = scannedId.split("id=")[1];
    if (scannedId.includes("&")) scannedId = scannedId.split("&")[0];
    scannedId = scannedId.trim();
  }
  if (!COA_ID_OK.test(scannedId)) { coaUnknownQr_(); return; }          // not a participant code (a web address, a long text): nothing is sent or saved
  if (/^\d+-[A-Za-z0-9]{4}$/.test(scannedId)) scannedId = scannedId.toUpperCase();

  const scanData = {
    lid: "", id: scannedId,
    timestamp: new Date().toISOString(),
    userAgent: navigator.userAgent + (source === "handheld" ? " [handheld scanner]" : source === "typed" ? " [typed code]" : ""),
    station: coaStation,
    mode: coaGate ? "break" : ""                                          // Breaks mode: Out / Back at the gate, not the log-in / log-out
  };
  scanData.seq = ++coaScanSeq;                                            // on this device only (not sent)
  if (coaLookup) {                                                        // My Attendance: this scan only shows the participant's record (never stored)
    coaLookupSet_(false);
    if (!navigator.onLine || COA_PREVIEW) { playError("No internet right now, so your attendance cannot be looked up. Please try again later or ask the coordinator.", { title: "My Attendance" }); return; }
    scanData.mode = "lookup";
    coaSetStatus_("busy", "Looking up…", "");
    sendScanToBackend(scanData);
    return;
  }
  if (COA_TEST) {                                                         // test mode: checked by the server, never stored (a test scan must never be sent later as a real one)
    if (navigator.onLine) sendScanToBackend(scanData); else coaTestOffline_(scanData);
    return;
  }

  const live = navigator.onLine && !!(window.CoaSync && CoaSync.network);
  const pkgName = window.CoaLocal ? CoaLocal.nameOf(CoaLocal.parseCode(scannedId).participantNo) : null;
  const hit = live ? (coaRosterFind_(scannedId) || null) : null;
  if (hit) coaShowPending_(hit);                                          // instant name; the answer replaces the line above it
  else if (live) coaSetStatus_("busy", "Recording…", "");

  let rec = { ok: false, error: new Error("The local database is not available.") };
  if (window.CoaLocal && coaStorageOk) {
    try { rec = await CoaLocal.recordScan({ code: scannedId, method: source || "camera", mode: coaGate ? "break" : "normal", station: coaStation, claim: live }); }
    catch (e) { rec = { ok: false, error: e }; }
  }
  if (!rec.ok) { coaStorageFailed_(scanData, rec.error, live); return; }
  scanData.lid = rec.tx.txId;
  const person = rec.person ? { id: rec.tx.participantNo, name: rec.person.name, office: rec.person.office } : (pkgName ? { id: rec.tx.participantNo, name: pkgName.name, office: pkgName.office } : (hit || { id: scannedId }));

  if (!rec.queued) { coaShowLocalDecision_(rec, person); return; }        // decided on this device against the package: saved for the record, not sent
  if (!live) { coaShowSaved_(scanData, person, rec); return; }

  let r;
  try { r = await CoaSync.sendNow(rec.tx.txId); } catch (e) { r = { outcome: "retry", net: true }; }
  coaShowSendResult_(scanData, person, rec, r);
}

// the scan is on the device; the server has not confirmed it
function coaShowSaved_(scanData, person, rec) {
  const why = rec && rec.validation === "valid" ? "Checked against this device's participant list. " : "";
  showScanResult({ kind: "local", state: "saved", person: person, recent: "offline", lid: scanData.lid,
    msg: why ? "<small>" + why + "It is sent automatically when the connection returns.</small>" : "" });
  updateNetworkUI();
}
// what the backend answered for a transaction that was just sent
function coaShowSendResult_(scanData, person, rec, r) {
  const older = scanData.seq !== coaScanSeq;
  if (r.outcome === "accepted" || r.outcome === "duplicate" || r.outcome === "rejected") {
    coaMarkSync_(); updateNetworkUI();
    const data = r.data && typeof r.data === "object" ? r.data : null;     // the prototype server's own answer (name, greeting, late)
    if (data) { coaShowServerAnswer_(scanData, data, older); return; }
    const o = { person: person, recent: true, lid: scanData.lid };
    if (r.outcome === "accepted") { if (older) showScanResult(Object.assign({ kind: "success", quiet: true, msg: "Recorded" }, o)); else playSuccess(r.message || "Attendance recorded.", o); }
    else if (r.outcome === "duplicate") showScanResult(Object.assign({ kind: "warn", state: "duplicate", msg: r.message || "", quiet: older }, o));
    else showScanResult(Object.assign({ kind: "error", msg: r.message || "Refused by the server.", code: r.code, quiet: older }, o));
    return;
  }
  coaServerFail = !!r.net && navigator.onLine; updateNetworkUI();
  if (older) { coaRecentAdd_({ name: person.name || "No. " + coaShownId_(scanData.id), status: "offline", note: "Waiting to be sent", lid: scanData.lid }); return; }
  coaShowSaved_(scanData, person, rec);
}
// a package-mode decision made on this device (the transaction is kept for the record and the exports, but not sent)
function coaShowLocalDecision_(rec, person) {
  const v = rec.validation, o = { person: person, recent: true, lid: rec.tx.txId };
  if (v === "duplicate-window") showScanResult(Object.assign({ kind: "warn", state: "localdup", msg: "" }, o));
  else if (v === "not-in-list") showScanResult(Object.assign({ kind: "error", state: "notreg", msg: "Participant No. " + coaShownId_(rec.tx.participantNo) + " is not in this training's package." }, o, { person: { id: rec.tx.participantNo } }));
  else if (v === "invalid-code") showScanResult(Object.assign({ kind: "error", state: "invalid", msg: "" }, o, { person: { id: rec.tx.participantNo } }));
  else if (v === "not-training-day") showScanResult(Object.assign({ kind: "error", state: "notday", msg: "" }, o));
  else showScanResult(Object.assign({ kind: "error", state: "pkgissue", msg: v === "package-expired" ? "The training package has expired." : "The training package is locked." }, o));
}
// The local write failed. Online, the scan is still sent directly (the SERVER's answer is then true); offline, nothing
// holds it: the operator is told plainly and given the paper procedure. Never "saved" without a confirmed write.
function coaStorageFailed_(scanData, err, live) {
  console.error("The scan could not be written to this device:", err);
  coaSay_("Warning: this device could not save the scan.", true);
  if (live && SCRIPT_URL) { scanData.unsaved = true; sendScanToBackend(scanData); return; }
  showScanResult({ kind: "error", state: "notsaved", person: { id: scanData.id }, recent: true, keep: true, persist: true,
    msg: "Participant No. <b>" + coaStrip_(coaShownId_(scanData.id)) + "</b> at <b>" + coaStrip_(new Date().toLocaleTimeString("en-US")) + "</b>" });
}

// a QR code that is not a participant code: said at once, never sent to the server and never kept in the queue
function coaUnknownQr_() {
  showScanResult({ kind: "error", state: "unknown", msg: "The QR code is not a participant code.", recent: true });
}
// the name at once, while the sheet records the scan
function coaShowPending_(p) {
  clearTimeout(coaStatusTimer); clearTimeout(coaPersonTimer);
  const nm = document.createElement("b"); nm.textContent = p.name;
  coaSetStatus_("busy", "Recording…", nm.outerHTML);
  coaSetPerson_({ id: p.id, name: p.name, office: p.office }, new Date(), "busy");
  coaStatusTimer = setTimeout(() => coaSetStatus_("idle", COA_IDLE.title, COA_IDLE.msg), 20000);   // if the sheet never answers
}
// test mode without internet: nothing is kept (a test scan must never be sent later as a real one)
function coaTestOffline_(scanData) {
  playError("Test mode: no internet, so the code could not be checked. Nothing was saved.", { title: "Test Scan — Offline", person: { id: scanData.id }, recent: true, test: true });
}

function onScanError(errorMessage) {
  // Ignore continuous frame-scan errors
}

// The request body of the prototype server (also built by the prototype adapter in js/sync.js)
function buildPayload(item) {
  return JSON.stringify({
    id: item.id,
    apiKey: API_KEY,
    userAgent: item.userAgent,
    timestamp: item.timestamp, // Server uses this as the real scan time
    station: item.station || "",
    mode: item.mode || ""
  });
}

// Direct request to the prototype server WITHOUT a local transaction. Used only for: My Attendance (a look-up, never
// recorded), test-mode scans (never stored), and the storage-failure fallback (scanData.unsaved).
function sendScanToBackend(scanData) {
  fetch(SCRIPT_URL, {
    method: "POST",
    mode: "cors",
    headers: { "Content-Type": "text/plain;charset=utf-8" },
    body: buildPayload(scanData)
  })
    .then(response => {
      if (!response.ok) throw new Error(`HTTP Error: ${response.status}`);
      return response.json();
    })
    .then(data => {
      if (scanData.mode === "lookup") {                                    // My Attendance: shown, never recorded
        if (data.status === "success" && data.lookup) { coaSetStatus_("idle", COA_IDLE.title, COA_IDLE.msg); coaLookupShow_(data); }
        else playError(data.message || "Your attendance could not be looked up.", { title: "My Attendance" });
        return;
      }
      coaMarkSync_(); updateNetworkUI();
      coaShowServerAnswer_(scanData, data, scanData.seq !== coaScanSeq);
      if (scanData.unsaved) coaSay_("The server recorded the scan, but this device could not keep a copy.", true);
    })
    .catch(err => {
      if (scanData.mode === "lookup") { playError("Your attendance could not be looked up (no connection). Please try again.", { title: "My Attendance" }); return; }
      console.warn("Direct request failed.", err);
      coaServerFail = navigator.onLine; updateNetworkUI();
      if (scanData.unsaved) {
        showScanResult({ kind: "error", state: "notsaved", person: { id: scanData.id }, recent: true, keep: true, persist: true,
          msg: "Participant No. <b>" + coaStrip_(coaShownId_(scanData.id)) + "</b> at <b>" + coaStrip_(new Date(scanData.timestamp).toLocaleTimeString("en-US")) + "</b>" });
      } else if (COA_TEST) coaTestOffline_(scanData);
    });
}
// the prototype server's answer on the card (shared by the live path and the direct requests)
function coaShowServerAnswer_(scanData, data, older) {
  if (data.breaks !== undefined) coaBreaksSet_(data.breaks);
  if (data.status === "success") {
    const o = { person: data.person || { id: scanData.id }, late: data.late, recent: typeof data.recent === "string" ? data.recent : true, test: !!data.test, lid: scanData.lid || "" };
    if (data.kind === "warn" || data.kind === "info") o.kind = data.kind;
    if (typeof data.title === "string") o.title = data.title;
    if (older) showScanResult(Object.assign({ kind: "success", msg: data.message, quiet: true }, o)); else playSuccess(data.message, o);
    refreshAttendanceCount();
    if (coaRoster && data.person && data.person.id) {                    // a walk-in added on another device, or details corrected in the Masterlist: the list on this device is refreshed
      const mine = coaRoster.map[String(data.person.id)];
      if (!mine || (data.person.name && mine.n && mine.n !== data.person.name && !data.short)) coaRosterRefresh_();
    }
  } else {
    const o = { person: data.person || coaRosterFind_(scanData.id) || { id: scanData.id }, recent: true, code: data.code, lid: scanData.lid || "" };
    if (older) showScanResult(Object.assign({ kind: "error", msg: data.message || "Scan not recorded", quiet: true }, o)); else playError(data.message || "ID Not Found or Cooldown Active", o);
  }
}

// kept for older callers: a scan that only this device holds is written through CoaLocal like any other
function saveToOfflineQueue(scanData) { return coaSubmit_(scanData.id, "camera"); }

// Sync Now and the automatic triggers: one run of js/sync.js (batches, per-transaction results, backoff).
// opts.manual: the "Sync Now" button (the result is always shown).
async function syncOfflineQueue(opts) {
  opts = opts && typeof opts === "object" && !(typeof Event !== "undefined" && opts instanceof Event) ? opts : {};
  if (COA_PREVIEW || !window.CoaSync) return;
  if (!CoaSync.network) {
    if (opts.manual) coaSyncFeedback_({ kind: "info", state: "pending", title: "File Exchange", msg: "This scanner hands scans over by file. Open Coordinator Tools > Backup and Recovery and save the Scan File." }, true);
    return;
  }
  if (!navigator.onLine) {
    if (opts.manual) coaSyncFeedback_({ kind: "warn", state: "warn", title: "No Connection", msg: "There is no internet connection. The scans stay on this device and are sent when it returns." }, true);
    return;
  }
  if (opts.manual && window.CoaLocal) {                                  // a coordinator's Sync Now also retries failed scans at once
    const failed = offlineQueue.filter(x => x.state === "failed").map(x => x.lid);
    if (failed.length) await CoaLocal.retry(failed);
  }
  let sum = null;
  try { sum = await CoaSync.run({ manual: !!opts.manual }); } catch (e) { console.error("Synchronization run failed:", e); }
  updateNetworkUI();
  if (sum && sum.busy && opts.manual) coaSyncFeedback_({ kind: "info", state: "pending", msg: "Sending is already in progress." }, true);
}
// what a finished run (automatic or Sync Now) tells the operator; registered with CoaSync.onRun at start
function coaReportRun_(sum) {
  const opts = { manual: !!sum.manual };
  updateNetworkUI();
  const s1 = n => n + " scan" + (n === 1 ? "" : "s"), left = offlineQueue.filter(x => x.state !== "rejected").length, bad = offlineQueue.filter(x => x.state === "rejected").length;
  if (sum.sent === 0 && !left && !bad) { if (opts.manual) coaSyncFeedback_({ kind: "success", state: "synced", msg: "Nothing is waiting: every scan on this device has been sent." }, true); return; }
  if (sum.accepted || sum.duplicate) coaMarkSync_();
  const ok = sum.accepted + sum.duplicate;
  if ((sum.failed || sum.stoppedBy === "network" || sum.stoppedBy === "error") && !ok) {   // nothing got through: the connection or the server is the problem
    coaServerFail = sum.stoppedBy === "network";
    updateNetworkUI();
    if (!coaSyncFailShown || opts.manual) {
      coaSyncFailShown = true;
      const first = offlineQueue.find(x => x.lastError && x.state === "failed");
      coaSyncFeedback_({ kind: "error", state: "syncfail", msg: (first ? first.lastError + " " : "") + s1(left) + " still waiting on this device. The scanner retries by itself.", keep: true }, opts.manual);
    }
    return;
  }
  if (sum.failed || sum.rejected) {                                       // a partial result: told per outcome, never as full success
    coaSyncFailShown = false;
    coaSyncFeedback_({ kind: "warn", state: "warn", title: "Synchronization Finished with Problems", keep: true,
      msg: s1(ok) + " confirmed by the server" + (sum.duplicate ? " (" + sum.duplicate + " already recorded)" : "") + "." +
        (sum.rejected ? " " + s1(sum.rejected) + " refused by the server: see Coordinator Tools > Synchronization Review." : "") +
        (sum.failed ? " " + s1(sum.failed) + " not accepted this time; the scanner retries by itself." : "") }, opts.manual);
    refreshAttendanceCount();
    return;
  }
  coaSyncFailShown = false;
  if (!sum.sent) { if (opts.manual && bad) coaSyncFeedback_({ kind: "warn", state: "warn", title: "Review Needed", msg: s1(bad) + " refused by the server " + (bad === 1 ? "needs" : "need") + " a coordinator's review: Coordinator Tools > Synchronization Review." }, true); return; }
  coaSyncFeedback_({ kind: sum.rejected ? "warn" : "success", state: sum.rejected ? "warn" : "synced", title: sum.rejected ? "Synchronization Finished with Problems" : undefined,
    msg: `${s1(sum.accepted + sum.duplicate)} confirmed by the server${sum.duplicate ? " (" + sum.duplicate + " were already recorded)" : ""}.` +
      (sum.rejected ? ` ${s1(sum.rejected)} refused by the server: see Coordinator Tools > Synchronization Review.` : "") + (left ? ` ${s1(left)} still waiting.` : ""), keep: true }, opts.manual);
  refreshAttendanceCount();
}
// A synchronization message goes on the big card only when the card is idle (or the coordinator pressed Sync Now),
// so it never covers a participant's result at the door. It always updates the status chips and the screen reader.
function coaSyncFeedback_(o, force) {
  const card = coaEl("scan-status");
  if (force || (card && card.classList.contains("idle"))) { showScanResult(o); return; }
  coaSay_(coaPlain_((COA_STATES[o.state] || {}).title + ". " + o.msg), o.state === "syncfail");
}

// ====================================================
// UI & AUDIO FEEDBACK HELPERS
// ====================================================

let COA_SOUND = true;                                               // the console can turn the scan sounds off
// sound is played by showScanResult from the state of the result (feedback.js)
function playSuccess(msg, o) { showScanResult(Object.assign({ kind: "success", msg: msg }, o || {})); }
function playError(msg, o) { showScanResult(Object.assign({ kind: "error", msg: msg }, o || {})); }

// ---- the result of a scan on the left of the screen: the colored card (what happened) and the participant's details
const COA_IDLE = { title: "Ready to Scan", msg: "Show the QR code to the camera." };
let coaStatusTimer = null, coaPersonTimer = null, COA_RESULT_MS = 5000;
function coaEl(id) { return document.getElementById(id); }
function coaStrip_(html) { const d = document.createElement("div"); d.innerHTML = String(html || ""); return (d.textContent || "").replace(/\s+/g, " ").trim(); }
// only the simple formatting the sheet sends (bold, small, line breaks) is kept
function coaSafeHtml_(html) {
  return String(html || "").replace(/<(?!\/?(strong|b|small|br)\s*\/?>)[^>]*>/gi, "");
}
function coaWhen_(d) {
  d = d || new Date();
  return d.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" }) + " • " + d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", second: "2-digit" });
}
// a title for the messages of the sheet that have none
function coaTitleFor_(kind, msg) {
  const t = coaStrip_(msg);
  if (kind === "success") return "Attendance Recorded";
  if (/already logged/i.test(t)) return "Already Logged";
  if (/not found|not in the masterlist/i.test(t)) return "Participant Not Registered";
  if (/not valid/i.test(t)) return "Invalid QR Code";
  if (/internet|connection/i.test(t)) return "Connection Problem";
  return kind === "warn" ? "Please Note" : "Scan Not Recorded";
}
// the card: kind (color family), title, the message (simple HTML), and the state (icon and badge)
function coaSetStatus_(kind, title, msgHtml, state) {
  const card = coaEl("scan-status"); if (!card) return;
  const key = state && COA_STATES[state] ? state : (COA_KIND_STATE[kind] || "info"), st = COA_STATES[key];
  card.className = "status-card " + st.kind;
  card.setAttribute("data-state", key);
  void card.offsetWidth; if (st.kind !== "idle") card.classList.add("pop");
  const use = coaEl("st-use"); if (use) use.setAttribute("href", "#" + st.icon);
  const badge = coaEl("st-badge"); if (badge) badge.textContent = st.badge;
  coaEl("st-title").textContent = title;
  coaEl("st-msg").innerHTML = msgHtml;
}
// where in the training we are now: the session in progress, from the Course Agenda (Customize Scanner)
function coaSessionText_() {
  const now = coaMinNow_(), cur = COA_PROG.filter(x => x.s <= now && now < x.e).pop();
  return cur ? cur.t : "No session listed";
}
function coaSetPerson_(p, when, state) {
  const nm = coaEl("pi-name"), of = coaEl("pi-office"), tm = coaEl("pi-time"); if (!nm) return;
  const idEl = coaEl("pi-id"), stEl = coaEl("pi-status"), seEl = coaEl("pi-session");
  const box = document.querySelector(".pinfo"); if (box) box.classList.toggle("waiting", !p);   // waiting: the evaluation QR may show here (last day)
  if (!p) {
    nm.textContent = "Waiting for a scan"; nm.classList.add("waiting");
    of.textContent = "—"; tm.textContent = "—";
    if (idEl) idEl.textContent = "—"; if (stEl) stEl.textContent = "—"; if (seEl) seEl.textContent = "—";
    return;
  }
  nm.classList.remove("waiting");
  const shownId = String(p.id || "").replace(/^(\d+)-[A-Za-z0-9]{4}$/, "$1");        // "14-K7Q2" (QR with check code) is shown as 14
  nm.textContent = p.name || ("Participant No. " + (shownId || "?"));
  if (idEl) idEl.textContent = shownId || "—";
  of.textContent = p.office || "—";
  tm.textContent = when ? coaWhen_(when) : coaWhen_();
  const st = COA_STATES[state] || null;
  if (stEl) stEl.textContent = st ? (st.status || st.title) : "Recorded";
  if (seEl) seEl.textContent = coaSessionText_();
}
// o: { kind: success | error | warn | info | local, state (see feedback.js), title, msg (simple HTML from the sheet),
//      person: { id, name, office }, keep, quiet, recent, lid, sound: false }
function showScanResult(o) {
  o = o || {};
  let msg = String(o.msg || "");
  const rawKind = o.kind || "success";
  let state = coaClassify_(rawKind, o.title, msg, o);
  let title = o.title || "";
  if (o.late && typeof o.late === "object" && (state === "success" || state === "late" || state === "test")) {     // the first scan of the day came after the log-in time and its grace period
    state = o.test ? "test" : "late";
    title = o.test ? "Test Scan — Late (Not Recorded)" : "Recorded — Late";
    msg += "<br><small>Arrived " + coaStrip_(o.late.at) + " • log-in time " + coaStrip_(o.late.start) + "</small>";
    if (o.late.note) msg += "<br><b>" + coaStrip_(o.late.note) + "</b>";            // the coordinator's note for late arrivals
  }
  const S = COA_STATES[state];
  if (!title) title = S.title;
  if (o.quiet) { if (o.recent) coaRecentFromResult_(o, state, msg); coaLastOkNote_(o, state); return; }       // the answer for an older scan: the newer name stays on screen
  let person = o.person || null;
  if (person && !person.name && (state === "success" || state === "late")) {                     // an older sheet: the name is the bold part of the message
    const m = msg.match(/<strong>([^<]+)<\/strong>/i); if (m) person = Object.assign({}, person, { name: m[1] });
  }
  // the words: the sheet's message, without the opening words that the title already says; the state's own help when there is none
  let html = coaSafeHtml_(state === "success" && !o.title ? msg : msg.replace(/^(already logged!?|id not found in masterlist:?)\s*(<br\s*\/?>)?/i, ""));
  if (!coaStrip_(html) && S.help) html = S.help;
  else if (S.help && ["unknown", "notreg", "wrongsem", "invalid", "camera", "notday", "pkgissue", "notsaved"].indexOf(state) >= 0) html += "<br><small>" + S.help + "</small>";
  coaSetStatus_(S.kind, title, html || "&nbsp;", state);
  if (person && (person.name || person.id) && !coaIsErrorState_(state)) coaSetPerson_(person, person.when ? new Date(person.when) : null, state);
  else if (person && person.name) coaSetPerson_(person, null, state);
  if (o.sound !== false) coaPlay_(S.sound);                                                       // the sound of the state
  if (state === "success" || state === "late") coaSpeak_(msg);                                    // read the greeting aloud (when turned on)
  coaSayResult_(state, title, person, html);                                                      // for screen readers
  coaLastOkNote_(o, state, person);
  if (o.recent) coaRecentFromResult_(o, state, msg);                                              // the recent scans list
  clearTimeout(coaStatusTimer); clearTimeout(coaPersonTimer);
  if (o.persist || state === "camera") return;                                                    // stays until the problem is gone
  const showMs = o.keep ? Math.max(8000, COA_RESULT_MS) : COA_RESULT_MS;        // how long a result stays (Customize Scanner: 3, 5 or 10 seconds)
  coaStatusTimer = setTimeout(() => coaSetStatus_("idle", COA_IDLE.title, COA_IDLE.msg), showMs);
  coaPersonTimer = setTimeout(() => coaSetPerson_(null), showMs + 10000);   // the name stays a little longer, then the card is cleared
}
// the latest scan that the SERVER confirmed as a new attendance (not a duplicate, not a test, not saved on the device)
const COA_LASTOK_KEY = "coaLastOk";
let coaLastOk = null;
function coaLastOkLoad_() {
  try { const v = JSON.parse(localStorage.getItem(COA_LASTOK_KEY) || "null"); coaLastOk = v && v.day === new Date().toDateString() ? v : null; } catch (e) { coaLastOk = null; }
  coaLastOkPaint_();
}
function coaLastOkNote_(o, state, person) {
  if ((state !== "success" && state !== "late") || !(o.recent || person || o.person)) return;
  const p = person || o.person || {};
  coaLastOk = { day: new Date().toDateString(), t: Date.now(), name: String(p.name || (p.id ? "No. " + String(p.id).replace(/^(\d+)-[A-Za-z0-9]{4}$/, "$1") : "")).slice(0, 80) };
  try { localStorage.setItem(COA_LASTOK_KEY, JSON.stringify(coaLastOk)); } catch (e) { /* this session only */ }
  coaLastOkPaint_();
}
function coaLastOkPaint_() {
  const el = coaEl("pi-lastok"); if (!el) return;
  el.textContent = coaLastOk ? new Date(coaLastOk.t).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", second: "2-digit" }) + (coaLastOk.name ? " • " + coaLastOk.name : "") : "None yet today";
}
// the line in the recent scans list for this result (see coaRecentAdd_)
function coaRecentFromResult_(o, state, msg) {
  const p = o.person || {}, sid = String(p.id || "").replace(/^(\d+)-[A-Za-z0-9]{4}$/, "$1");
  const status = state === "test" ? "test" : (o.recent === "offline" || state === "saved") ? "offline" : (state === "duplicate" || state === "localdup") ? "dup" : coaIsErrorState_(state) ? "error" : state === "late" ? "late" : "ok";
  const label = { test: "Test, not recorded", offline: "Waiting to be sent", dup: state === "localdup" ? "Already scanned here" : "Already logged", error: (COA_STATES[state] || {}).title || "Not recorded", late: "Late", ok: "" }[status];
  const generic = state === "invalid" ? "Invalid QR Code" : state === "unknown" ? "Unknown QR Code" : state === "wrongsem" ? "Wrong Seminar" : "";
  coaRecentAdd_({ name: p.name || generic || (sid ? "No. " + sid : "Unknown code"), status: status, note: (status === "ok" && typeof o.recent === "string" && o.recent !== "offline") ? o.recent : label, lid: o.lid || "" });
}
// kept for older code that still calls it
function displayResultOnScreen(msg, textClass) { showScanResult({ kind: String(textClass).indexOf("success") >= 0 ? "success" : "error", msg: msg }); }

// the connection chip (and, through coaStatusPaint_ in ui.js, the sync chip, the counters and the status bar)
function coaNetPaint_(cls, text, icon) {
  if (!queueBadge) return;
  queueBadge.className = "chip net-pill " + cls;
  queueBadge.textContent = "";
  const sp = document.createElement("span"); sp.textContent = text;
  queueBadge.append(coaIconEl_(icon), sp);
}
function updateNetworkUI() {
  if (!queueBadge) return;
  const n = offlineQueue.length;
  if (!navigator.onLine) coaNetPaint_("offline", n ? "Offline • " + n + " Saved" : "Offline", "i-wifi-off");
  else if (isSyncing) coaNetPaint_("syncing", "Sending " + n + "…", "i-sync");
  else if (coaServerFail) coaNetPaint_("offline", "Server Not Reachable", "i-wifi-off");
  else coaNetPaint_("online", "Online", "i-wifi");
  if (typeof coaStatusPaint_ === "function") coaStatusPaint_();
}

// What the sheet sends (the look, the title, the log-in times and the numbers), shown on the page
function coaApplySheet_(data, fromMemory) {
  if (!data || typeof data !== "object") return;
  if ("theme" in data) applyScannerTheme(data.theme);
  const titleEl = coaEl("event-title");
  if (titleEl) { const tt = String(data.title || "").trim() || String(COA_CFG.appName || "Training Attendance Scanner"); if (titleEl.textContent !== tt) titleEl.textContent = tt; document.title = tt; }
  // the log-in / log-out times set on the Home page, under "Ready to Scan"
  const sched = typeof data.schedule === "string" ? data.schedule.replace(/[<>&]/g, "").slice(0, 120) : "";
  COA_IDLE.msg = "Show the QR code to the camera." + (sched ? "<br><small>" + sched + "</small>" : "");
  const card = coaEl("scan-status");
  if (card && card.classList.contains("idle")) coaEl("st-msg").innerHTML = COA_IDLE.msg;
  if (typeof coaHeaderPaint_ === "function") coaHeaderPaint_();
  if (!fromMemory && typeof data.present === "number" && typeof data.total === "number") {
    coaEl("counter-present").textContent = data.present;
    coaEl("counter-total").textContent = data.total;
    coaEl("counter-absent").textContent = Math.max(0, data.total - data.present);
  }
  // Now and Next, the evaluation QR and test mode (from memory: only what was received today)
  const today = !fromMemory || fromMemory === "today";
  COA_PROG = today && Array.isArray(data.program) ? data.program.filter(x => x && typeof x.s === "number" && typeof x.e === "number").slice(0, 40) : [];
  COA_EVAL = today && data.evalQr && typeof data.evalQr === "object" && /^https?:\/\//i.test(String(data.evalQr.url || "")) ? data.evalQr : null;
  COA_TEST = today && data.testMode === true;
  coaBreaksSet_(today && data.breaks && typeof data.breaks === "object" ? data.breaks : null);
  coaExtrasTick_();
  if (typeof coaHeaderPaint_ === "function") coaHeaderPaint_();
}

// ---- NOW AND NEXT (today's sessions from the Course Agenda), THE EVALUATION QR (last day) and TEST MODE
let COA_PROG = [], COA_EVAL = null, COA_TEST = false;
function coaMinNow_() { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); }
function coaMinText_(m) { m = ((m % 1440) + 1440) % 1440; const h = Math.floor(m / 60), mm = m % 60; return m === 720 ? "12:00 NN" : (h % 12 || 12) + ":" + String(mm).padStart(2, "0") + (h < 12 ? " AM" : " PM"); }
function coaExtrasTick_() {
  const now = coaMinNow_();
  // Now and Next
  const bar = coaEl("coa-prog");
  if (bar) {
    const cur = COA_PROG.filter(x => x.s <= now && now < x.e).pop() || null;
    const nxt = COA_PROG.filter(x => x.s > now && (!cur || x.s >= cur.s))[0] || null;
    const fill = (id, x, label) => {
      const box = coaEl(id); if (!box) return;
      box.hidden = !x; if (!x) return;
      box.querySelector(".pg-l").textContent = label;
      box.querySelector(".pg-t").textContent = x.t;
      box.querySelector(".pg-rp").textContent = x.rp ? x.rp : "";
      box.querySelector(".pg-time").textContent = coaMinText_(x.s) + " \u2013 " + coaMinText_(x.e);
    };
    fill("pg-now", cur, "Now");
    fill("pg-next", nxt, cur ? "Next" : "Up next");
    bar.hidden = !(cur || nxt);
  }
  // the evaluation QR, from the time the coordinator chose on the last day
  const ev = coaEl("coa-eval");
  if (ev) {
    const on = !!COA_EVAL && now >= Number(COA_EVAL.from || 0);
    ev.hidden = !on;
    if (on) {
      const img = coaEl("ev-img"), src = /^data:image\/png;base64,/.test(String(COA_EVAL.img || "")) ? COA_EVAL.img : "https://quickchart.io/qr?size=300&margin=1&text=" + encodeURIComponent(COA_EVAL.url);
      if (img && img.getAttribute("src") !== src) img.setAttribute("src", src);
      const u = coaEl("ev-url"); if (u) { let host = ""; try { host = new URL(COA_EVAL.url).hostname.replace(/^www\./, ""); } catch (e) { host = ""; } u.textContent = host; }
    }
  }
  // test mode
  document.body.classList.toggle("coa-testing", COA_TEST);
  const tb = coaEl("coa-test"); if (tb) tb.hidden = !COA_TEST;
}
setInterval(coaExtrasTick_, 30000);

// ---- OFFLINE MODE: the browser keeps its own copy of the page (sw.js), and this device remembers the last look,
// title, log-in times and logos, so the scanner opens and looks right even without internet
const COA_LAST_KEY = "coaLastSheet", COA_ASSET_KEY = "coaLastAssets";
function coaOfflineStart_() {
  try { if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) navigator.serviceWorker.register("sw.js").catch(() => {}); } catch (e) { /* no offline copy */ }
  try {                                                                           // the logos and the uploaded background last received
    const a = JSON.parse(localStorage.getItem(COA_ASSET_KEY) || "null");
    if (a && a.url === SCRIPT_URL) { COA_ASSETS.office = coaPic_(a.office); COA_ASSETS.agency = coaPic_(a.agency); COA_ASSETS.bg = coaPic_(a.bg); COA_ASSETS.rev = typeof a.rev === "string" ? a.rev : null; }
  } catch (e) { /* none kept */ }
  try {                                                                           // the look, the title and the times last received (the numbers only from today)
    const m = JSON.parse(localStorage.getItem(COA_LAST_KEY) || "null");
    if (m && m.url === SCRIPT_URL && m.data) {
      coaApplySheet_(m.data, m.day === new Date().toDateString() ? "today" : true);
      if (m.day === new Date().toDateString() && typeof m.data.present === "number" && typeof m.data.total === "number") {
        coaEl("counter-present").textContent = m.data.present; coaEl("counter-total").textContent = m.data.total; coaEl("counter-absent").textContent = Math.max(0, m.data.total - m.data.present);
      }
    }
  } catch (e) { /* none kept */ }
}

// The numbers (Registered, Present, Absent), the title and the look, from the sheet; every 30 seconds
async function refreshAttendanceCount() {
  if (!navigator.onLine) return;
  try {
    const sep = SCRIPT_URL.includes("?") ? "&" : "?";
    const res = await fetch(SCRIPT_URL + sep + "t=" + Date.now(), { redirect: "follow" });
    const data = await res.json();
    if (coaServerFail) { coaServerFail = false; updateNetworkUI(); }
    coaApplySheet_(data);
    try { localStorage.setItem(COA_LAST_KEY, JSON.stringify({ day: new Date().toDateString(), url: SCRIPT_URL, data: { theme: data.theme, title: data.title, schedule: data.schedule, present: data.present, total: data.total, program: data.program, evalQr: data.evalQr, testMode: data.testMode } })); } catch (eS) { /* not kept */ }
  } catch (err) {
    console.warn("Could not refresh the attendance numbers:", err);
    if (!coaServerFail && navigator.onLine) { coaServerFail = true; updateNetworkUI(); }
    const titleEl = coaEl("event-title");
    if (titleEl && /^Loading/.test(titleEl.textContent)) titleEl.textContent = String(COA_CFG.appName || "Training Attendance Scanner");
  }
}

// ---- RECENT SCANS on this device (kept for today, also after a reload)
// Each line says what the scan is IN WORDS and whether the server confirmed it:
//   ok / late / dup = confirmed by the server, offline = saved on this device only, error = not recorded, test = not recorded
const COA_RECENT_KEY = "coaRecentScans";
let coaRecent = [];
function coaRecentLoad_() {
  try { const v = JSON.parse(localStorage.getItem(COA_RECENT_KEY) || "{}"); coaRecent = v && v.day === new Date().toDateString() && Array.isArray(v.list) ? v.list : []; } catch (e) { coaRecent = []; }
  coaRecentRender_();
}
function coaRecentSave_() { try { localStorage.setItem(COA_RECENT_KEY, JSON.stringify({ day: new Date().toDateString(), list: coaRecent })); } catch (err) { /* kept until the page closes */ } }
function coaRecentAdd_(e) {
  coaRecent.unshift({ name: String(e.name || "").slice(0, 120), status: e.status, note: String(e.note || "").slice(0, 40), t: Date.now(), lid: String(e.lid || "") });
  coaRecent = coaRecent.slice(0, 20);
  coaRecentSave_();
  coaRecentRender_();
}
// a scan that was saved on the device has now been answered by the server: its line changes from "Saved on Device" to the answer
function coaRecentConfirm_(lid, status, note) {
  if (!lid) return;
  const e = coaRecent.filter(x => x.lid === lid)[0]; if (!e) return;
  e.status = status; e.note = String(note || "").slice(0, 40); e.confirmedAt = Date.now();
  coaRecentSave_(); coaRecentRender_();
}
const COA_RECENT_ICON = { ok: "i-check", late: "i-late", dup: "i-repeat", error: "i-x-circle", offline: "i-device", test: "i-info" };
const COA_RECENT_BADGE = { ok: "Confirmed", late: "Confirmed", dup: "Confirmed", error: "Not Recorded", offline: "Saved on Device", test: "Test" };
function coaRecentItem_(e) {                                                   // built with textContent: names are never read as HTML
  const st = COA_RECENT_ICON[e.status] ? e.status : "ok";
  const li = document.createElement("li"), ic = document.createElement("span"), nm = document.createElement("span"), tm = document.createElement("span"), bd = document.createElement("span");
  li.className = "r-" + st;
  ic.className = "r-ic"; ic.appendChild(coaIconEl_(COA_RECENT_ICON[st]));
  nm.className = "r-name"; nm.textContent = e.name;
  bd.className = "r-badge"; bd.textContent = COA_RECENT_BADGE[st];
  tm.className = "r-time"; tm.textContent = new Date(e.t).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", second: "2-digit" });
  li.title = e.name + " — " + COA_RECENT_BADGE[st] + (e.note ? " — " + e.note : "");
  li.append(ic, nm, bd, tm);
  if (e.note) { const n = document.createElement("span"); n.className = "r-note"; n.textContent = e.note; li.append(n); }
  return li;
}
function coaRecentRender_() {
  const list = coaEl("cam-recent");
  if (!list) return;
  list.innerHTML = "";
  if (!coaRecent.length) { const li = document.createElement("li"); li.className = "r-empty"; li.textContent = "No scans yet today."; list.appendChild(li); }
  coaRecent.slice(0, 10).forEach(e => list.appendChild(coaRecentItem_(e)));
}

// ---- HANDHELD SCANNER (a USB or Bluetooth scanner gun works like a keyboard: it types the code very fast, then Enter)
// It works in both modes; Handheld mode turns the camera off and shows a "Ready" panel and a longer recent list instead.
const COA_MODE_KEY = "coaInputMode";
let coaMode = "camera", coaKb = "", coaKbAt = 0, coaKbTimer = null, coaHhLast = { text: "", at: 0 };
function coaHandheldRead_(text) {
  const t = String(text || "").trim();
  if (t.length < 3) return;
  if (t === coaHhLast.text && Date.now() - coaHhLast.at < 2500) return;           // the same code twice in a row by mistake
  coaHhLast = { text: t, at: Date.now() };
  const last = coaEl("hh-last"); if (last) last.textContent = "Last read: " + t + " at " + new Date().toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", second: "2-digit" });
  const box = coaEl("hh-ready"); if (box) { box.classList.remove("read"); void box.offsetWidth; box.classList.add("read"); }
  coaSubmit_(t, "handheld");
}
document.addEventListener("keydown", function (e) {
  if (manualOpen || e.ctrlKey || e.altKey || e.metaKey) return;
  const a = document.activeElement, tag = a && a.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (a && a.isContentEditable)) return;   // typing in a field is not a scan
  const now = Date.now();
  if (now - coaKbAt > 120) coaKb = "";                                             // a person typing slowly: not a scanner
  coaKbAt = now;
  if (e.key === "Enter" || e.key === "Tab") {
    if (coaKb.length >= 3) { e.preventDefault(); clearTimeout(coaKbTimer); const t = coaKb; coaKb = ""; coaHandheldRead_(t); }
    coaKb = ""; return;
  }
  if (e.key && e.key.length === 1) {
    coaKb += e.key;
    clearTimeout(coaKbTimer);                                                       // a scanner set up without Enter at the end
    coaKbTimer = setTimeout(() => { if (/^\d+-[A-Za-z0-9]{4}$/.test(coaKb)) coaHandheldRead_(coaKb); coaKb = ""; }, 250);
  }
});
// the page must be the active window for the scanner's "typing" to arrive here
function coaFocusState_() {
  if (coaMode !== "handheld") return;
  const box = coaEl("hh-ready"), ok = document.hasFocus();
  if (!box) return;
  box.classList.toggle("paused", !ok);
  coaEl("hh-title").textContent = ok ? "Ready" : "Paused \u2014 click here to continue scanning";
  coaEl("hh-msg").textContent = ok ? "Scan the participant\u2019s QR code with the handheld scanner." : "Another window is active, so the scanner\u2019s codes do not reach this page.";
  coaCamStatus_(ok ? "ready" : "blocked", ok ? "Scanner Ready" : "Click the Page");
}
window.addEventListener("focus", coaFocusState_);
window.addEventListener("blur", coaFocusState_);
async function coaSetMode_(m) {
  coaMode = m === "handheld" ? "handheld" : "camera";
  try { localStorage.setItem(COA_MODE_KEY, coaMode); } catch (e) { /* this time only */ }
  document.body.classList.toggle("coa-handheld", coaMode === "handheld");
  document.querySelectorAll(".mode-sw button").forEach(b => { const on = b.getAttribute("data-m") === coaMode; b.classList.toggle("on", on); b.setAttribute("aria-pressed", on ? "true" : "false"); });
  const view = document.querySelector(".scan-view"), hh = coaEl("hh-view"), hint = coaEl("scan-hint"), sel = coaEl("cam-select");
  if (view) view.hidden = coaMode === "handheld";
  if (hh) hh.hidden = coaMode !== "handheld";
  if (hint) hint.textContent = coaMode === "handheld" ? "Point the handheld scanner at the participant\u2019s QR code." : "Position the participant\u2019s QR code within the frame.";
  if (coaMode === "handheld") {
    if (sel) sel.hidden = true; { const w = coaEl("cam-select-wrap"); if (w) w.hidden = true; }
    const tb = coaEl("cam-torch"); if (tb) tb.hidden = true;
    try { if (coaReader && coaReader.isScanning) await coaReader.stop(); } catch (e) { /* already stopped */ }
    coaFocusState_();
  } else {
    startCamera();
  }
}

// ---- STATION NAME of this device (e.g. "Entrance A"): saved with each scan in the Station column of Attendance Logs
const COA_STATION_KEY = "coaStation";
let coaStation = "";
try { coaStation = String(localStorage.getItem(COA_STATION_KEY) || "").slice(0, 40); } catch (e) { coaStation = ""; }
function coaStationPaint_() {
  const b = coaEl("coa-station"); if (!b) return;
  const sp = b.querySelector("span"); (sp || b).textContent = coaStation ? "Station: " + coaStation : "Set Station";
  b.classList.toggle("set", !!coaStation);
}
function coaStationEdit_() {
  const v = window.prompt("Name of this scanner station, saved with each scan (for example: Entrance A, Hall 2).\nLeave it blank for none.", coaStation);
  if (v === null) return;
  coaStation = String(v).replace(/[\r\n<>]+/g, " ").trim().slice(0, 40);
  try { if (coaStation) localStorage.setItem(COA_STATION_KEY, coaStation); else localStorage.removeItem(COA_STATION_KEY); } catch (e) { /* this session only */ }
  coaStationPaint_();
}

// ---- BREAKS (Out / Back at the gate): turned on for the training in the console; this device is switched to it with the Breaks button
const COA_GATE_KEY = "coaGate";
let coaGate = false, COA_BREAKS = null, coaBreaksTimer = null;
try { coaGate = localStorage.getItem(COA_GATE_KEY) === "1"; } catch (e) { coaGate = false; }
function coaBreaksSet_(b) {
  COA_BREAKS = b && typeof b === "object" ? { limit: Number(b.limit) || 15, out: Array.isArray(b.out) ? b.out.slice(0, 60) : [] } : null;
  if (!COA_BREAKS && coaGate) coaGateSet_(false, true);
  coaGatePaint_();
}
function coaGateSet_(on, quiet) {
  coaGate = !!on;
  try { if (coaGate) localStorage.setItem(COA_GATE_KEY, "1"); else localStorage.removeItem(COA_GATE_KEY); } catch (e) { /* this session only */ }
  coaGatePaint_();
  if (!quiet) playSuccess(coaGate ? "Each scan now records going <b>OUT</b>, and the next scan of the same person records coming <b>BACK</b>. The log-in and log-out are not recorded in this mode." : "Back to the usual scanning (log-in and log-out).", { kind: "info", title: coaGate ? "Breaks Mode: Out / Back" : "Usual Scanning", keep: true });
}
function coaGatePaint_() {
  const btn = coaEl("coa-gate"), bar = coaEl("coa-gatebar"), out = coaEl("coa-out");
  const allowed = !!COA_BREAKS && !COA_PREVIEW;
  if (btn) { btn.hidden = !allowed; const sp = btn.querySelector("span"); (sp || btn).textContent = coaGate ? "Breaks: On" : "Breaks"; btn.classList.toggle("set", coaGate); btn.setAttribute("aria-pressed", coaGate ? "true" : "false"); }
  document.body.classList.toggle("coa-gate", allowed && coaGate);
  COA_IDLE.title = allowed && coaGate ? "Ready: Out / Back" : "Ready to Scan";
  const card = coaEl("scan-status"); if (card && card.classList.contains("idle")) coaEl("st-title").textContent = COA_IDLE.title;
  if (bar) bar.hidden = !(allowed && coaGate);
  clearInterval(coaBreaksTimer); coaBreaksTimer = null;
  if (!out) return;
  const list = allowed ? COA_BREAKS.out : [];
  out.hidden = !(allowed && coaGate);
  if (out.hidden) return;
  const paint = () => {
    const now = Date.now();
    out.innerHTML = "";
    const h = document.createElement("span"); h.className = "out-h"; h.textContent = "Out Now (" + list.length + ")"; out.appendChild(h);
    if (!list.length) { const n = document.createElement("span"); n.className = "out-none"; n.textContent = "Everyone is inside."; out.appendChild(n); return; }
    list.slice().sort((a, b) => String(a.at).localeCompare(String(b.at))).forEach(p => {
      const at = new Date(p.at), mins = Math.max(0, Math.floor((now - at.getTime()) / 60000));
      const c = document.createElement("span"); c.className = "out-chip" + (mins > COA_BREAKS.limit ? " over" : "");
      c.textContent = p.n + " \u2022 " + at.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }) + " \u2022 " + mins + " min";
      out.appendChild(c);
    });
  };
  paint(); coaBreaksTimer = setInterval(paint, 20000);
}

// ---- MY ATTENDANCE (self-service): press the button, then scan your own QR code; nothing is recorded
let coaLookup = false, coaLookupTimer = null, coaLookupClose = null, COA_SELF = false;
function coaLookupSet_(on) {
  coaLookup = !!on; clearTimeout(coaLookupTimer);
  const b = coaEl("coa-me-btn"); if (b) { b.classList.toggle("on", coaLookup); const sp = b.querySelector("span"); if (sp) sp.textContent = coaLookup ? "Scan your QR code\u2026" : "My Attendance"; }
  if (coaLookup) {
    playSuccess("Scan <b>your own QR code</b> now to see your attendance. Nothing is recorded.", { kind: "info", title: "My Attendance", keep: true });
    coaLookupTimer = setTimeout(() => { coaLookupSet_(false); coaSetStatus_("idle", COA_IDLE.title, COA_IDLE.msg); }, 30000);
  }
}
function coaLookupShow_(d) {
  const box = coaEl("coa-me"), body = coaEl("me-body"); if (!box || !body) return;
  coaEl("me-name").textContent = d.person && d.person.name || "";
  coaEl("me-sub").textContent = [d.person && d.person.office, d.person && d.person.id ? "Participant No. " + d.person.id : ""].filter(Boolean).join(" \u2022 ");
  body.innerHTML = "";
  if (!d.days || !d.days.length) { const p = document.createElement("p"); p.className = "me-note"; p.style.padding = "10px 0"; p.textContent = "The training has not started yet."; body.appendChild(p); }
  (d.days || []).forEach(x => {
    const row = document.createElement("div"); row.className = "me-day";
    const a = document.createElement("div"); a.className = "d"; a.textContent = x.day; const sm = document.createElement("small"); sm.textContent = x.nice + (x.today ? " (today)" : ""); a.appendChild(sm);
    const b = document.createElement("div");
    const st = document.createElement("span"); st.className = "me-st" + (x.ok ? " ok" : /^No /.test(x.status) && !x.today ? " none" : ""); st.textContent = x.status; b.appendChild(st);
    const tm = document.createElement("div"); tm.className = "me-times"; tm.textContent = x.times && x.times.length ? "Logs: " + x.times.join(" \u00b7 ") : "No logs"; b.appendChild(tm);
    (x.notes || []).forEach(n => { const nn = document.createElement("div"); nn.className = "me-note"; nn.textContent = n; b.appendChild(nn); });
    row.append(a, b); body.appendChild(row);
  });
  coaEl("me-foot").textContent = (d.totalDays ? "Complete: " + d.complete + " of " + d.days.length + " day" + (d.days.length === 1 ? "" : "s") + " so far (" + d.totalDays + " training day" + (d.totalDays === 1 ? "" : "s") + "). " : "") + "Something wrong? Please see the coordinator. This window closes by itself.";
  box.hidden = false;
  clearTimeout(coaLookupClose); coaLookupClose = setTimeout(() => { box.hidden = true; }, 20000);
}
function coaSelfSet_(on) {                                                 // the button shows only when the console allows it
  COA_SELF = !!on && !COA_PREVIEW;
  const b = coaEl("coa-me-btn"); if (b) b.hidden = !COA_SELF;
  if (!COA_SELF && coaLookup) coaLookupSet_(false);
}

// ---- READ THE GREETING ALOUD (Customize Scanner: on / off), with the device's own voice
let COA_SPEAK = false, coaVoice = null;
function coaPickVoice_() {
  try {
    const v = window.speechSynthesis ? speechSynthesis.getVoices() : [];
    coaVoice = v.filter(x => /^en[-_]PH/i.test(x.lang))[0] || v.filter(x => /^en[-_](US|GB)/i.test(x.lang))[0] || v.filter(x => /^en/i.test(x.lang))[0] || null;
  } catch (e) { coaVoice = null; }
}
if (window.speechSynthesis) { coaPickVoice_(); try { speechSynthesis.onvoiceschanged = coaPickVoice_; } catch (e) { /* no event */ } }
function coaSpeak_(html) {
  if (!COA_SPEAK || !COA_SOUND || !window.speechSynthesis) return;
  const text = coaStrip_(String(html || "").split(/<br\s*\/?>/i)[0]);           // the greeting line only
  if (!text) return;
  try {
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    if (coaVoice) { u.voice = coaVoice; u.lang = coaVoice.lang; } else u.lang = "en-US";
    u.rate = 1; u.volume = 1;
    speechSynthesis.speak(u);
  } catch (e) { /* no voice on this device */ }
}

// ---- TODAY'S ANNOUNCEMENT (Customize Scanner), in a bar under the clock
function coaAnnounce_(text) {
  const bar = coaEl("coa-announce"), span = coaEl("coa-announce-text"); if (!bar || !span) return;
  const t = typeof text === "string" ? text.replace(/[\r\n]+/g, " ").trim().slice(0, 160) : "";
  if (span.textContent !== t) span.textContent = t;
  bar.hidden = !t;
}

// ---- FLASHLIGHT (phones and tablets whose camera has a light)
let coaTorchOn = false;
function coaTorchSetup_() {
  const b = coaEl("cam-torch"); if (!b) return;
  coaTorchOn = false; b.classList.remove("on");
  let caps = null; try { caps = coaReader && coaReader.getRunningTrackCapabilities ? coaReader.getRunningTrackCapabilities() : null; } catch (e) { caps = null; }
  b.hidden = !(caps && caps.torch);
  b.onclick = async () => {
    try {
      await coaReader.applyVideoConstraints({ advanced: [{ torch: !coaTorchOn }] });
      coaTorchOn = !coaTorchOn; b.classList.toggle("on", coaTorchOn); b.title = coaTorchOn ? "Turn the light off" : "Flashlight";
    } catch (e) { b.hidden = true; }                                              // the camera refused: no light
  };
}

// ---- full screen (a button in the clock bar) and keeping the screen on while the scanner is open
let coaWake = null;
async function coaKeepAwake_() {
  try {
    if (!("wakeLock" in navigator) || document.visibilityState !== "visible" || coaWake) return;
    coaWake = await navigator.wakeLock.request("screen");
    coaWake.addEventListener("release", () => { coaWake = null; });
  } catch (e) { coaWake = null; }                                          // not supported, or low battery: the screen follows the device's own setting
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") coaKeepAwake_(); });
function coaFullscreenButton_() {
  const b = document.getElementById("coa-fs-btn"); if (!b) return;
  const el = document.documentElement, can = !!(el.requestFullscreen || el.webkitRequestFullscreen);
  if (!can) { b.hidden = true; return; }                                    // iPhone: use "Add to Home Screen" instead
  const isFs = () => !!(document.fullscreenElement || document.webkitFullscreenElement);
  const paint = () => { const on = isFs(); b.title = on ? "Leave full screen" : "Full screen"; b.setAttribute("aria-label", b.title); b.classList.toggle("on", on); };
  b.onclick = () => {
    try {
      if (isFs()) (document.exitFullscreen || document.webkitExitFullscreen).call(document);
      else (el.requestFullscreen || el.webkitRequestFullscreen).call(el);
    } catch (e) { /* the browser refused */ }
    coaKeepAwake_();
  };
  document.addEventListener("fullscreenchange", paint); document.addEventListener("webkitfullscreenchange", paint);
  paint();
}

// ---- the clock and the date (the computer's own time)
function updateClockAndDate() {
  const now = new Date(), c = coaEl("digital-clock"), d = coaEl("digital-date");
  if (c) c.textContent = now.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", second: "2-digit" });
  if (d) { const t = now.toLocaleDateString("en-US", { weekday: "long", year: "numeric", month: "long", day: "numeric" }); if (d.textContent !== t) d.textContent = t; }
  if (typeof coaHeaderPaint_ === "function") coaHeaderPaint_();
}

// ====================================================
// MANUAL CHECK-IN (coordinator only)
// ====================================================
// The security code is verified by the server (Code.gs). The participant list is only
// sent after the correct code is entered, and nothing is stored in the browser.

const MANUAL_AUTO_LOCK_MS = 5 * 60 * 1000; // re-lock after 5 minutes without use

let manualOpen = false;       // true while the manual check-in window is showing
let manualPin = null;         // kept in memory only
let manualParticipants = [];
let manualSelected = null;
let manualLockTimer = null;
let manualBusy = false;
let manualLockAt = 0;         // when the coordinator tools lock by themselves
let manualReturnFocus = null; // the control that opened the window, so focus goes back to it
let manualMode = "checkin";   // "checkin", "void" or "status" (participant search and logs)
let voidSelected = null;      // the scan chosen for voiding

function manualEl(id) {
  return document.getElementById(id);
}

// Sends a request to the backend with the API key and device info attached
async function postToBackend(payload) {
  const response = await fetch(SCRIPT_URL, {
    method: "POST",
    mode: "cors",
    headers: { "Content-Type": "text/plain;charset=utf-8" },
    body: JSON.stringify({ apiKey: API_KEY, userAgent: navigator.userAgent, station: coaStation, ...payload })
  });
  if (!response.ok) throw new Error(`HTTP Error: ${response.status}`);
  return response.json();
}

function manualShowStep(step) {
  ["pin", "offline", "menu", "search", "confirm", "walkin", "voidlist", "voidconfirm", "status", "sync", "backup", "package"].forEach(name => {
    manualEl("manual-step-" + name).hidden = (name !== step);
  });
  const unlocked = !!manualPin && ["pin", "offline"].indexOf(step) < 0;
  manualEl("cm-session").hidden = !unlocked;                              // while unlocked: who may do what, and the countdown to the lock
  if (typeof coaCoordTick_ === "function") coaCoordTick_();
  const focusId = { pin: "manual-pin", search: "manual-search", walkin: "wi-surname", menu: "cm-t-checkin", offline: "offline-close", sync: "tab-pending", backup: "bk-json", package: "pkg-file" }[step];
  if (focusId) setTimeout(() => { const f = manualEl(focusId); if (f && !manualEl("manual-overlay").hidden) f.focus(); }, 50);
}
function showManualMenu() {
  manualSelected = null; setManualMode("checkin");
  manualEl("manual-title").textContent = "Coordinator Tools";
  manualShowStep("menu");
  resetManualLockTimer();
  if (typeof coaCoordMenuPaint_ === "function") coaCoordMenuPaint_();
}

function resetManualLockTimer() {
  clearTimeout(manualLockTimer);
  manualLockAt = Date.now() + MANUAL_AUTO_LOCK_MS;
  manualLockTimer = setTimeout(lockManual, MANUAL_AUTO_LOCK_MS);
}
// the page was hidden (another tab, a locked screen) for a minute: the tools lock, so an unattended device is not left unlocked
let manualHiddenAt = 0;
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") manualHiddenAt = Date.now();
  else if (manualPin && manualHiddenAt && Date.now() - manualHiddenAt > 60000) lockManual();
});

// Forget the code and the participant list; the next opening asks for the code again
function lockManual() {
  clearTimeout(manualLockTimer);
  if (typeof coaOfflineAuthUntil !== "undefined") coaOfflineAuthUntil = 0;   // the offline export permission ends too
  manualPin = null;
  manualParticipants = [];
  manualSelected = null;
  manualLockAt = 0;
  manualEl("cm-session").hidden = true;
  if (manualOpen) { setManualMode("checkin"); manualEl("manual-title").textContent = "Coordinator Tools"; showManualPinStep(); }
}

function showManualPinStep() {
  manualShowStep("pin");
  manualEl("manual-pin").value = "";
  manualEl("manual-pin-error").textContent = "";
}

function setManualMode(mode) {
  manualMode = mode;
  const isVoid = mode === "void", isStatus = mode === "status";
  if (manualOpen && manualPin) manualEl("manual-title").textContent = isVoid ? "Void a Wrong Scan" : (isStatus ? "Participant Search and Logs" : "Manual Check-In");
  manualEl("manual-search-label").textContent = isVoid ? "Search the participant whose scan is wrong" : (isStatus ? "Search the participant to check" : "Search by name, number or office");
}

function goToManualSearch() {
  manualSelected = null;
  manualShowStep("search");
  manualEl("manual-search").value = "";
  renderManualResults("");
  resetManualLockTimer();
  setTimeout(() => manualEl("manual-search").focus(), 50);
}

// where: "sync" or "backup" opens that screen (after unlocking when needed); the footer buttons use it
let manualAfterUnlock = "";
function openManualModal(where) {
  where = typeof where === "string" ? where : "";
  manualReturnFocus = document.activeElement;
  manualOpen = true;
  manualEl("manual-overlay").hidden = false;
  setManualMode("checkin");
  manualEl("manual-title").textContent = "Coordinator Tools";
  if (!navigator.onLine) {                                                 // the code is checked by the server: no internet, no unlocking
    if (typeof coaOfflineStepPaint_ === "function") coaOfflineStepPaint_();
    manualShowStep("offline");
    return;
  }
  manualAfterUnlock = where;
  if (!manualPin) postToBackend({ action: "ping" }).catch(() => {});   // wakes the script while the code is being typed, so checking it is quick

  if (manualPin && manualParticipants.length > 0) {
    manualAfterUnlock = "";
    if (where === "sync" && typeof coaSyncReviewOpen_ === "function") coaSyncReviewOpen_();
    else if (where === "backup" && typeof coaBackupOpen_ === "function") coaBackupOpen_();
    else showManualMenu();       // still unlocked from a recent use
  } else {
    showManualPinStep();
  }
}

function closeManualModal() {
  manualOpen = false;
  coaInstantAsk = false;
  manualAfterUnlock = "";
  manualEl("manual-overlay").hidden = true;
  try { if (manualReturnFocus && manualReturnFocus.focus) manualReturnFocus.focus(); } catch (e) { /* the control is gone */ }
  manualReturnFocus = null;
}

async function unlockManual() {
  if (manualBusy) return;

  const pin = manualEl("manual-pin").value.trim();
  const errorEl = manualEl("manual-pin-error");
  const unlockBtn = manualEl("manual-unlock");

  if (!pin) {
    errorEl.textContent = "Please enter the security code.";
    manualEl("manual-pin").focus();
    return;
  }

  manualBusy = true;
  unlockBtn.disabled = true;
  unlockBtn.textContent = "Checking...";
  errorEl.textContent = "";

  try {
    const result = await postToBackend({ action: "listParticipants", pin: pin });
    if (result.status === "success") {
      manualPin = pin;
      manualParticipants = result.participants || [];
      const fromInstant = coaInstantAsk; coaInstantAsk = false;
      coaRosterWhy = "";
      const got = coaRosterFetch_(pin).catch(() => { coaRosterWhy = "Connection problem. Try again in a moment."; return false; });   // instant names on this device
      if (fromInstant) {
        closeManualModal();
        got.then(coaInstantResult_);
      } else {
        const where = manualAfterUnlock; manualAfterUnlock = "";
        resetManualLockTimer();
        if (where === "sync" && typeof coaSyncReviewOpen_ === "function") coaSyncReviewOpen_();
        else if (where === "backup" && typeof coaBackupOpen_ === "function") coaBackupOpen_();
        else showManualMenu();
      }
    } else {
      errorEl.textContent = result.message || "Incorrect security code.";
      manualEl("manual-pin").select();
    }
  } catch (err) {
    console.warn("Manual unlock failed:", err);
    errorEl.textContent = "Connection problem. Please try again.";
  } finally {
    manualBusy = false;
    unlockBtn.disabled = false;
    unlockBtn.textContent = "Unlock";
  }
}

// Shows up to 8 participants matching ALL typed words (name, number or office, any order)
function renderManualResults(query) {
  const box = manualEl("manual-results");
  box.innerHTML = "";

  const addHint = text => {
    const hint = document.createElement("div");
    hint.className = "manual-hint";
    hint.textContent = text;
    box.appendChild(hint);
  };

  const tokens = query.toLowerCase().replace(/[.,]/g, " ").split(/\s+/).filter(Boolean);
  if (tokens.length === 0) {
    addHint(manualParticipants.length ? "Type a name, participant number or office." : "The participant list is empty.");
    return;
  }

  const matches = manualParticipants.filter(p => {
    const haystack = `${p.name} ${p.id} ${p.office}`.toLowerCase();
    return tokens.every(t => haystack.includes(t));
  });

  if (matches.length === 0) {
    addHint("No match found. Check the spelling or try the surname only.");
    return;
  }

  matches.slice(0, 8).forEach(p => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "manual-result";

    const nameEl = document.createElement("div");
    nameEl.className = "manual-result-name";
    nameEl.textContent = p.name;

    const metaEl = document.createElement("div");
    metaEl.className = "manual-result-meta";
    metaEl.textContent = "No. " + p.id + (p.office ? "  •  " + p.office : "");

    btn.append(nameEl, metaEl);
    btn.addEventListener("click", () => selectManualParticipant(p));
    box.appendChild(btn);
  });

  if (matches.length > 8) {
    addHint(`Showing 8 of ${matches.length}. Keep typing to narrow the list.`);
  }
}

function selectManualParticipant(p) {
  if (manualMode === "void") { loadVoidScans(p); return; }
  if (manualMode === "status") { loadDayStatus(p); return; }
  manualSelected = p;
  manualEl("manual-confirm-name").textContent = p.name;
  manualEl("manual-confirm-meta").textContent = "No. " + p.id + (p.office ? "  •  " + p.office : "");
  manualShowStep("confirm");
  resetManualLockTimer();
}

async function confirmManual() {
  if (manualBusy || !manualSelected) return;

  if (!navigator.onLine) {
    closeManualModal();
    playError("Manual check-in needs an internet connection.", { title: "No Connection" });
    return;
  }

  const confirmBtn = manualEl("manual-confirm");
  manualBusy = true;
  confirmBtn.disabled = true;
  confirmBtn.textContent = "Checking in...";

  try {
    const result = await postToBackend({
      action: "manualCheckIn",
      pin: manualPin,
      id: manualSelected.id,
      timestamp: new Date().toISOString()
    });

    if (result.status === "success") {
      closeManualModal();
      playSuccess(result.message, { title: result.test ? "Test Check-In \u2014 Not Recorded" : "Checked In", person: result.person || manualSelected, late: result.late, recent: "Manual", test: !!result.test });
      refreshAttendanceCount();
    } else if (result.code === "PIN") {
      // The code stopped being valid (changed or locked out): ask for it again
      lockManual();
      manualEl("manual-pin-error").textContent = result.message || "Incorrect security code.";
    } else {
      closeManualModal();
      playError(result.message || "Could not check in this participant.");
    }
  } catch (err) {
    console.warn("Manual check-in failed:", err);
    closeManualModal();
    playError("Connection problem. Manual check-in was not saved. Please try again.");
  } finally {
    manualBusy = false;
    confirmBtn.disabled = false;
    confirmBtn.textContent = "Confirm";
    resetManualLockTimer();
  }
}

// ---- Walk-in participant (not in the Masterlist)
function openWalkInForm() {
  ["wi-surname", "wi-first", "wi-mi", "wi-suffix", "wi-sex", "wi-position", "wi-office", "wi-rank", "wi-service", "wi-email"].forEach(id => { manualEl(id).value = ""; });
  manualEl("wi-error").textContent = "";
  manualShowStep("walkin");
  resetManualLockTimer();
  setTimeout(() => manualEl("wi-surname").focus(), 50);
}

async function saveWalkIn() {
  if (manualBusy) return;
  const val = id => manualEl(id).value.trim();
  const errorEl = manualEl("wi-error");
  if (!val("wi-surname") || !val("wi-first")) { errorEl.textContent = "Please type the surname and first name."; return; }
  if (!val("wi-sex")) { errorEl.textContent = "Please choose the sex (Male or Female)."; return; }
  if (!val("wi-position")) { errorEl.textContent = "Please type the position / designation."; return; }
  if (!val("wi-office")) { errorEl.textContent = "Please type the office / agency."; return; }
  if (!val("wi-email")) { errorEl.textContent = "Please type the email address."; return; }
  if (val("wi-service") && !val("wi-rank")) { errorEl.textContent = "Please type the rank too, or clear the service (rank and service are for uniformed personnel only)."; return; }
  if (!navigator.onLine) { errorEl.textContent = "Adding a walk-in needs an internet connection."; return; }

  const btn = manualEl("wi-save");
  manualBusy = true; btn.disabled = true; btn.textContent = "Saving...";
  errorEl.textContent = "";
  try {
    const result = await postToBackend({
      action: "addWalkIn", pin: manualPin,
      surname: val("wi-surname"), firstName: val("wi-first"), middleInitial: val("wi-mi"), suffix: val("wi-suffix"), sex: val("wi-sex"),
      position: val("wi-position"), office: val("wi-office"), rank: val("wi-rank"), service: val("wi-service"), email: val("wi-email"),
      timestamp: new Date().toISOString()
    });
    if (result.status === "success") {
      if (result.participant) manualParticipants.push(result.participant);
      coaRosterRefresh_();
      closeManualModal();
      playSuccess(result.message, { title: "Walk-In Checked In", person: result.person || result.participant, recent: "Walk-in" });
      refreshAttendanceCount();
    } else if (result.code === "PIN") {
      lockManual();
      manualEl("manual-pin-error").textContent = result.message || "Incorrect security code.";
    } else {
      errorEl.textContent = coaPlain_(result.message || "Could not add this participant.");
    }
  } catch (err) {
    console.warn("Walk-in failed:", err);
    errorEl.textContent = "Connection problem. Nothing was saved. Please try again.";
  } finally {
    manualBusy = false; btn.disabled = false; btn.textContent = "Add & Check In";
    resetManualLockTimer();
  }
}

// ---- Logs of today: what a participant has already logged (read only)
async function loadDayStatus(p) {
  if (manualBusy) return;
  manualBusy = true;
  const box = manualEl("status-rows");
  box.innerHTML = "";
  manualEl("status-name").textContent = p.name + "  (No. " + p.id + ")";
  manualEl("status-date").textContent = "";
  manualShowStep("status");
  const hint = text => { const d = document.createElement("div"); d.className = "manual-hint"; d.textContent = text; box.appendChild(d); };
  hint("Loading...");
  try {
    const result = await postToBackend({ action: "dayStatus", pin: manualPin, id: p.id });
    box.innerHTML = "";
    if (result.status === "success") {
      manualEl("status-date").textContent = result.day.date;
      result.day.slots.forEach(sl => {
        const row = document.createElement("div");
        row.className = "manual-result status-row " + (sl.time ? "status-done" : "status-none");
        const label = document.createElement("div"); label.className = "manual-result-name"; label.textContent = sl.label;
        const meta = document.createElement("div"); meta.className = "manual-result-meta";
        meta.textContent = sl.time ? "\u2714 Logged at " + sl.time : "Not logged yet";
        row.append(label, meta);
        box.appendChild(row);
      });
    } else if (result.code === "PIN") {
      lockManual();
      manualEl("manual-pin-error").textContent = result.message || "Incorrect security code.";
    } else {
      hint((result.message || "Could not load the logs.").replace(/<[^>]*>/g, " "));
    }
  } catch (err) {
    box.innerHTML = "";
    hint("Connection problem. Please go back and try again.");
  } finally {
    manualBusy = false;
    resetManualLockTimer();
  }
}

// ---- Void a wrong scan
async function loadVoidScans(p) {
  if (manualBusy) return;
  manualBusy = true;
  const box = manualEl("void-scans");
  box.innerHTML = "";
  manualEl("void-name").textContent = p.name + "  (No. " + p.id + ")";
  manualShowStep("voidlist");
  const hint = text => { const d = document.createElement("div"); d.className = "manual-hint"; d.textContent = text; box.appendChild(d); };
  hint("Loading scans...");
  try {
    const result = await postToBackend({ action: "listScans", pin: manualPin, id: p.id });
    box.innerHTML = "";
    if (result.status === "success") {
      if (!result.scans || result.scans.length === 0) { hint("This participant has no active scans."); }
      (result.scans || []).forEach(sc => {
        const btn = document.createElement("button");
        btn.type = "button"; btn.className = "manual-result";
        const nameEl = document.createElement("div"); nameEl.className = "manual-result-name"; nameEl.textContent = sc.label;
        const metaEl = document.createElement("div"); metaEl.className = "manual-result-meta"; metaEl.textContent = sc.method || "";
        btn.append(nameEl, metaEl);
        btn.addEventListener("click", () => { voidSelected = { person: p, scan: sc }; showVoidConfirm(); });
        box.appendChild(btn);
      });
    } else if (result.code === "PIN") {
      lockManual();
      manualEl("manual-pin-error").textContent = result.message || "Incorrect security code.";
    } else {
      hint(result.message || "Could not load the scans.");
    }
  } catch (err) {
    box.innerHTML = "";
    hint("Connection problem. Please go back and try again.");
  } finally {
    manualBusy = false;
    resetManualLockTimer();
  }
}

function showVoidConfirm() {
  manualEl("void-confirm-name").textContent = voidSelected.person.name;
  manualEl("void-confirm-meta").textContent = "No. " + voidSelected.person.id + "  •  " + voidSelected.scan.label;
  manualEl("void-reason").value = "";
  manualEl("void-error").textContent = "";
  manualShowStep("voidconfirm");
  resetManualLockTimer();
}

async function confirmVoid() {
  if (manualBusy || !voidSelected) return;
  if (!navigator.onLine) { manualEl("void-error").textContent = "Voiding needs an internet connection."; return; }
  const btn = manualEl("void-confirm");
  manualBusy = true; btn.disabled = true; btn.textContent = "Voiding...";
  try {
    const result = await postToBackend({
      action: "voidScan", pin: manualPin, id: voidSelected.person.id,
      row: voidSelected.scan.row, stamp: voidSelected.scan.stamp, reason: manualEl("void-reason").value.trim()
    });
    if (result.status === "success") {
      closeManualModal();
      playSuccess(result.message, { kind: "success", title: "Scan Voided" });
      refreshAttendanceCount();
    } else if (result.code === "PIN") {
      lockManual();
      manualEl("manual-pin-error").textContent = result.message || "Incorrect security code.";
    } else {
      manualEl("void-error").textContent = (result.message || "Could not void this scan.").replace(/<[^>]*>/g, " ");
    }
  } catch (err) {
    manualEl("void-error").textContent = "Connection problem. The scan was not voided. Please try again.";
  } finally {
    manualBusy = false; btn.disabled = false; btn.textContent = "Void Scan";
    resetManualLockTimer();
  }
}

function initManualCheckin() {
  const openBtn = manualEl("manual-open-btn");
  if (!openBtn) return; // page without the manual check-in markup

  openBtn.addEventListener("click", () => openManualModal());
  manualEl("manual-close").addEventListener("click", closeManualModal);
  manualEl("manual-overlay").addEventListener("click", e => {
    if (e.target.id === "manual-overlay") closeManualModal();
  });
  manualEl("manual-unlock").addEventListener("click", unlockManual);
  manualEl("manual-pin").addEventListener("keydown", e => {
    if (e.key === "Enter") unlockManual();
  });
  manualEl("manual-search").addEventListener("input", e => {
    resetManualLockTimer();
    renderManualResults(e.target.value);
  });
  manualEl("manual-back").addEventListener("click", () => {
    manualShowStep("search");
  });
  manualEl("manual-confirm").addEventListener("click", confirmManual);
  manualEl("cm-t-checkin").addEventListener("click", () => { setManualMode("checkin"); goToManualSearch(); });
  manualEl("cm-t-walkin").addEventListener("click", () => { manualEl("manual-title").textContent = "Walk-In Participant"; openWalkInForm(); });
  manualEl("cm-t-search").addEventListener("click", () => { setManualMode("status"); goToManualSearch(); });
  manualEl("cm-t-void").addEventListener("click", () => { setManualMode("void"); goToManualSearch(); });
  manualEl("cm-t-sync").addEventListener("click", () => { if (typeof coaSyncReviewOpen_ === "function") coaSyncReviewOpen_(); });
  manualEl("cm-t-backup").addEventListener("click", () => { if (typeof coaBackupOpen_ === "function") coaBackupOpen_(); });
  manualEl("cm-t-package").addEventListener("click", () => { if (typeof coaPackageOpen_ === "function") coaPackageOpen_(); });
  manualEl("status-back").addEventListener("click", goToManualSearch);
  manualEl("manual-mode-back").addEventListener("click", showManualMenu);
  manualEl("wi-back").addEventListener("click", showManualMenu);
  manualEl("cm-lock").addEventListener("click", () => { lockManual(); });
  manualEl("wi-save").addEventListener("click", saveWalkIn);
  manualEl("void-list-back").addEventListener("click", goToManualSearch);
  manualEl("void-back").addEventListener("click", () => manualShowStep("voidlist"));
  manualEl("void-confirm").addEventListener("click", confirmVoid);
  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && manualOpen) closeManualModal();
    else if (e.key === "Tab" && manualOpen) {                              // the window keeps the keyboard focus until it is closed
      const box = manualEl("manual-overlay").querySelector(".manual-modal");
      const f = Array.from(box.querySelectorAll("button, input, select, summary, [tabindex]:not([tabindex='-1'])")).filter(x => !x.disabled && x.offsetParent !== null);
      if (!f.length) return;
      const first = f[0], last = f[f.length - 1];
      if (e.shiftKey && (document.activeElement === first || !box.contains(document.activeElement))) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (document.activeElement === last || !box.contains(document.activeElement))) { e.preventDefault(); first.focus(); }
    }
  });
}

// The local database: opened at start. If it cannot be opened (private mode, blocked storage, a very old browser),
// the scanner says so on the card and in the status bar; scans are then sent only while online and never "saved".
async function coaLocalStart_() {
  if (!window.CoaLocal || !window.CoaDb) { coaStorageOk = false; return; }
  CoaDb.onEvent(ev => showScanResult({ kind: "warn", state: "warn", title: "Reload Needed", msg: coaStrip_(ev.message), keep: true, persist: true, sound: false }));
  if (window.CoaSync) { CoaSync.onChange(() => { isSyncing = CoaSync.isRunning(); updateNetworkUI(); }); CoaSync.onRun(coaReportRun_); }
  try {
    await CoaLocal.init();
    coaStorageOk = true;
    if (coaStandalone_()) CoaDb.requestPersist();                         // an installed app asks the browser to protect its storage
    if (window.CoaSync) CoaSync.start();
  } catch (e) {
    coaStorageOk = false;
    console.error("The local database could not be opened:", e);
    showScanResult({ kind: "error", state: "warn", title: "Device Storage Unavailable", keep: true, persist: true, sound: false,
      msg: "This browser does not let the scanner store scans on the device (private window, blocked site data, or no room). <b>Scans made without internet cannot be kept.</b> Use a normal browser window, or keep the paper log. See the Recovery Guide." });
  }
  updateNetworkUI();
}

// ====================================================
// INITIALIZE SCANNER ENGINE
// ====================================================

document.addEventListener("DOMContentLoaded", () => {
  if (COA_PREVIEW) { coaPreviewStart_(); return; }
  coaOfflineStart_();
  applyScannerTheme(window.__coaTheme);                                        // the settings of js/config.js (logos, subtitle) even before the sheet has answered
  coaLastOkLoad_();
  updateNetworkUI();
  if (coaEl("coa-install")) coaEl("coa-install").onclick = coaInstallClick_;
  if (coaEl("coa-instant")) coaEl("coa-instant").setAttribute("aria-label", "Instant names");
  coaInstallPaint_();

  // Phase 3: open the local database (and move any Phase 2 queue into it), then start the synchronization engine,
  // which sends scans left from an earlier session at once and then retries with backoff
  coaLocalStart_();

  // Coordinator Tools button & window
  initManualCheckin();

  // The clock, then the numbers, the title and the look (now, then every 30 seconds)
  updateClockAndDate();
  setInterval(updateClockAndDate, 1000);
  coaFullscreenButton_();
  coaKeepAwake_();
  coaRecentLoad_();
  coaStationPaint_();
  if (coaEl("coa-station")) coaEl("coa-station").onclick = coaStationEdit_;
  if (coaEl("coa-gate")) coaEl("coa-gate").onclick = () => coaGateSet_(!coaGate);
  if (coaEl("coa-me-btn")) coaEl("coa-me-btn").onclick = () => coaLookupSet_(!coaLookup);
  if (coaEl("me-x")) coaEl("me-x").onclick = () => { coaEl("coa-me").hidden = true; };
  if (coaEl("coa-me")) coaEl("coa-me").onclick = e => { if (e.target === coaEl("coa-me")) coaEl("coa-me").hidden = true; };
  coaRosterLoad_();
  if (coaEl("coa-instant")) coaEl("coa-instant").onclick = coaInstantClick_;
  coaRosterRefresh_();
  setInterval(coaRosterRefresh_, 5 * 60000);                                   // new or changed participants (every 5 minutes)
  document.querySelectorAll(".mode-sw button").forEach(b => { b.onclick = () => { b.blur(); coaSetMode_(b.getAttribute("data-m")); }; });
  setInterval(coaFocusState_, 1500);
  refreshAttendanceCount();
  setInterval(refreshAttendanceCount, 30000);

  let savedMode = "camera"; try { savedMode = localStorage.getItem(COA_MODE_KEY) || "camera"; } catch (e) { savedMode = "camera"; }
  coaSetMode_(savedMode);
});

// ====================================================
// THE CAMERA
// The camera starts by itself (the browser asks once for permission). When the computer has more than one camera,
// a small list under the camera picks another one; the choice is remembered on this device.
// ====================================================
let coaReader = null, coaCamBusy = false;
const COA_CAM_KEY = "coaCameraId";
// a phone or tablet (touch screen): the back camera, to scan the participant's QR code; a laptop or desktop: its webcam
const COA_HANDHELD = (function () { try { return window.matchMedia("(pointer: coarse)").matches && Math.min(screen.width, screen.height) <= 1100; } catch (e) { return false; } })();
const COA_FACING = COA_HANDHELD ? "environment" : "user";
function coaCamStatus_(cls, text) {
  const el = coaEl("cam-status"); if (!el) return;
  el.className = "chip cam-status " + cls; el.lastChild.textContent = text;
}
function coaCamMessage_(html, retry, title) {
  const box = coaEl("cam-msg"); if (!box) return;
  box.textContent = "";
  if (!html) { box.hidden = true; return; }
  const ic = document.createElement("div"); ic.className = "cm-ic"; ic.appendChild(coaIconEl_("i-cam-off"));
  const t = document.createElement("b"); t.textContent = title || "Camera Unavailable";
  const d = document.createElement("div"); d.innerHTML = html;               // the text is written in this file; an error's own words are cleaned first
  box.append(ic, t, d);
  if (retry) { const b = document.createElement("button"); b.type = "button"; b.textContent = "Try Again"; b.onclick = () => startCamera(); box.appendChild(b); }
  box.hidden = false;
}
async function startCamera(cameraId) {
  if (coaCamBusy || coaMode === "handheld") return;
  if (typeof Html5Qrcode === "undefined") {
    coaCamStatus_("blocked", "Camera Not Available");
    coaCamMessage_("The QR reader could not be loaded. Check the internet connection, then reload the page.", false);
    coaCameraState_("The QR reader could not be loaded.");
    return;
  }
  coaCamBusy = true;
  coaCamStatus_("starting", "Starting the Camera...");
  coaCamMessage_("");
  try {
    if (!coaReader) coaReader = new Html5Qrcode("reader", { verbose: false, experimentalFeatures: { useBarCodeDetectorIfSupported: true } });
    try { if (coaReader.isScanning) await coaReader.stop(); } catch (e) { /* already stopped */ }
    let saved = ""; try { saved = localStorage.getItem(COA_CAM_KEY) || ""; } catch (e) { saved = ""; }
    const want = cameraId || saved;
    const cfg = { fps: 10, disableFlip: false };
    try { await coaReader.start(want ? { deviceId: { exact: want } } : { facingMode: COA_FACING }, cfg, onScanSuccess, onScanError); }
    catch (e1) { if (!want) throw e1; await coaReader.start({ facingMode: COA_FACING }, cfg, onScanSuccess, onScanError); }   // the saved camera is gone: the usual one
    if (coaMode === "handheld") { try { await coaReader.stop(); } catch (e) { /* stopped */ } return; }   // switched to Handheld while starting
    coaCamStatus_("ready", "Camera Ready");
    if (typeof coaPermSet_ === "function") coaPermSet_("granted");
    const card = coaEl("scan-status"); if (card && card.getAttribute("data-state") === "camera") coaSetStatus_("idle", COA_IDLE.title, COA_IDLE.msg);   // the camera problem is over
    coaFillCameraList_();
    coaTorchSetup_();
  } catch (err) {
    const t = String(err && (err.name || err.message) || err);
    const blocked = /NotAllowed|Permission|denied/i.test(t), none = /NotFound|Requested device not found|OverconstrainedError/i.test(t);
    coaCamStatus_("blocked", blocked ? "Camera Blocked" : none ? "No Camera Found" : "Camera Problem");
    if (blocked && typeof coaPermSet_ === "function") coaPermSet_("denied");
    const why = blocked ? "The browser is not allowed to use the camera."
      : none ? "No camera was found on this device." : "The camera could not start (" + t.replace(/[<>&]/g, "") + ").";
    coaCamMessage_(blocked ? "The browser is not allowed to use the camera.<br>Click the camera icon in the address bar, choose <b>Allow</b>, then press Try Again."
      : none ? "No camera was found. Connect a webcam, then press Try Again." : "The camera could not start (" + t.replace(/[<>&]/g, "") + ").<br>Close other apps that use the camera, then press Try Again.", true,
      blocked ? "Camera Blocked" : none ? "No Camera Found" : "Camera Unavailable");
    coaCameraState_(why);
  } finally { coaCamBusy = false; }
}
// the camera cannot be used: the big card says so (and stays until the camera works), and the typed code still works
function coaCameraState_(why) {
  showScanResult({ kind: "error", state: "camera", msg: why, persist: true });
}
// the list of cameras (shown only when there is more than one), and the mirror look for a front camera
async function coaFillCameraList_() {
  const sel = coaEl("cam-select"), rd = coaEl("reader");
  // the browser's own list (the QR library's list would open the camera a second time, which many phones refuse while it is in use)
  let cams = [];
  try { cams = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === "videoinput").map(d => ({ id: d.deviceId, label: d.label })); } catch (e) { cams = []; }
  let active = ""; try { const tr = coaReader.getRunningTrackSettings ? coaReader.getRunningTrackSettings() : null; active = tr && tr.deviceId ? tr.deviceId : ""; } catch (e) { active = ""; }
  const cur = cams.filter(c => c.id === active)[0];
  const back = cur ? /back|rear|environment/i.test(cur.label || "") : COA_HANDHELD;   // only a front camera is shown as a mirror
  if (rd) rd.classList.toggle("mirror", !back);
  if (!sel) return;
  const wrap = coaEl("cam-select-wrap");
  if (cams.length < 2) { sel.hidden = true; if (wrap) wrap.hidden = true; return; }
  sel.innerHTML = "";
  cams.forEach((c, i) => { const o = document.createElement("option"); o.value = c.id; o.textContent = c.label || ("Camera " + (i + 1)); if (c.id === active) o.selected = true; sel.appendChild(o); });
  sel.hidden = false; if (wrap) wrap.hidden = false;
  sel.onchange = () => { try { localStorage.setItem(COA_CAM_KEY, sel.value); } catch (e) { /* not remembered */ } startCamera(sel.value); };
}


// ====================================================
// THE LOOK CHOSEN ON THE COORDINATOR CONSOLE (Customize Scanner)
// The sheet sends a "theme" with the title every 30 seconds. It only changes the colors, fonts, title size, layout,
// logos, background, night mode and sound: style.css holds the page itself and reads these values as variables.
// Everything received is checked here (hex colors, a fixed list of fonts, pictures only) before it is used.
// ====================================================
const THEME_TITLE_FONTS = ["Cinzel", "Montserrat", "Playfair Display", "Poppins", "Roboto Slab", "Merriweather", "Oswald", "Lato"];
const THEME_TEXT_FONTS = ["Inter", "Roboto", "Open Sans", "Lato", "Poppins", "Nunito", "Montserrat"];
const THEME_PRELOADED_FONTS = ["Inter", "Merriweather"];          // already loaded by index.html
// The logos and the uploaded background come from the sheet itself (?assets=1), once each time they change (t.assetRev).
const COA_ASSETS = { rev: null, loading: false, office: "", agency: "", bg: "" };
function coaPic_(v) { return typeof v === "string" && /^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+\/=]+$/.test(v) ? v : ""; }
function coaLoadAssets_(t) {
  if (!t || typeof t.assetRev !== "string" || COA_ASSETS.rev === t.assetRev || COA_ASSETS.loading) return;
  COA_ASSETS.loading = true;
  const sep = SCRIPT_URL.includes("?") ? "&" : "?";
  fetch(SCRIPT_URL + sep + "assets=1&t=" + Date.now(), { redirect: "follow" }).then(r => r.json()).then(d => {
    const a = (d && d.assets) || {};
    COA_ASSETS.office = coaPic_(a.office); COA_ASSETS.agency = coaPic_(a.agency); COA_ASSETS.bg = coaPic_(a.bg);
    COA_ASSETS.rev = typeof a.rev === "string" ? a.rev : t.assetRev;
    COA_ASSETS.loading = false;
    try { localStorage.setItem(COA_ASSET_KEY, JSON.stringify({ url: SCRIPT_URL, rev: COA_ASSETS.rev, office: COA_ASSETS.office, agency: COA_ASSETS.agency, bg: COA_ASSETS.bg })); }
    catch (eK) { try { localStorage.setItem(COA_ASSET_KEY, JSON.stringify({ url: SCRIPT_URL, rev: COA_ASSETS.rev, office: COA_ASSETS.office, agency: COA_ASSETS.agency, bg: "" })); } catch (eK2) { /* too large to keep */ } }
    applyScannerTheme(window.__coaTheme);                          // shows them now
  }).catch(() => { COA_ASSETS.loading = false; });
}
function coaStyle_(id, css) {                                       // one <style> per part; rewritten only when it changed
  let st = document.getElementById(id);
  if (!css) { if (st) st.remove(); return; }
  if (!st) { st = document.createElement("style"); st.id = id; document.head.appendChild(st); }
  if (st.textContent !== css) st.textContent = css;
}
function coaIsNight_(t) {
  const today = new Date().toDateString();
  let dev = ""; try { const v = String(localStorage.getItem("coaNight") || "").split("|"); dev = v[1] === today && !COA_PREVIEW ? v[0] : ""; } catch (e) { dev = ""; }   // the moon button counts for today only
  const mode = t && (t.night === "on" || t.night === "auto") ? t.night : "off", h = new Date().getHours();
  return dev === "on" ? true : dev === "off" ? false : (mode === "on" || (mode === "auto" && (h >= 18 || h < 6)));
}
function coaNightButton_(night) {
  let b = document.getElementById("coa-night-btn");
  if (!b) {
    b = document.createElement("button"); b.id = "coa-night-btn"; b.type = "button"; b.className = "tb-btn icon-only";
    b.onclick = function () {
      if (COA_PREVIEW) return;                                                   // the preview does not change this device's night setting
      const on = !document.body.classList.contains("coa-night");
      try { localStorage.setItem("coaNight", (on ? "on" : "off") + "|" + new Date().toDateString()); } catch (e) { /* not saved */ }
      document.body.classList.toggle("coa-night", on); coaNightButton_(on);
    };
    (document.getElementById("coa-night-slot") || document.body).appendChild(b);
  }
  b.textContent = night ? "\u2600" : "\u263E"; b.title = night ? "Back to the day look" : "Night mode"; b.setAttribute("aria-label", b.title); b.setAttribute("aria-pressed", night ? "true" : "false");
}
function applyScannerTheme(t) {
  try {
    window.__coaTheme = t;
    coaLoadAssets_(t);
    const ok = t && typeof t === "object";
    // ---- the background: a picture on GitHub (assets/background), a plain color, or the coordinator's own picture. Nothing chosen = the default picture.
    let bg = "";
    if (ok && t.bgMode === "color" && /^#[0-9a-fA-F]{6}$/.test(String(t.bgColor || ""))) bg = ":root{--coa-bg-img:none}body{background-color:" + t.bgColor + " !important}";
    else if (ok && t.bgMode === "upload" && typeof t.assetRev === "string") bg = COA_ASSETS.bg ? ":root{--coa-bg-img:url('" + COA_ASSETS.bg + "')}" : "";
    else if (ok && typeof t.background === "string" && /^[\w][\w .()-]{0,80}\.(png|jpe?g|webp)$/i.test(t.background)) bg = ":root{--coa-bg-img:url('" + new URL("assets/background/" + encodeURIComponent(t.background), document.baseURI).href + "')}";
    coaStyle_("coa-bg-css", bg);
    // ---- night mode (off / always / automatic from 6 PM); the moon button on a device overrides it for that device, today
    const night = coaIsNight_(t);
    document.body.classList.toggle("coa-night", night);
    coaNightButton_(night);
    // ---- the logos: our office on the left of the title, the agency on the right
    [["logo-office", "slot-office", "logoOffice"], ["logo-agency", "slot-agency", "logoAgency"]].forEach(function (p) {
      const el = document.getElementById(p[0]), slot = document.getElementById(p[1]); if (!el) return;
      const pv = COA_PREVIEW && COA_PV_LOGOS[p[0] === "logo-office" ? "office" : "agency"];
      const fromSheet = pv || (p[0] === "logo-office" ? COA_ASSETS.office : COA_ASSETS.agency);
      let u = !ok || t.logoMode === "off" ? "" : typeof t.assetRev === "string" ? fromSheet                 // the picture sent by the sheet
        : (typeof t[p[2]] === "string" && /^https:\/\/drive\.google\.com\/thumbnail\?id=[\w-]+&sz=w\d+$/.test(t[p[2]]) ? t[p[2]] : "");   // an older sheet: the Drive link
      if (!u && !(ok && t.logoMode === "off")) u = coaCfgLogo_(p[0] === "logo-office" ? "office" : "agency");       // else the logo set in js/config.js (none by default)
      el.onerror = function () { el.hidden = true; el.removeAttribute("src"); if (slot) slot.hidden = true; };
      { const alt = COA_CFG.logoAlt && COA_CFG.logoAlt[p[0] === "logo-office" ? "office" : "agency"]; if (typeof alt === "string" && alt) el.alt = alt.slice(0, 80); }
      if (u) { if (el.getAttribute("src") !== u) el.setAttribute("src", u); el.hidden = false; } else { el.hidden = true; el.removeAttribute("src"); }
      if (slot) slot.hidden = el.hidden;
    });
    // ---- layout and sound
    const layout = ok && (t.layout === "big" || t.layout === "compact") ? t.layout : "standard";
    document.body.classList.toggle("coa-layout-big", layout === "big");
    document.body.classList.toggle("coa-layout-compact", layout === "compact");
    COA_SOUND = !ok || t.sound !== "off";
    // the sound after a scan: the standard one, or a chime, a beep or a soft ding (Customize Scanner)
    const SND = { chime: "assets/sounds/chime.mp3", beep: "assets/sounds/beep.mp3", ding: "assets/sounds/ding.mp3" }, want = ok && SND[t.sound] ? SND[t.sound] : "assets/sounds/barcode_sound_effect_1.mp3";
    if (successAudio && successAudio.getAttribute("src") !== want) { successAudio.setAttribute("src", want); try { successAudio.load(); } catch (eA) { /* loads when played */ } }
    COA_SPEAK = ok && t.speak === "on";
    // the line under the title, and what the public screen shows (Customize Scanner)
    const sub = document.querySelector(".hdr-sub");
    if (sub) {
      let txt = String(COA_CFG.subtitle || "").replace(/[\r\n]+/g, " ").slice(0, 120), show = !!txt;     // neutral by default: js/config.js
      if (ok && typeof t.subtitle === "string" && t.showSubtitle !== undefined) { txt = t.subtitle.replace(/[\r\n]+/g, " ").slice(0, 120); show = t.showSubtitle !== "off" && !!txt; }
      if (sub.textContent !== txt) sub.textContent = txt;
      sub.hidden = !show;
    }
    document.body.classList.toggle("coa-no-counts", ok && t.showCounts === "off");
    document.body.classList.toggle("coa-no-prog", ok && t.showProgram === "off");             // Now and Next turned off
    document.body.classList.toggle("coa-no-absent", ok && t.showAbsent === "off");
    document.body.classList.toggle("coa-no-office", ok && t.showOffice === "off");
    coaSelfSet_(ok && t.selfLookup !== "off");
    COA_RESULT_MS = ok && [3, 5, 10].indexOf(t.resultSeconds) >= 0 ? t.resultSeconds * 1000 : 5000;
    coaAnnounce_(ok ? t.announce : "");
    if (!ok) { coaStyle_("coa-theme", ""); const l = document.getElementById("coa-theme-font"); if (l) l.remove(); return; }
    // ---- colors and fonts
    const hex = (v, d) => (/^#[0-9a-fA-F]{6}$/.test(String(v || "")) ? String(v) : d);
    const rgb = h => [1, 3, 5].map(i => parseInt(h.substr(i, 2), 16)).join(",");
    // colors chosen on the console are kept readable: text on the title bar, and white text on the accent and heading colors, must reach a 4.5 : 1 contrast
    const TB = hex(t.titleBg, "#0a2a66"), TT = coaReadable_(hex(t.titleText, "#ffffff"), TB), A = coaDarkenFor_(hex(t.accent, "#1e56c8"), "#ffffff"), D = coaDarkenFor_(hex(t.dark, "#0a2a66"), "#ffffff"), TN = hex(t.tint, "#eef3fa");
    const TF = THEME_TITLE_FONTS.indexOf(t.titleFont) >= 0 ? t.titleFont : "Merriweather", XF = THEME_TEXT_FONTS.indexOf(t.textFont) >= 0 ? t.textFont : "Inter";
    const fam = [TF, XF].filter((f, i, a) => a.indexOf(f) === i && THEME_PRELOADED_FONTS.indexOf(f) < 0);
    let link = document.getElementById("coa-theme-font");
    if (fam.length) {
      if (!link) { link = document.createElement("link"); link.id = "coa-theme-font"; link.rel = "stylesheet"; document.head.appendChild(link); }
      const href = "https://fonts.googleapis.com/css2?" + fam.map(f => "family=" + encodeURIComponent(f).replace(/%20/g, "+") + ":wght@400;600;700;800;900").join("&") + "&display=swap";
      if (link.getAttribute("href") !== href) link.href = href;
    } else if (link) link.remove();
    const alpha = typeof t.tintAlpha === "number" && t.tintAlpha >= 0 && t.tintAlpha <= 0.95 ? t.tintAlpha : 0.85;
    const TS = { small: "clamp(.9rem,.5rem + 1vw,1.45rem)", smaller: "clamp(.95rem,.5rem + 1.2vw,1.7rem)", large: "clamp(1.25rem,.6rem + 1.9vw,2.6rem)" }[t.titleSize];
    coaStyle_("coa-theme", ":root{--coa-accent:" + A + ";--coa-accent-rgb:" + rgb(A) + ";--coa-dark:" + D + ";--coa-hdr:" + TB + ";--coa-hdr-text:" + TT +
      ";--coa-tint-rgb:" + rgb(TN) + ";--coa-tint-a:" + alpha + ";--coa-title-font:'" + TF + "';--coa-text-font:'" + XF + "'" + (TS ? ";--coa-title-size:" + TS : "") + "}");
  } catch (err) { /* the default look stays */ }
}

// ---- readable colors (WCAG contrast ratio)
function coaLum_(h) { const c = [1, 3, 5].map(i => { const v = parseInt(h.substr(i, 2), 16) / 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; }
function coaContrast_(a, b) { const x = coaLum_(a), y = coaLum_(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }
// text color fg on background bg: fg when it is readable, else white or black, whichever reads better
function coaReadable_(fg, bg) { if (coaContrast_(fg, bg) >= 4.5) return fg; return coaContrast_("#ffffff", bg) >= coaContrast_("#000000", bg) ? "#ffffff" : "#000000"; }
// a background that holds text of color fg: darkened (or lightened, for dark text) until the contrast is 4.5 : 1
function coaDarkenFor_(bg, fg) {
  let c = bg;
  for (let i = 0; i < 12 && coaContrast_(fg, c) < 4.5; i++) {
    const toward = coaLum_(fg) > 0.5 ? 0 : 255;                              // light text: darken the background
    c = "#" + [1, 3, 5].map(k => { const v = parseInt(c.substr(k, 2), 16); return Math.round(v + (toward - v) * 0.12).toString(16).padStart(2, "0"); }).join("");
  }
  return c;
}
// a logo set in js/config.js: a picture inside this folder, or a data: picture
function coaCfgLogo_(which) {
  const v = COA_CFG.logos && COA_CFG.logos[which];
  if (typeof v !== "string" || !v) return "";
  if (/^assets\/[\w\/.() -]{1,100}\.(png|jpe?g|webp|svg)$/i.test(v) && v.indexOf("..") < 0) return v;
  return coaPic_(v);
}

// ====================================================
// LIVE PREVIEW (Coordinator Console → Customize Scanner)
// ====================================================
const COA_PV_LOGOS = { office: "", agency: "" };
const COA_PV_ORIGIN = /^https:\/\/([\w-]+\.)*(googleusercontent\.com|script\.google\.com)$/;
function coaPreviewState_(state) {
  const sample = { id: "14", name: "Juan Dela Cruz", office: coaPreviewPerson_ === null ? "COA Regional Office No. II" : coaPreviewPerson_ };
  clearTimeout(coaStatusTimer); clearTimeout(coaPersonTimer);
  if (state === "idle") { coaSetStatus_("idle", COA_IDLE.title, COA_IDLE.msg); coaSetPerson_(null); return; }
  const greet = coaPreviewGreeting_ || "Welcome, <strong>Juan Dela Cruz</strong>!";
  if (state === "late") coaSetStatus_("warn", "Recorded \u2014 Late", greet + "<br><small>Arrived 8:42 AM \u2022 log-in time 8:00 AM</small>" + (coaPreviewLateNote_ ? "<br><b>" + coaPreviewLateNote_ + "</b>" : ""), "late");
  else if (state === "error") coaSetStatus_("error", "Invalid QR Code", "This QR code is not valid for this training.<br><small>Please go to the registration desk.</small>", "invalid");
  else coaSetStatus_("success", "Attendance Recorded", greet, "success");
  if (state !== "error") coaSetPerson_(sample, new Date(), state === "late" ? "late" : "success"); else coaSetPerson_(null);
}
let coaPreviewGreeting_ = "", coaPreviewLateNote_ = "", coaPreviewPerson_ = null;   // the line under the name, as the console sends it
function coaPreviewStart_() {
  updateClockAndDate(); setInterval(updateClockAndDate, 1000);
  ["coa-station", "manual-open-btn", "coa-fs-btn"].forEach(id => { const el = coaEl(id); if (el) el.disabled = true; });
  coaNetPaint_("online", "Online", "i-wifi");
  ["counter-total", "counter-present", "counter-absent"].forEach((id, i) => { const el = coaEl(id); if (el) el.textContent = [26, 24, 2][i]; });
  const reader = coaEl("reader");
  if (reader) reader.innerHTML = '<div style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:#94a3b8;font-weight:600;letter-spacing:.3px;background:linear-gradient(135deg,#1e293b,#0f172a)">Camera (preview)</div>';
  coaCamStatus_("ready", "Camera Ready");
  coaRecent = [
    { name: "Juan Dela Cruz", status: "ok", note: "", t: Date.now(), lid: "" },
    { name: "Maria Santos", status: "late", note: "Late", t: Date.now() - 60000, lid: "" },
    { name: "Pedro Reyes", status: "ok", note: "", t: Date.now() - 120000, lid: "" }
  ];
  coaRecentRender_();
  const nm = coaMinNow_();                                                        // a sample Now and Next for the preview
  COA_PROG = [{ s: nm - 30, e: nm + 45, t: "Session 3: Laws and Regulations on Government Expenditures", rp: "Atty. Maria Santos" }, { s: nm + 60, e: nm + 150, t: "Session 4: Procurement Workshop", rp: "Mr. Juan Reyes" }];
  coaExtrasTick_();
  coaPreviewState_("success");
  window.addEventListener("message", e => {
    if (!COA_PV_ORIGIN.test(String(e.origin || ""))) return;                     // only the Coordinator Console
    const d = e.data; if (!d || typeof d !== "object" || !d.coaPreview) return;
    const t = d.theme && typeof d.theme === "object" ? d.theme : null;
    COA_PV_LOGOS.office = coaPic_(d.logos && d.logos.office); COA_PV_LOGOS.agency = coaPic_(d.logos && d.logos.agency);
    applyScannerTheme(t);
    const tt = String(d.title || "").slice(0, 300) || String(COA_CFG.appName || "Training Attendance Scanner"), te = coaEl("event-title");
    if (te && te.textContent !== tt) te.textContent = tt;
    if (typeof d.schedule === "string") COA_IDLE.msg = "Show the QR code to the camera." + (d.schedule ? "<br><small>" + d.schedule.replace(/[<>&]/g, "") + "</small>" : "");
    coaPreviewGreeting_ = typeof d.greeting === "string" ? coaSafeHtml_(d.greeting) : "";
    coaPreviewLateNote_ = typeof d.lateNote === "string" ? coaStrip_(d.lateNote).slice(0, 120) : "";
    coaPreviewPerson_ = typeof d.person === "string" ? coaStrip_(d.person).slice(0, 160) : null;
    coaPreviewState_(d.state || "success");
    const mode = d.mode === "handheld" ? "handheld" : "camera";
    document.body.classList.toggle("coa-handheld", mode === "handheld");
    const view = document.querySelector(".scan-view"), hh = coaEl("hh-view");
    if (view) view.hidden = mode === "handheld"; if (hh) hh.hidden = mode !== "handheld";
  });
  try { window.parent.postMessage({ coaPreviewReady: true }, "*"); } catch (e) { /* the console sends when the frame loads */ }
}
