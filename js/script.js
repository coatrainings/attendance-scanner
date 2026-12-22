// 1. The engine's link comes with the training's own scanner link (?scriptUrl=...&tid=...&k=...). There is no built-in link or key in this file.
const urlParams = new URLSearchParams(window.location.search);
const SCRIPT_URL = urlParams.get('scriptUrl') || "";

// Live preview inside the Coordinator Console (Customize Scanner): ?preview=1 shows sample data, uses no camera,
// sends nothing to the sheet and takes the look from the console (window messages) instead of the saved one
const COA_PREVIEW = urlParams.get("preview") === "1";

const DEPLOYMENT_ID = (SCRIPT_URL.split("/s/")[1] || SCRIPT_URL).split("/")[0];
// The link carries the training's ID (tid) and its scanner key (k). Both go with every request, and everything this device keeps
// (queue, held scans, saved list, last title) is kept per training.
const COA_TID = String(urlParams.get("tid") || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 60);
const COA_K = COA_TID ? String(urlParams.get("k") || "").replace(/[^a-f0-9]/g, "").slice(0, 64) : "";
const COA_AUTH = COA_TID ? { tid: COA_TID, k: COA_K } : {};
const COA_Q = COA_TID ? "&tid=" + encodeURIComponent(COA_TID) + "&k=" + encodeURIComponent(COA_K) : "";
const COA_SCOPE = DEPLOYMENT_ID + (COA_TID ? "_" + COA_TID : "");
const COA_SRC = SCRIPT_URL + (COA_TID ? "#" + COA_TID : "");          // what a saved title or picture belongs to
const QUEUE_STORAGE_KEY = "attendance_offline_queue_" + COA_SCOPE;
// Opened without the training's link: nothing can be recorded, so the page says so (a scan is never sent, and never kept as if it would be)
const COA_NO_LINK = !COA_PREVIEW && !(SCRIPT_URL && COA_TID && COA_K);
const COA_NO_LINK_MSG = "Open this scanner from the training's link.";

// ---- SCAN IDS: every scan gets its own ID on this device and keeps it while it waits in the queue, so the engine knows a scan that is sent again.
// This device has one random ID too. Neither says anything about the phone or its user.
function coaRandomId_(prefix, n) {
  const A = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789", b = new Uint8Array(n); crypto.getRandomValues(b);      // 32 signs
  return prefix + Array.from(b, x => A[x % 32]).join("");
}
function coaScanId_() { return coaRandomId_("S-", 20); }
const COA_DEVICE_KEY = "coaDeviceId";
let coaDevice = "";
function coaDeviceId_() {
  if (coaDevice) return coaDevice;
  try { const v = localStorage.getItem(COA_DEVICE_KEY) || ""; if (/^D-[A-Z0-9]{16}$/.test(v)) coaDevice = v; } catch (e) { coaDevice = ""; }
  if (!coaDevice) { coaDevice = coaRandomId_("D-", 16); try { localStorage.setItem(COA_DEVICE_KEY, coaDevice); } catch (e) { /* this session only */ } }
  return coaDevice;
}
// a check-in or walk-in tried again after its answer was lost (the same details, within 10 minutes) keeps its Scan ID
let coaTry = null;
function coaTryId_(what) {
  if (!coaTry || coaTry.what !== what || Date.now() - coaTry.at > 600000) coaTry = { what: what, id: coaScanId_(), at: Date.now() };
  return coaTry.id;
}

// ---- INSTANT NAMES: this training's participant list kept on the device, so the name shows the moment a QR code is read.
// The sheet still checks and records every scan; its answer (Recorded, Late, Already Logged...) follows a moment later.
// The list is given once for the security code (unlocking Manual Check, or the lightning button), then kept up to date with a
// device key until two days after the training. Without it, the scanner simply waits for the sheet as before.
const COA_ROSTER_KEY = "coaRoster_" + COA_SCOPE;
let coaRoster = null;                 // { key, exp, at, map: { "14": { c: "K7Q2", n: "Juan D. Cruz", o: "Office" } } }
let coaLastWait = 0;                  // how long the last recorded scan waited for its answer (milliseconds); sent once, with the next scan, for the Speed Log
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

// Local Audio Elements & Status Badge
const successAudio = document.getElementById("scan-sound");
const errorAudio = document.getElementById("error-sound");
const queueBadge = document.getElementById("queue-status-badge");

// Global timer variable for clearing results
let resultDisplayTimeout = null;

// Prevents two syncs from running at the same time
let isSyncing = false;

// Initialize Offline Queue on startup
let offlineQueue = JSON.parse(localStorage.getItem(QUEUE_STORAGE_KEY) || "[]");
if (offlineQueue.some(x => x && !x.scanId)) {                        // scans kept by an older version of this page
  offlineQueue.forEach(x => { if (x && !x.scanId) x.scanId = coaScanId_(); });
  try { localStorage.setItem(QUEUE_STORAGE_KEY, JSON.stringify(offlineQueue)); } catch (e) { /* this session only */ }
}
// ---- "SCANNED" AT ONCE (Instant Names): the scan is kept here from the moment it is read until the sheet answers, so nothing is lost when the page is
// closed too early. Scans still here when the page opens join the waiting scans above; their Scan IDs stop a second row.
const SENDING_STORAGE_KEY = "attendance_sending_" + COA_SCOPE;
let coaSending = [];
function coaSendingSave_() { try { localStorage.setItem(SENDING_STORAGE_KEY, JSON.stringify(coaSending)); return true; } catch (e) { return false; } }
function coaSendingDone_(item) { coaSending = coaSending.filter(x => x.scanId !== item.scanId); coaSendingSave_(); }
try {
  const left = JSON.parse(localStorage.getItem(SENDING_STORAGE_KEY) || "[]") || [];
  if (left.length) {
    left.forEach(x => { if (x && x.scanId && !offlineQueue.some(q => q.scanId === x.scanId)) offlineQueue.push(x); });
    localStorage.setItem(QUEUE_STORAGE_KEY, JSON.stringify(offlineQueue)); localStorage.removeItem(SENDING_STORAGE_KEY);
  }
} catch (e) { console.warn("The scans that were being sent could not be read"); }
// Scans the sheet no longer accepts (for example saved before Start New Training made new QR codes): kept aside on this device,
// never deleted, so they do not hold up the scans behind them. Tap the network badge to download them as a CSV file.
const HELD_STORAGE_KEY = "attendance_held_scans_" + COA_SCOPE;
let heldScans = []; try { heldScans = JSON.parse(localStorage.getItem(HELD_STORAGE_KEY) || "[]") || []; } catch (e) { heldScans = []; }
function coaHoldScan_(item, why) {
  heldScans.push(Object.assign({}, item, { heldAt: new Date().toISOString(), heldWhy: String(why || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 160) }));
  try { localStorage.setItem(HELD_STORAGE_KEY, JSON.stringify(heldScans)); } catch (e) { /* kept for this session */ }
}
function coaSavedScansCsv_() {
  const rows = [["Kind", "Participant", "Scan time", "Station", "Mode", "Held at", "Reason"]];
  heldScans.forEach(x => rows.push(["Held", x.id, x.timestamp, x.station || "", x.mode || "", x.heldAt, x.heldWhy]));
  offlineQueue.forEach(x => rows.push(["Waiting to send", x.id, x.timestamp, x.station || "", x.mode || "", "", ""]));
  const csv = rows.map(r => r.map(v => { const t = String(v === undefined || v === null ? "" : v); return /[",\r\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; }).join(",")).join("\r\n");
  const a = document.createElement("a"), url = URL.createObjectURL(new Blob(["\ufeff" + csv], { type: "text/csv" }));
  a.href = url; a.download = new Date().toISOString().slice(0, 10) + "_SavedScans_" + (coaStation || "Scanner").replace(/[\\/:*?"<>|_\s]+/g, "-") + ".csv";
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000);
}

// Network Status Listeners
window.addEventListener("online", syncOfflineQueue);
window.addEventListener("offline", updateNetworkUI);

// ====================================================
// PRIMARY SCAN & NETWORK ENGINE
// ====================================================

function onScanSuccess(decodedText, decodedResult) {
  // Prevents double scans (also paused while the Manual Check-in window is open): the next code is read after 3 seconds, or after 1 second
  // when this scan showed "Scanned" at once. The same code is never read again within 3 seconds.
  const now = performance.now();
  if (manualOpen || now < coaCamNext) return;
  Object.keys(coaCamRead).forEach(t => { if (now - coaCamRead[t] >= 3000) delete coaCamRead[t]; });
  if (coaCamRead[decodedText] !== undefined) return;
  coaCamRead[decodedText] = now;
  coaCamNext = now + 3000;
  if (coaSubmit_(decodedText, "camera")) coaCamNext = now + 1000;
}
let coaCamNext = 0; const coaCamRead = {};

// One scan, from the camera or from a handheld scanner: sent now, or kept on this device when offline. True when "Scanned" was shown at once.
function coaSubmit_(decodedText, source) {
  if (COA_NO_LINK) { playError(COA_NO_LINK_MSG, { title: "No Training" }); return; }
  // Clean raw scanned text (supports raw IDs and URLs containing ?id=)
  let scannedId = String(decodedText || "").trim();
  if (scannedId.includes("id=")) {
    scannedId = scannedId.split("id=")[1];
    if (scannedId.includes("&")) scannedId = scannedId.split("&")[0];
    scannedId = scannedId.trim();
  }

  const scanData = {
    id: scannedId,
    timestamp: new Date().toISOString(), // Actual moment of the scan (kept even if synced later)
    scanId: coaScanId_(),                                                 // kept with the scan, also when it is sent again
    station: coaStation,                                                  // the name of this scanner station (kept with a scan saved offline)
    mode: coaGate ? "break" : ""                                          // Breaks mode: Out / Back at the gate, not the log-in / log-out
  };
  scanData.seq = ++coaScanSeq;                                            // on this device only (not sent)
  if (coaLookup) {                                                        // My Attendance: this scan only shows the participant's record
    coaLookupSet_(false);
    if (!navigator.onLine || COA_PREVIEW) { playError("No internet right now, so your attendance cannot be looked up. Please try again later or ask the coordinator.", { title: "My Attendance" }); return; }
    scanData.mode = "lookup"; coaCardSeq = 0;
    coaSetStatus_("busy", "Looking up\u2026", "");
    sendScanToBackend(scanData);
    return;
  }

  if (navigator.onLine) {
    const hit = COA_PREVIEW ? null : coaRosterFind_(scannedId);
    if (hit && !COA_TEST && !coaGate) {
      if (coaSeen[hit.id] && Date.now() - coaSeen[hit.id] < 60000) {        // the 1-minute rule, answered here
        playError("<strong>" + coaEsc_(hit.name) + "</strong><br><small>This QR code was read on this device less than a minute ago. Nothing new was sent.</small>", { title: "Already Scanned", person: hit });
        return false;
      }
      if (coaAtOnce_(scanData, hit)) return true;
    }
    if (hit) coaShowPending_(hit);                                        // instant name; the sheet's answer replaces the line above it
    sendScanToBackend(scanData);
  } else if (COA_TEST) {
    coaTestOffline_(scanData);
  } else {
    saveToOfflineQueue(scanData);
  }
}
function coaEsc_(t) { const d = document.createElement("div"); d.textContent = String(t || ""); return d.innerHTML; }
let coaSeen = {};                     // number -> when it was last read at once on this device
let coaCardSeq = 0;                   // the at-once scan whose card is on the screen (0: another card)
// "Scanned" at once: kept on the device, shown, then sent behind it. False when the device cannot keep it: then the scan waits for the sheet, as without this.
function coaAtOnce_(scanData, hit) {
  scanData.atOnce = true;
  coaSending.push(scanData);
  if (!coaSendingSave_()) { coaSending.pop(); delete scanData.atOnce; return false; }
  Object.keys(coaSeen).forEach(k => { if (Date.now() - coaSeen[k] >= 60000) delete coaSeen[k]; });
  coaSeen[hit.id] = Date.now();
  playSuccess("<strong>" + coaEsc_(hit.name) + "</strong><br><small>Sending to the sheet\u2026</small>", { title: "Scanned", person: hit, silent: true });
  coaCardSeq = scanData.seq;
  coaRecentAdd_({ name: hit.name, status: "sending", note: "Sending", id: scanData.scanId });
  sendScanToBackend(scanData);
  return true;
}
// the sheet's answer for a scan shown at once: also used when the scan was sent again later
function coaAtOnceAnswer_(scanData, data) {
  const hit = coaRosterFind_(scanData.id), person = data.person || hit || { id: scanData.id }, ok = data.status === "success", msg = data.message || "Scan not recorded";
  const o = { person: person, late: data.late, recent: typeof data.recent === "string" ? data.recent : true, test: !!data.test };
  if (data.kind === "warn" || data.kind === "info") o.kind = data.kind;
  if (typeof data.title === "string") o.title = data.title;
  const line = coaRecentOf_(o, ok ? "success" : "error", msg);
  if (ok && !line.note) line.note = "Recorded";
  coaRecentUpdate_(scanData.scanId, line);
  if (coaCardShown_(scanData)) showScanResult(Object.assign({ kind: ok ? "success" : "error", msg: msg }, o, { recent: false }));   // no second sound
  if (ok) return;
  delete coaSeen[String(scanData.id).replace(/-[A-Za-z0-9]{4}$/, "")];     // refused: this person may be scanned again at once
  coaSound_(errorAudio);
  coaAlert_(line.name, coaTitleFor_("error", msg), coaStrip_(msg));
}
// is this scan's card (or its name) still on the screen?
function coaCardShown_(scanData) { const box = document.querySelector(".pinfo"); return coaCardSeq === scanData.seq && !!box && !box.classList.contains("waiting"); }
// not answered: it joins the waiting scans, without covering the person now at the scanner
function coaAtOnceKeep_(scanData, busy) {
  offlineQueue.push(scanData);
  localStorage.setItem(QUEUE_STORAGE_KEY, JSON.stringify(offlineQueue));
  coaRecentUpdate_(scanData.scanId, { status: "offline", note: "Waiting to send" });
  if (coaCardShown_(scanData)) showScanResult({ kind: "warn", title: "Kept on This Device", person: coaRosterFind_(scanData.id) || { id: scanData.id },
    msg: busy ? "The sheet is busy right now. The scan is sent again by itself." : "No answer from the sheet yet. The scan is sent again by itself." });
  updateNetworkUI();
  coaRetrySoon_();
}
// a scan refused after "Scanned" was shown: a strip at the top, until tapped or 10 seconds
function coaAlert_(name, title, msg) {
  const box = coaEl("coa-alerts"); if (!box) return;
  const b = document.createElement("button"), t = document.createElement("b"), m = document.createElement("span");
  b.type = "button"; b.className = "coa-alert"; b.title = "Tap to close";
  t.textContent = name + " \u2014 " + title; m.textContent = msg;
  b.append(t, m); b.onclick = () => b.remove();
  box.appendChild(b); while (box.children.length > 3) box.firstChild.remove();
  setTimeout(() => b.remove(), 10000);
}
// the name at once, while the sheet records the scan
function coaShowPending_(p) {
  coaCardSeq = 0;
  clearTimeout(coaStatusTimer); clearTimeout(coaPersonTimer);
  const nm = document.createElement("b"); nm.textContent = p.name;
  coaSetStatus_("busy", "Recording\u2026", nm.outerHTML);
  coaSetPerson_({ id: p.id, name: p.name, office: p.office }, new Date());
  coaStatusTimer = setTimeout(() => coaSetStatus_("idle", COA_IDLE.title, COA_IDLE.msg), 20000);   // if the sheet never answers
}
// test mode without internet: nothing is kept (a test scan must never be sent later as a real one)
function coaTestOffline_(scanData) {
  playError("Test mode: no internet, so the code could not be checked. Nothing was saved.", { title: "Test Scan \u2014 Offline", person: { id: scanData.id }, recent: true, test: true });
}

function onScanError(errorMessage) {
  // Ignore continuous frame-scan errors
}

// Builds the request body so live scans and queued scans are sent identically
function buildPayload(item) {
  const wait = coaLastWait; coaLastWait = 0;
  return JSON.stringify({
    ...(wait ? { lastWait: wait } : {}),
    ...COA_AUTH,
    id: item.id,
    scanId: item.scanId || "",
    deviceId: coaDeviceId_(),
    timestamp: item.timestamp, // Server uses this as the real scan time
    station: item.station || "",
    mode: item.mode || ""
  });
}

function sendScanToBackend(scanData) {
  const sentAt = performance.now();
  const stop = scanData.atOnce ? new AbortController() : null;            // nobody waits at the screen for it: after 45 seconds it joins the waiting scans
  const stopTimer = stop ? setTimeout(() => stop.abort(), 45000) : null;
  fetch(SCRIPT_URL, {
    method: "POST",
    mode: "cors",
    headers: { "Content-Type": "text/plain;charset=utf-8" },
    body: buildPayload(scanData),
    ...(stop ? { signal: stop.signal } : {})
  })
    .then(response => {
      if (!response.ok) throw new Error(`HTTP Error: ${response.status}`);
      return response.json();
    })
    .then(data => {
      if (data.status === "success" && !scanData.mode && !data.test && !data.already) coaLastWait = Math.max(1, Math.round(performance.now() - sentAt));
      if (scanData.mode === "lookup") {                                    // My Attendance: shown, never recorded
        if (data.status === "success" && data.lookup) { coaSetStatus_("idle", COA_IDLE.title, COA_IDLE.msg); coaLookupShow_(data); }
        else playError(data.message || "Your attendance could not be looked up.", { title: "My Attendance" });
        return;
      }
      if (scanData.atOnce) {                                                // "Scanned" was shown already
        clearTimeout(stopTimer);
        if (data.status !== "success" && coaServerBusy_(data.message)) coaAtOnceKeep_(scanData, true); else coaAtOnceAnswer_(scanData, data);
        coaSendingDone_(scanData);                                          // after it is in the waiting scans, when it is kept
        if (data.breaks !== undefined) coaBreaksSet_(data.breaks);
        if (data.status === "success") refreshAttendanceCount();
        return;
      }
      const older = scanData.seq !== coaScanSeq;                          // another scan came after this one: only the recent list is updated
      if (data.breaks !== undefined) coaBreaksSet_(data.breaks);
      if (data.status === "success") {
        const o = { person: data.person || { id: scanData.id }, late: data.late, recent: typeof data.recent === "string" ? data.recent : true, test: !!data.test };
        if (data.kind === "warn" || data.kind === "info") o.kind = data.kind;
        if (typeof data.title === "string") o.title = data.title;
        if (older) showScanResult(Object.assign({ kind: "success", msg: data.message, quiet: true }, o)); else playSuccess(data.message, o);
        refreshAttendanceCount();
        if (coaRoster && data.person && data.person.id) {                    // a walk-in added on another device, or details corrected in the Masterlist: the list on this device is refreshed
          const mine = coaRoster.map[String(data.person.id)];
          if (!mine || (data.person.name && mine.n && mine.n !== data.person.name && !data.short)) coaRosterRefresh_();
        }
      } else if (coaServerBusy_(data.message) && !COA_TEST) {
        saveToOfflineQueue(scanData, "busy");                              // the sheet was too busy (or failed) for a moment: the scan is kept and sent again by itself
      } else {
        const o = { person: data.person || coaRosterFind_(scanData.id) || { id: scanData.id }, recent: true };
        if (older) showScanResult(Object.assign({ kind: "error", msg: data.message || "Scan not recorded", quiet: true }, o)); else playError(data.message || "ID Not Found or Cooldown Active", o);
      }
    })
    .catch(err => {
      if (scanData.mode === "lookup") { playError("Your attendance could not be looked up (no connection). Please try again.", { title: "My Attendance" }); return; }
      console.warn("Network request failed. Saving scan to offline queue.", err);
      if (scanData.atOnce) {
        clearTimeout(stopTimer);
        if (coaSending.some(x => x.scanId === scanData.scanId)) { coaAtOnceKeep_(scanData, false); coaSendingDone_(scanData); }
        return;
      }
      if (COA_TEST) coaTestOffline_(scanData); else saveToOfflineQueue(scanData);
    });
}

// the sheet answered with a failure of its own (too many scans at once, a timeout), not with an answer about this participant
function coaServerBusy_(msg) { return /^Server Error|Lock timeout|Could not obtain lock|Service invoked too many times|try again/i.test(String(msg || "")) && !/Already Logged|ID Not Found|not valid for this training|Unauthorized/i.test(String(msg || "")); }
function saveToOfflineQueue(scanData, why) {
  offlineQueue.push(scanData);
  localStorage.setItem(QUEUE_STORAGE_KEY, JSON.stringify(offlineQueue));
  const hit = coaRosterFind_(scanData.id);
  // with the participant list on this device, a code that is not on it (or whose check code is wrong) is flagged at the door even when offline; it is still kept, since the list may be a few minutes old
  const odd = !hit && coaRoster && !navigator.onLine;
  playSuccess(why === "busy" ? "The sheet is busy right now: the scan is kept on this device and sent again in a moment."
    : odd ? "This code is not on the list saved on this device. It is kept and the sheet will check it when the connection returns."
    : "No internet right now: the scan is kept on this device and sent when the connection returns.",
    { kind: "warn", title: odd ? "Not On the Saved List" : why === "busy" ? "Kept, Sheet Busy" : "Saved Offline", person: hit || { id: scanData.id }, recent: "offline" });
  updateNetworkUI();
  coaRetrySoon_();
}
// Scans kept on the device are sent again by themselves: every 15 seconds at first, then every 30 and 60 (so a busy sheet is not hammered), and at once when the badge is tapped
let coaRetryTimer = null, coaRetryN = 0;
function coaRetrySoon_() {
  if (coaRetryTimer || !offlineQueue.length) return;
  const wait = [15000, 15000, 30000, 30000, 60000][Math.min(coaRetryN, 4)];
  coaRetryTimer = setTimeout(async () => {
    coaRetryTimer = null; coaRetryN++;
    if (navigator.onLine && offlineQueue.length) { await syncOfflineQueue(); }
    if (offlineQueue.length) coaRetrySoon_(); else coaRetryN = 0;
  }, wait);
}

// Sends queued scans one at a time, oldest first.
// Each scan is removed from the queue only after the server has answered it,
// so a dropped connection never loses or duplicates scans.
async function syncOfflineQueue() {
  if (COA_PREVIEW) return;
  updateNetworkUI();

  if (COA_NO_LINK || isSyncing || !navigator.onLine || offlineQueue.length === 0) return;
  isSyncing = true;

  let synced = 0;
  let skipped = 0;
  let quiet = true;                                                       // only scans already shown as "Scanned": no message over the person now at the scanner

  try {
    while (offlineQueue.length > 0) {
      const item = offlineQueue[0];

      const response = await fetch(SCRIPT_URL, {
        method: "POST",
        mode: "cors",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: buildPayload(item)
      });
      if (!response.ok) throw new Error(`HTTP Error: ${response.status}`);

      const result = await response.json();
      const msg = result.message || "";
      if (!item.atOnce) quiet = false;

      // Final answers: logged, already logged, or ID not in Masterlist.
      // Anything else (bad key, missing sheet, server error) keeps the scan queued.
      const isFinal =
        result.status === "success" ||
        msg.includes("Already Logged") ||
        msg.includes("ID Not Found");
      if (!isFinal && msg.includes("not valid for this training")) {   // the sheet will never accept it: keep it aside, go on with the rest
        coaHoldScan_(item, msg); offlineQueue.shift(); skipped++;
        if (item.atOnce) coaAtOnceAnswer_(item, result);
        if (offlineQueue.length > 0) localStorage.setItem(QUEUE_STORAGE_KEY, JSON.stringify(offlineQueue)); else localStorage.removeItem(QUEUE_STORAGE_KEY);
        updateNetworkUI(); continue;
      }
      if (!isFinal) throw new Error(msg || "Unexpected server response");

      if (result.status === "success") synced++; else skipped++;

      offlineQueue.shift();
      if (offlineQueue.length > 0) {
        localStorage.setItem(QUEUE_STORAGE_KEY, JSON.stringify(offlineQueue));
      } else {
        localStorage.removeItem(QUEUE_STORAGE_KEY);
      }
      if (item.atOnce) coaAtOnceAnswer_(item, result);
      updateNetworkUI();
    }

    if (quiet) {
      /* the recent list shows them */
    } else if (skipped === 0) {
      playSuccess(`All ${synced} scan(s) saved on this device were sent to the sheet.`, { title: "Back Online", keep: true });
    } else {
      playSuccess(`${synced} scan(s) saved on this device were sent. ${skipped} skipped (already logged or not in the Masterlist).`, { title: "Back Online", keep: true });
    }
    refreshAttendanceCount();
  } catch (err) {
    console.error("Failed to sync offline queue:", err);
  } finally {
    isSyncing = false;
    updateNetworkUI();
    if (offlineQueue.length) coaRetrySoon_(); else coaRetryN = 0;
  }
}

// ====================================================
// UI & AUDIO FEEDBACK HELPERS
// ====================================================

let COA_SOUND = true;                                               // the console can turn the scan sounds off
function coaSound_(audio) { if (audio && COA_SOUND) { audio.currentTime = 0; audio.play().catch(() => {}); } }
function playSuccess(msg, o) {
  coaSound_(successAudio);
  showScanResult(Object.assign({ kind: "success", msg: msg }, o || {}));
}

function playError(msg, o) {
  coaSound_(errorAudio);
  showScanResult(Object.assign({ kind: "error", msg: msg }, o || {}));
}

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
  return d.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" }) + " • " + d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
}
// a title for the messages of the sheet that have none
function coaTitleFor_(kind, msg) {
  const t = coaStrip_(msg);
  if (kind === "success") return "Attendance Recorded";
  if (/already logged/i.test(t)) return "Already Logged";
  if (/not found|not in the masterlist/i.test(t)) return "Not in the Masterlist";
  if (/not valid/i.test(t)) return "Invalid QR Code";
  if (/internet|connection/i.test(t)) return "Connection Problem";
  return kind === "warn" ? "Please Note" : "Scan Not Recorded";
}
function coaSetStatus_(kind, title, msgHtml) {
  const card = coaEl("scan-status"); if (!card) return;
  card.className = "status-card " + kind;
  void card.offsetWidth; if (kind !== "idle") card.classList.add("pop");
  coaEl("st-title").textContent = title;
  coaEl("st-msg").innerHTML = msgHtml;
}
function coaSetPerson_(p, when) {
  const nm = coaEl("pi-name"), of = coaEl("pi-office"), tm = coaEl("pi-time"); if (!nm) return;
  const box = document.querySelector(".pinfo"); if (box) box.classList.toggle("waiting", !p);   // waiting: the evaluation QR may show here (last day)
  if (!p) {
    nm.textContent = "Waiting for a scan"; nm.classList.add("waiting");
    of.textContent = "The participant’s name and office appear here.";
    tm.textContent = "—";
    return;
  }
  nm.classList.remove("waiting");
  const shownId = String(p.id || "").replace(/^(\d+)-[A-Za-z0-9]{4}$/, "$1");        // "14-K7Q2" (QR with check code) is shown as 14
  nm.textContent = p.name || ("Participant No. " + (shownId || "?"));
  of.textContent = p.office || (shownId ? "Participant No. " + shownId : "");
  tm.textContent = when ? coaWhen_(when) : coaWhen_();
}
// o: { kind: success | error | warn | info, title, msg (simple HTML from the sheet), person: { id, name, office }, keep }
function showScanResult(o) {
  let kind = o.kind === "info" ? "success" : (o.kind || "success");
  let msg = String(o.msg || "");
  if (o.late && typeof o.late === "object" && kind === "success") {            // the first scan of the day came after the log-in time and its grace period
    kind = "warn";
    o = Object.assign({}, o, { title: o.test ? "Test Scan \u2014 Late (Not Recorded)" : "Recorded \u2014 Late" });
    msg += "<br><small>Arrived " + coaStrip_(o.late.at) + " \u2022 log-in time " + coaStrip_(o.late.start) + "</small>";
    if (o.late.note) msg += "<br><b>" + coaStrip_(o.late.note) + "</b>";            // the coordinator's note for late arrivals
  }
  if (o.test && kind === "success" && !o.title) o = Object.assign({}, o, { title: "Test Scan \u2014 Not Recorded" });   // test mode: checked, not recorded
  if (o.quiet) { if (o.recent) coaRecentFromResult_(o, kind, msg); return; }       // the answer for an older scan: the newer name stays on screen
  coaCardSeq = 0;                                                          // coaAtOnce_ sets it again for its own card
  let person = o.person || null;
  if (person && !person.name && kind === "success") {                     // an older sheet: the name is the bold part of the message
    const m = msg.match(/<strong>([^<]+)<\/strong>/i); if (m) person = Object.assign({}, person, { name: m[1] });
  }
  coaSetStatus_(kind, o.title || coaTitleFor_(kind, msg), coaSafeHtml_(kind === "success" && !o.title ? msg : msg.replace(/^(already logged!?|id not found in masterlist:?)\s*(<br\s*\/?>)?/i, "")) || "&nbsp;");
  if (person && (person.name || person.id) && kind !== "error") coaSetPerson_(person, person.when ? new Date(person.when) : null);
  else if (person && person.name) coaSetPerson_(person, null);
  if ((kind === "success" || o.late) && !o.silent) coaSpeak_(msg);                              // read the greeting aloud (when turned on)
  if (o.recent) coaRecentFromResult_(o, kind, msg);                              // the recent scans list
  clearTimeout(coaStatusTimer); clearTimeout(coaPersonTimer);
  const showMs = o.keep ? Math.max(8000, COA_RESULT_MS) : COA_RESULT_MS;        // how long a result stays (Customize Scanner: 3, 5 or 10 seconds)
  coaStatusTimer = setTimeout(() => coaSetStatus_("idle", COA_IDLE.title, COA_IDLE.msg), showMs);
  coaPersonTimer = setTimeout(() => coaSetPerson_(null), showMs + 10000);   // the name stays a little longer, then the card is cleared
}
function coaRecentFromResult_(o, kind, msg) { coaRecentAdd_(coaRecentOf_(o, kind, msg)); }
function coaRecentOf_(o, kind, msg) {
  {
    const p = o.person || {}, sid = String(p.id || "").replace(/^(\d+)-[A-Za-z0-9]{4}$/, "$1");
    const status = o.test ? "test" : o.recent === "offline" ? "offline" : kind === "error" ? "error" : o.late ? "late" : "ok";
    const note = status === "test" ? "Test, not recorded" : status === "error" ? coaTitleFor_("error", msg) : status === "late" ? "Late" : status === "offline" ? "Saved offline" : (typeof o.recent === "string" ? o.recent : "");
    const invalid = status === "error" && /not valid/i.test(coaStrip_(msg));
    return { name: p.name || (invalid ? "Invalid QR code" : sid ? "No. " + sid : "Unknown code"), status: status, note: invalid ? "" : note };
  }
}
// kept for older code that still calls it
function displayResultOnScreen(msg, textClass) { showScanResult({ kind: String(textClass).indexOf("success") >= 0 ? "success" : "error", msg: msg }); }

function updateNetworkUI() {
  if (!queueBadge) return;
  const set = (cls, text) => { queueBadge.className = "net-pill " + cls; queueBadge.innerHTML = "<i></i><span></span>"; queueBadge.lastChild.textContent = text; };
  if (!navigator.onLine) set("offline", offlineQueue.length ? "Offline • " + offlineQueue.length + " saved" : "Offline");
  else if (offlineQueue.length > 0) set("syncing", "Sending " + offlineQueue.length + "...");
  else set("online", "Online");
  if (offlineQueue.length && navigator.onLine) { queueBadge.title = "Scans are waiting on this device. Tap to send them now."; queueBadge.style.cursor = "pointer"; queueBadge.onclick = () => { coaRetryN = 0; syncOfflineQueue(); }; }
  else if (!heldScans.length) { queueBadge.onclick = null; queueBadge.style.cursor = ""; }
  if (heldScans.length) { queueBadge.lastChild.textContent += " • " + heldScans.length + " held"; queueBadge.title = "Tap to download the scans kept on this device (CSV)"; queueBadge.style.cursor = "pointer"; queueBadge.onclick = coaSavedScansCsv_; }
}

// What the sheet sends (the look, the title, the log-in times and the numbers), shown on the page
function coaApplySheet_(data, fromMemory) {
  if (!data || typeof data !== "object") return;
  if ("theme" in data) applyScannerTheme(data.theme);
  const titleEl = coaEl("event-title");
  if (titleEl) { const tt = String(data.title || "").trim() || "Seminar Attendance Scanner"; if (titleEl.textContent !== tt) titleEl.textContent = tt; document.title = tt; }
  // the log-in / log-out times set on the Home page, under "Ready to Scan"
  const sched = typeof data.schedule === "string" ? data.schedule.replace(/[<>&]/g, "").slice(0, 120) : "";
  COA_IDLE.msg = "Show the QR code to the camera." + (sched ? "<br><small>" + sched + "</small>" : "");
  const card = coaEl("scan-status");
  if (card && card.classList.contains("idle")) coaEl("st-msg").innerHTML = COA_IDLE.msg;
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

// ---- FIT THE SCREEN (laptops, monitors, projectors): nothing may be cut off or need scrolling. When something does not fit,
// the less important lines are hidden one step at a time (style.css: body.fit1 ... fit6). Phones keep scrolling.
const COA_FIT_STEPS = ["fit1", "fit2", "fit3", "fit4", "fit5", "fit6"];
let coaFitQueued = false;
function coaFits_() {
  const H = window.innerHeight, de = document.documentElement;
  if (de.scrollHeight > H + 1) return false;
  for (const sel of [".col-left", ".pinfo .panel-b", ".scan-panel"]) { const e = document.querySelector(sel); if (e && e.scrollHeight > e.clientHeight + 1) return false; }
  const st = document.querySelector(".stats"); if (st && st.getBoundingClientRect().bottom > H) return false;
  return true;
}
function coaFit_() {
  coaFitQueued = false;
  const b = document.body; if (!b) return;
  COA_FIT_STEPS.forEach(c => b.classList.remove(c));
  if (!window.matchMedia("(min-width: 901px), (min-width: 760px) and (orientation: landscape) and (min-height: 440px)").matches) { if (coaFitObs) coaFitObs.takeRecords(); return; }   // phones and small tablets scroll
  for (let i = 0; i < COA_FIT_STEPS.length && !coaFits_(); i++) b.classList.add(COA_FIT_STEPS[i]);
  if (coaFitObs) coaFitObs.takeRecords();                                             // its own changes do not start it again
}
function coaFitSoon_() { if (coaFitQueued) return; coaFitQueued = true; requestAnimationFrame(() => requestAnimationFrame(coaFit_)); }
window.addEventListener("resize", coaFitSoon_);
let coaFitObs = null;
try {
  coaFitObs = new MutationObserver(recs => {                                        // the clock ticking does not count
    if (recs.some(r => { const el = r.target.nodeType === 1 ? r.target : r.target.parentElement; return !(el && el.closest && el.closest("#digital-clock, #digital-date")); })) coaFitSoon_();
  });
  coaFitObs.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden", "class", "src"], characterData: true });
} catch (e) { /* fits on resize */ }
document.addEventListener("DOMContentLoaded", coaFitSoon_);

// ---- OFFLINE MODE: the browser keeps its own copy of the page (sw.js), and this device remembers the last look,
// title, log-in times and logos, so the scanner opens and looks right even without internet
const COA_LAST_KEY = "coaLastSheet", COA_ASSET_KEY = "coaLastAssets";
function coaOfflineStart_() {
  try { if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) navigator.serviceWorker.register("sw.js").catch(() => {}); } catch (e) { /* no offline copy */ }
  try {                                                                           // the logos and the uploaded background last received
    const a = JSON.parse(localStorage.getItem(COA_ASSET_KEY) || "null");
    if (a && a.url === COA_SRC) { COA_ASSETS.office = coaPic_(a.office); COA_ASSETS.agency = coaPic_(a.agency); COA_ASSETS.bg = coaPic_(a.bg); COA_ASSETS.rev = typeof a.rev === "string" ? a.rev : null; }
  } catch (e) { /* none kept */ }
  try {                                                                           // the look, the title and the times last received (the numbers only from today)
    const m = JSON.parse(localStorage.getItem(COA_LAST_KEY) || "null");
    if (m && m.url === COA_SRC && m.data) {
      coaApplySheet_(m.data, m.day === new Date().toDateString() ? "today" : true);
      if (m.day === new Date().toDateString() && typeof m.data.present === "number" && typeof m.data.total === "number") {
        coaEl("counter-present").textContent = m.data.present; coaEl("counter-total").textContent = m.data.total; coaEl("counter-absent").textContent = Math.max(0, m.data.total - m.data.present);
      }
    }
  } catch (e) { /* none kept */ }
}

// The numbers (Registered, Present, Absent), the title and the look, from the sheet; every 30 seconds
async function refreshAttendanceCount() {
  if (COA_NO_LINK) { const t = coaEl("event-title"); if (t) t.textContent = COA_NO_LINK_MSG; return; }
  if (!navigator.onLine) return;
  try {
    const sep = SCRIPT_URL.includes("?") ? "&" : "?";
    const res = await fetch(SCRIPT_URL + sep + "t=" + Date.now() + "&pq=" + (offlineQueue.length + coaSending.length + heldScans.length) + "&st=" + encodeURIComponent(coaStation || "") + COA_Q, { redirect: "follow" });   // the sheet warns Start New Training while scans wait here
    const data = await res.json();
    coaApplySheet_(data);
    try { localStorage.setItem(COA_LAST_KEY, JSON.stringify({ day: new Date().toDateString(), url: COA_SRC, data: { theme: data.theme, title: data.title, schedule: data.schedule, present: data.present, total: data.total, program: data.program, evalQr: data.evalQr, testMode: data.testMode } })); } catch (eS) { /* not kept */ }
  } catch (err) {
    console.warn("Could not refresh the attendance numbers:", err);
    const titleEl = coaEl("event-title");
    if (titleEl && /^Loading/.test(titleEl.textContent)) titleEl.textContent = "Seminar Attendance Scanner";
  }
}

// ---- RECENT SCANS on this device (kept for today, also after a reload)
const COA_RECENT_KEY = "coaRecentScans" + (COA_TID ? "_" + COA_TID : "");
let coaRecent = [];
function coaRecentLoad_() {
  try { const v = JSON.parse(localStorage.getItem(COA_RECENT_KEY) || "{}"); coaRecent = v && v.day === new Date().toDateString() && Array.isArray(v.list) ? v.list : []; } catch (e) { coaRecent = []; }
  coaRecent.forEach(e => { if (e.status === "sending") { e.status = "offline"; e.note = "Waiting to send"; } });   // the page was closed before the answer
  coaRecentRender_();
}
function coaRecentAdd_(e) {
  coaRecent.unshift({ name: String(e.name || "").slice(0, 120), status: e.status, note: String(e.note || "").slice(0, 40), t: Date.now(), ...(e.id ? { id: e.id } : {}) });
  coaRecent = coaRecent.slice(0, 20);
  coaRecentKeep_();
}
// the line of a scan shown at once: Sending, then what the sheet answered. A refusal whose line is gone gets a new one.
function coaRecentUpdate_(id, e) {
  const x = coaRecent.find(r => r.id === id);
  if (!x) { if (e.status === "error") coaRecentAdd_(Object.assign({ id: id }, e)); return; }
  if (e.name) x.name = String(e.name).slice(0, 120);
  x.status = e.status; x.note = String(e.note || "").slice(0, 40);
  coaRecentKeep_();
}
function coaRecentKeep_() {
  try { localStorage.setItem(COA_RECENT_KEY, JSON.stringify({ day: new Date().toDateString(), list: coaRecent })); } catch (err) { /* kept until the page closes */ }
  coaRecentRender_();
}
function coaRecentItem_(e, withNote) {                                         // built with textContent: names are never read as HTML
  const li = document.createElement("li"), dot = document.createElement("i"), nm = document.createElement("span"), tm = document.createElement("span");
  dot.className = "r-dot " + e.status; nm.className = "r-name"; nm.textContent = e.name; tm.className = "r-time";
  tm.textContent = new Date(e.t).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  li.title = e.name + (e.note ? " \u2014 " + e.note : "");
  li.append(dot, nm);
  if (withNote && e.note) { const n = document.createElement("span"); n.className = "r-note"; n.textContent = e.note; li.append(n); }
  li.append(tm);
  return li;
}
function coaRecentRender_() {
  const chips = coaEl("recent-chips"), strip = coaEl("recent-strip"), list = coaEl("hh-recent"), cam = coaEl("cam-recent");
  document.body.classList.toggle("coa-has-camrecent", !!cam);
  if (cam) {
    cam.innerHTML = "";
    if (!coaRecent.length) { const li = document.createElement("li"); li.className = "r-empty"; li.textContent = "No scans yet today."; cam.appendChild(li); }
    coaRecent.slice(0, 6).forEach(e => cam.appendChild(coaRecentItem_(e, true)));
  }
  if (chips) { chips.innerHTML = ""; coaRecent.slice(0, 5).forEach(e => chips.appendChild(coaRecentItem_(e, false))); }
  if (strip) strip.hidden = !coaRecent.length;
  if (list) {
    list.innerHTML = "";
    if (!coaRecent.length) { const li = document.createElement("li"); li.className = "r-empty"; li.textContent = "No scans yet today."; list.appendChild(li); }
    coaRecent.slice(0, 10).forEach(e => list.appendChild(coaRecentItem_(e, true)));
  }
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
  coaCamStatus_(ok ? "ready" : "blocked", ok ? "Scanner ready" : "Click the page");
}
window.addEventListener("focus", coaFocusState_);
window.addEventListener("blur", coaFocusState_);
async function coaSetMode_(m) {
  coaMode = m === "handheld" ? "handheld" : "camera";
  try { localStorage.setItem(COA_MODE_KEY, coaMode); } catch (e) { /* this time only */ }
  document.body.classList.toggle("coa-handheld", coaMode === "handheld");
  document.querySelectorAll(".mode-sw button").forEach(b => b.classList.toggle("on", b.getAttribute("data-m") === coaMode));
  const view = document.querySelector(".scan-view"), hh = coaEl("hh-view"), hint = coaEl("scan-hint"), sel = coaEl("cam-select");
  if (view) view.hidden = coaMode === "handheld";
  if (hh) hh.hidden = coaMode !== "handheld";
  if (hint) hint.textContent = coaMode === "handheld" ? "Point the handheld scanner at the participant\u2019s QR code." : "Position the participant\u2019s QR code within the frame.";
  if (coaMode === "handheld") {
    if (sel) sel.hidden = true;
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
  b.textContent = coaStation ? "Station: " + coaStation : "Set station";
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
  if (btn) { btn.hidden = !allowed; btn.textContent = coaGate ? "Breaks: ON" : "Breaks"; btn.classList.toggle("set", coaGate); btn.setAttribute("aria-pressed", coaGate ? "true" : "false"); }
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
    const h = document.createElement("span"); h.className = "out-h"; h.textContent = "Out now (" + list.length + ")"; out.appendChild(h);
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
let manualMode = "checkin";   // "checkin" or "void"
let voidSelected = null;      // the scan chosen for voiding

function manualEl(id) {
  return document.getElementById(id);
}

// Sends a request to the backend with the training's link, the station and this device's ID
async function postToBackend(payload) {
  if (COA_NO_LINK) throw new Error(COA_NO_LINK_MSG);
  const response = await fetch(SCRIPT_URL, {
    method: "POST",
    mode: "cors",
    headers: { "Content-Type": "text/plain;charset=utf-8" },
    body: JSON.stringify({ station: coaStation, deviceId: coaDeviceId_(), ...payload, ...COA_AUTH })
  });
  if (!response.ok) throw new Error(`HTTP Error: ${response.status}`);
  return response.json();
}

function manualShowStep(step) {
  ["pin", "search", "confirm", "walkin", "voidlist", "voidconfirm", "status"].forEach(name => {
    manualEl("manual-step-" + name).hidden = (name !== step);
  });
}

function resetManualLockTimer() {
  clearTimeout(manualLockTimer);
  manualLockTimer = setTimeout(lockManual, MANUAL_AUTO_LOCK_MS);
}

// Forget the code and the participant list; the next opening asks for the code again
function lockManual() {
  clearTimeout(manualLockTimer);
  manualPin = null;
  manualParticipants = [];
  manualSelected = null;
  if (manualOpen) showManualPinStep();
}

function showManualPinStep() {
  manualShowStep("pin");
  manualEl("manual-pin").value = "";
  manualEl("manual-pin-error").textContent = "";
  setTimeout(() => manualEl("manual-pin").focus(), 50);
}

function setManualMode(mode) {
  manualMode = mode;
  const isVoid = mode === "void", isStatus = mode === "status", special = isVoid || isStatus;
  manualEl("manual-title").textContent = isVoid ? "Void a wrong scan" : (isStatus ? "Logs of Today" : "Manual Check-in");
  manualEl("manual-search").placeholder = isVoid ? "Search the participant whose scan is wrong..." : (isStatus ? "Search the participant to check..." : "Search name, number or office...");
  manualEl("manual-walkin-btn").hidden = special;
  manualEl("manual-void-btn").hidden = special;
  manualEl("manual-status-btn").hidden = special;
  manualEl("manual-mode-back").hidden = !special;
}

function goToManualSearch() {
  manualSelected = null;
  manualShowStep("search");
  manualEl("manual-search").value = "";
  renderManualResults("");
  resetManualLockTimer();
  setTimeout(() => manualEl("manual-search").focus(), 50);
}

function openManualModal() {
  if (!navigator.onLine) {
    playError("Manual check-in needs an internet connection.");
    return;
  }
  manualOpen = true;
  manualEl("manual-overlay").hidden = false;
  setManualMode("checkin");
  if (!manualPin) postToBackend({ action: "ping" }).catch(() => {});   // wakes the script while the code is being typed, so checking it is quick

  if (manualPin && manualParticipants.length > 0) {
    goToManualSearch();       // still unlocked from a recent use
  } else {
    showManualPinStep();
  }
}

function closeManualModal() {
  manualOpen = false;
  coaInstantAsk = false;
  manualEl("manual-overlay").hidden = true;
}

async function unlockManual() {
  if (manualBusy) return;

  const pin = manualEl("manual-pin").value.trim();
  const errorEl = manualEl("manual-pin-error");
  const unlockBtn = manualEl("manual-unlock");

  if (!pin) {
    errorEl.textContent = "Please enter the security code.";
    return;
  }

  manualBusy = true;
  unlockBtn.disabled = true;
  unlockBtn.textContent = "Checking...";
  errorEl.textContent = "";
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
      } else goToManualSearch();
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
    addHint("Type a name, participant number or office.");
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
    playError("Manual check-in needs an internet connection.");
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
      scanId: coaTryId_("manual|" + manualSelected.id),
      timestamp: new Date().toISOString()
    });

    if (!coaServerBusy_(result.message)) coaTry = null;                                     // answered: the next one is a new check-in
    if (result.status === "success") {
      closeManualModal();
      playSuccess(result.message, { title: result.test ? "Test Check-in \u2014 Not Recorded" : "Checked In", person: result.person || manualSelected, late: result.late, recent: "Manual", test: !!result.test });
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
      scanId: coaTryId_("walkin|" + val("wi-surname") + "|" + val("wi-first") + "|" + val("wi-mi") + "|" + val("wi-suffix")),
      timestamp: new Date().toISOString()
    });
    if (!coaServerBusy_(result.message)) coaTry = null;                                     // answered: the next one is a new walk-in
    if (result.status === "success") {
      if (result.participant) manualParticipants.push(result.participant);
      coaRosterRefresh_();
      closeManualModal();
      playSuccess(result.message, { title: "Walk-in Checked In", person: result.person || result.participant, recent: "Walk-in" });
      refreshAttendanceCount();
    } else if (result.code === "PIN") {
      lockManual();
      manualEl("manual-pin-error").textContent = result.message || "Incorrect security code.";
    } else {
      errorEl.innerHTML = result.message || "Could not add this participant.";
    }
  } catch (err) {
    console.warn("Walk-in failed:", err);
    errorEl.textContent = "Connection problem. Nothing was saved. Please try again.";
  } finally {
    manualBusy = false; btn.disabled = false; btn.textContent = "Add & check in";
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
      playSuccess(result.message, { kind: "info", title: "Scan Voided" });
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
    manualBusy = false; btn.disabled = false; btn.textContent = "Void scan";
    resetManualLockTimer();
  }
}

function initManualCheckin() {
  const openBtn = manualEl("manual-open-btn");
  if (!openBtn) return; // page without the manual check-in markup

  openBtn.addEventListener("click", openManualModal);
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
    setTimeout(() => manualEl("manual-search").focus(), 50);
  });
  manualEl("manual-confirm").addEventListener("click", confirmManual);
  manualEl("manual-walkin-btn").addEventListener("click", openWalkInForm);
  manualEl("manual-void-btn").addEventListener("click", () => { setManualMode("void"); goToManualSearch(); });
  manualEl("manual-status-btn").addEventListener("click", () => { setManualMode("status"); goToManualSearch(); });
  manualEl("status-back").addEventListener("click", goToManualSearch);
  manualEl("manual-mode-back").addEventListener("click", () => { setManualMode("checkin"); goToManualSearch(); });
  manualEl("wi-back").addEventListener("click", goToManualSearch);
  manualEl("wi-save").addEventListener("click", saveWalkIn);
  manualEl("void-list-back").addEventListener("click", goToManualSearch);
  manualEl("void-back").addEventListener("click", () => manualShowStep("voidlist"));
  manualEl("void-confirm").addEventListener("click", confirmVoid);
  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && manualOpen) closeManualModal();
  });
}

// ====================================================
// INITIALIZE SCANNER ENGINE
// ====================================================

document.addEventListener("DOMContentLoaded", () => {
  if (COA_PREVIEW) { coaPreviewStart_(); return; }
  coaOfflineStart_();
  updateNetworkUI();

  // If scans were left in the queue (e.g. page was closed while offline), send them now
  syncOfflineQueue();

  // Manual check-in button & window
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
  el.className = "cam-status " + cls; el.lastChild.textContent = text;
}
function coaCamMessage_(html, retry) {
  const box = coaEl("cam-msg"); if (!box) return;
  if (!html) { box.hidden = true; box.innerHTML = ""; return; }
  box.innerHTML = "<div>" + html + "</div>" + (retry ? '<button type="button">Try Again</button>' : "");
  box.hidden = false;
  const b = box.querySelector("button"); if (b) b.onclick = () => startCamera();
}
async function startCamera(cameraId) {
  if (coaCamBusy || coaMode === "handheld") return;
  if (typeof Html5Qrcode === "undefined") { coaCamStatus_("blocked", "Camera not available"); coaCamMessage_("The QR reader could not be loaded. Check the internet connection, then reload the page.", false); return; }
  coaCamBusy = true;
  coaCamStatus_("starting", "Starting the camera...");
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
    coaFillCameraList_();
    coaTorchSetup_();
  } catch (err) {
    const t = String(err && (err.name || err.message) || err);
    const blocked = /NotAllowed|Permission|denied/i.test(t), none = /NotFound|Requested device not found|OverconstrainedError/i.test(t);
    coaCamStatus_("blocked", blocked ? "Camera blocked" : none ? "No camera found" : "Camera problem");
    coaCamMessage_(blocked ? "The browser is not allowed to use the camera.<br>Click the camera icon in the address bar, choose <b>Allow</b>, then press Try again."
      : none ? "No camera was found. Connect a webcam, then press Try again." : "The camera could not start (" + t.replace(/[<>&]/g, "") + ").<br>Close other apps that use the camera, then press Try again.", true);
  } finally { coaCamBusy = false; }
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
  if (cams.length < 2) { sel.hidden = true; return; }
  sel.innerHTML = "";
  cams.forEach((c, i) => { const o = document.createElement("option"); o.value = c.id; o.textContent = c.label || ("Camera " + (i + 1)); if (c.id === active) o.selected = true; sel.appendChild(o); });
  sel.hidden = false;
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
  fetch(SCRIPT_URL + sep + "assets=1&t=" + Date.now() + COA_Q, { redirect: "follow" }).then(r => r.json()).then(d => {
    const a = (d && d.assets) || {};
    COA_ASSETS.office = coaPic_(a.office); COA_ASSETS.agency = coaPic_(a.agency); COA_ASSETS.bg = coaPic_(a.bg);
    COA_ASSETS.rev = typeof a.rev === "string" ? a.rev : t.assetRev;
    COA_ASSETS.loading = false;
    try { localStorage.setItem(COA_ASSET_KEY, JSON.stringify({ url: COA_SRC, rev: COA_ASSETS.rev, office: COA_ASSETS.office, agency: COA_ASSETS.agency, bg: COA_ASSETS.bg })); }
    catch (eK) { try { localStorage.setItem(COA_ASSET_KEY, JSON.stringify({ url: COA_SRC, rev: COA_ASSETS.rev, office: COA_ASSETS.office, agency: COA_ASSETS.agency, bg: "" })); } catch (eK2) { /* too large to keep */ } }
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
    b = document.createElement("button"); b.id = "coa-night-btn"; b.type = "button";
    b.onclick = function () {
      if (COA_PREVIEW) return;                                                   // the preview does not change this device's night setting
      const on = !document.body.classList.contains("coa-night");
      try { localStorage.setItem("coaNight", (on ? "on" : "off") + "|" + new Date().toDateString()); } catch (e) { /* not saved */ }
      document.body.classList.toggle("coa-night", on); coaNightButton_(on);
    };
    (document.getElementById("coa-night-slot") || document.body).appendChild(b);
  }
  b.textContent = night ? "☀" : "☾"; b.title = night ? "Back to the day look" : "Night mode";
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
      const u = !ok || t.logoMode === "off" ? "" : typeof t.assetRev === "string" ? fromSheet                 // the picture sent by the sheet
        : (typeof t[p[2]] === "string" && /^https:\/\/drive\.google\.com\/thumbnail\?id=[\w-]+&sz=w\d+$/.test(t[p[2]]) ? t[p[2]] : "");   // an older sheet: the Drive link
      el.onerror = function () { el.hidden = true; el.removeAttribute("src"); if (slot) slot.hidden = true; };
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
      if (!sub.dataset.orig) sub.dataset.orig = sub.innerHTML;                   // the line written in index.html
      if (ok && typeof t.subtitle === "string" && t.showSubtitle !== undefined) {
        const txt = t.subtitle.replace(/[\r\n]+/g, " ").slice(0, 120);
        if (sub.textContent !== txt) sub.textContent = txt;
        sub.hidden = t.showSubtitle === "off" || !txt;
      } else { if (sub.innerHTML !== sub.dataset.orig) sub.innerHTML = sub.dataset.orig; sub.hidden = false; }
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
    const A = hex(t.accent, "#1e56c8"), D = hex(t.dark, "#0a2a66"), TB = hex(t.titleBg, "#0a2a66"), TT = hex(t.titleText, "#ffffff"), TN = hex(t.tint, "#eef3fa");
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
  if (state === "late") coaSetStatus_("warn", "Recorded \u2014 Late", greet + "<br><small>Arrived 8:42 AM \u2022 log-in time 8:00 AM</small>" + (coaPreviewLateNote_ ? "<br><b>" + coaPreviewLateNote_ + "</b>" : ""));
  else if (state === "error") coaSetStatus_("error", "Invalid QR Code", "This QR code is not valid for this training.<br><small>Please go to the registration desk.</small>");
  else coaSetStatus_("success", "Attendance Recorded", greet);
  if (state !== "error") coaSetPerson_(sample, new Date()); else coaSetPerson_(null);
}
let coaPreviewGreeting_ = "", coaPreviewLateNote_ = "", coaPreviewPerson_ = null;   // the line under the name, as the console sends it
function coaPreviewStart_() {
  updateClockAndDate(); setInterval(updateClockAndDate, 1000);
  ["coa-station", "manual-open-btn", "coa-fs-btn"].forEach(id => { const el = coaEl(id); if (el) el.disabled = true; });
  if (queueBadge) { queueBadge.className = "net-pill online"; queueBadge.innerHTML = "<i></i><span>Online</span>"; }
  ["counter-total", "counter-present", "counter-absent"].forEach((id, i) => { const el = coaEl(id); if (el) el.textContent = [26, 24, 2][i]; });
  const reader = coaEl("reader");
  if (reader) reader.innerHTML = '<div style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:#94a3b8;font-weight:600;letter-spacing:.3px;background:linear-gradient(135deg,#1e293b,#0f172a)">Camera (preview)</div>';
  coaCamStatus_("ready", "Camera Ready");
  coaRecent = [
    { name: "Juan Dela Cruz", status: "ok", note: "", t: Date.now() },
    { name: "Maria Santos", status: "late", note: "Late", t: Date.now() - 60000 },
    { name: "Pedro Reyes", status: "ok", note: "", t: Date.now() - 120000 }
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
    const tt = String(d.title || "").slice(0, 300) || "Seminar Attendance Scanner", te = coaEl("event-title");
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
