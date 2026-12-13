// ====================================================
// FEEDBACK STATES: what the scanner tells the operator after each event.
// Loaded before script.js. It holds no scanning or network logic: only the table of states, how a server answer is
// matched to a state, the sounds, and the messages read out by screen readers.
//
// Every state has: a color family (kind), an icon, a badge and a title. The card ALWAYS shows icon + words, so the
// meaning never depends on color. Two states are easy to confuse and are kept visibly apart:
//   success / late / duplicate  = the SERVER answered (a "Confirmed" record)
//   saved                       = only THIS DEVICE holds the scan (NOT confirmed; blue, "Saved on This Device Only")
// ====================================================
const COA_STATES = {
  idle:      { kind: "idle",    icon: "i-scan",      badge: "Ready",                   title: "Ready to Scan",                 record: "" },
  busy:      { kind: "busy",    icon: "i-hourglass", badge: "Recording",               title: "Recording…",               record: "waiting" },
  success:   { kind: "success", icon: "i-check",     badge: "Confirmed by Server",     title: "Attendance Recorded",           record: "confirmed", sound: "success", status: "Present" },
  late:      { kind: "warn",    icon: "i-late",      badge: "Confirmed by Server",     title: "Recorded — Late",          record: "confirmed", sound: "success", status: "Present (Late)" },
  duplicate: { kind: "warn",    icon: "i-repeat",    badge: "Already Logged",          title: "Already Logged",                record: "confirmed", sound: "soft",    status: "Already Logged",
               help: "Nothing new was recorded. The participant is already on the log." },
  unknown:   { kind: "error",   icon: "i-help",      badge: "Not Recorded",            title: "Unknown QR Code",               record: "none",      sound: "error",   status: "Not Recorded",
               help: "This is not a participant QR code, so it was not sent. Ask the participant for the QR code from the advisory email." },
  notreg:    { kind: "error",   icon: "i-user-x",    badge: "Not Recorded",            title: "Participant Not Registered",    record: "none",      sound: "error",   status: "Not Recorded",
               help: "This number is not on the participant list. Send the participant to the registration desk." },
  wrongsem:  { kind: "error",   icon: "i-cal-x",     badge: "Not Recorded",            title: "Wrong Seminar",                 record: "none",      sound: "error",   status: "Not Recorded",
               help: "This QR code belongs to another seminar. Ask for the QR code for this seminar." },
  invalid:   { kind: "error",   icon: "i-qr-x",      badge: "Not Recorded",            title: "Invalid QR Code",               record: "none",      sound: "error",   status: "Not Recorded",
               help: "The code is not valid for this seminar (it may belong to another one, or be damaged). Try again, or ask the registration desk." },
  camera:    { kind: "error",   icon: "i-cam-off",   badge: "Camera Unavailable",      title: "Camera Unavailable",            record: "none",      sound: "",        status: "",
               help: "You can still type the code below, use a handheld scanner, or ask a coordinator." },
  saved:     { kind: "local",   icon: "i-device",    badge: "Saved on This Device Only", title: "Saved on This Device",        record: "local",     sound: "saved",   status: "Saved on this device (not confirmed)",
               help: "The server has <b>not</b> confirmed this attendance yet. It is sent automatically when the connection returns." },
  pending:   { kind: "info",    icon: "i-hourglass", badge: "Sync Pending",            title: "Synchronization Pending",       record: "local",     sound: "" },
  synced:    { kind: "success", icon: "i-cloud-ok",  badge: "Sync Complete",           title: "Synchronization Successful",    record: "confirmed", sound: "chime" },
  syncfail:  { kind: "error",   icon: "i-cloud-x",   badge: "Sync Failed",             title: "Synchronization Failed",        record: "local",     sound: "error-soft",
               help: "The scans are still safe on this device. Check the connection, then press <b>Sync Now</b>." },
  // Phase 3: decided on THIS device against the training package, or a storage failure
  localdup:  { kind: "warn",    icon: "i-repeat",    badge: "Already Scanned Here",    title: "Already Scanned",               record: "local",     sound: "soft",    status: "Already scanned on this device",
               help: "This participant was scanned on this device a few minutes ago. Nothing new was saved." },
  notday:    { kind: "error",   icon: "i-cal-x",     badge: "Not Recorded",            title: "Not a Training Day",            record: "none",      sound: "error",   status: "Not Recorded",
               help: "Today is not one of this training's days in the loaded package. Check the device date, or ask a coordinator to load the right package." },
  pkgissue:  { kind: "error",   icon: "i-warn",      badge: "Not Recorded",            title: "Training Package Not Ready",    record: "none",      sound: "error",   status: "Not Recorded",
               help: "The training package on this device is locked or expired. A coordinator must unlock it or load a new one (Coordinator Tools > Training Package)." },
  notsaved:  { kind: "error",   icon: "i-warn",      badge: "NOT SAVED",               title: "Scan NOT Saved",                record: "none",      sound: "error",   status: "Not saved",
               help: "This device could not store the scan, and the server did not confirm it. <b>Write down the participant number and the time on the paper log now.</b> Do not close the page. Tell a coordinator (Recovery Guide: storage failure)." },
  test:      { kind: "info",    icon: "i-info",      badge: "Test — Not Recorded", title: "Test Scan — Not Recorded", record: "none",     sound: "success", status: "Test (not recorded)" },
  info:      { kind: "info",    icon: "i-info",      badge: "Information",             title: "Information",                   record: "" },
  warn:      { kind: "warn",    icon: "i-warn",      badge: "Please Note",             title: "Please Note",                   record: "" },
  error:     { kind: "error",   icon: "i-x-circle",  badge: "Not Recorded",            title: "Scan Not Recorded",             record: "none",      sound: "error",   status: "Not Recorded" }
};
const COA_ERROR_STATES = ["unknown", "notreg", "wrongsem", "invalid", "camera", "syncfail", "error", "notday", "pkgissue", "notsaved"];
const COA_KIND_STATE = { idle: "idle", busy: "busy", success: "success", warn: "warn", error: "error", local: "saved", info: "info" };

function coaPlain_(html) { const d = document.createElement("div"); d.innerHTML = String(html || ""); return (d.textContent || "").replace(/\s+/g, " ").trim(); }

// Decides which state an answer is. kind: what the caller thinks (success | warn | error | info); o.state wins when a caller knows.
// The server's wording is matched, so a "not valid" answer becomes Invalid QR Code, "already logged" becomes Already Logged, and so on.
// "Wrong Seminar" appears when the server sends code "WRONG_SEMINAR" or says so in words. The prototype's server does not
// tell a wrong-seminar code from any other invalid code (the check code differs per training), so today it shows as Invalid.
function coaClassify_(kind, title, msg, o) {
  o = o || {};
  if (o.state && COA_STATES[o.state]) return o.state;
  const t = (coaPlain_(title) + " " + coaPlain_(msg)).toLowerCase();
  if (o.code === "WRONG_SEMINAR" || /(wrong|different|another|other) (seminar|training)/.test(t)) return "wrongsem";
  if (o.test && (kind === "success" || kind === "info")) return "test";
  if (o.late && (kind === "success" || kind === "warn")) return "late";
  if (/recorded\s*[\u2014-]\s*late/.test(t)) return "late";
  if (/already logged|already (recorded|checked)|duplicate/.test(t)) return "duplicate";
  if (kind === "error") {
    if (/not valid|invalid|check code|tamper/.test(t)) return "invalid";
    if (/not found|not in the masterlist|not registered|no participant/.test(t)) return "notreg";
    if (/unknown/.test(t)) return "unknown";
    if (/camera/.test(t)) return "camera";
    return "error";
  }
  if (kind === "warn") return "warn";
  if (kind === "info") return "info";
  return "success";
}
function coaIsErrorState_(st) { return COA_ERROR_STATES.indexOf(st) >= 0; }

// ---- icons (the <symbol>s are in index.html)
function coaIconEl_(id) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg"), use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  svg.setAttribute("class", "ico"); svg.setAttribute("aria-hidden", "true");
  use.setAttribute("href", "#" + id); svg.appendChild(use);
  return svg;
}

// ---- sounds: the console's sound switch (COA_SOUND) and this device's own switch must both be on.
// success = the sound chosen on the console; soft = a gentle ding (duplicate); saved = a short beep that is different from
// the success sound (so a scan kept only on the device never sounds like a confirmed one); error = the error sound.
const COA_SOUND_FILES = { soft: "assets/sounds/ding.mp3", saved: "assets/sounds/beep.mp3", chime: "assets/sounds/chime.mp3" };
const COA_SOUND_VOL = { success: 1, error: 1, soft: .7, saved: .8, chime: .6, "error-soft": .5 };
const COA_DEVICE_SOUND_KEY = "coaDeviceSound";
let coaDeviceSound = true;
try { coaDeviceSound = localStorage.getItem(COA_DEVICE_SOUND_KEY) !== "off"; } catch (e) { coaDeviceSound = true; }
const coaAudioCache_ = {};
function coaPlay_(name) {
  try {
    if (!name || !coaDeviceSound || (typeof COA_SOUND !== "undefined" && !COA_SOUND)) return;
    let a = null;
    if (name === "success") a = document.getElementById("scan-sound");
    else if (name === "error" || name === "error-soft") a = document.getElementById("error-sound");
    else if (COA_SOUND_FILES[name]) a = coaAudioCache_[name] || (coaAudioCache_[name] = new Audio(COA_SOUND_FILES[name]));
    if (!a) return;
    a.volume = COA_SOUND_VOL[name] == null ? 1 : COA_SOUND_VOL[name];
    a.currentTime = 0;
    const p = a.play(); if (p && p.catch) p.catch(() => { /* the browser needs a tap first */ });
  } catch (e) { /* no sound */ }
}

// ---- screen readers: the colored card is not itself a live region; these two are (polite for normal results, assertive for problems)
function coaSay_(text, urgent) {
  const el = document.getElementById(urgent ? "sr-assertive" : "sr-polite"); if (!el) return;
  el.textContent = "";
  setTimeout(() => { el.textContent = String(text || ""); }, 60);        // a short gap, so the same words are read again
}
// "Saved on This Device. Juan Dela Cruz. Not yet confirmed by the server."
function coaSayResult_(state, title, person, msgHtml) {
  const s = COA_STATES[state] || COA_STATES.info;
  const rec = s.record === "local" ? "Saved on this device only. The server has not confirmed it yet." : s.record === "confirmed" ? "Confirmed by the server." : "";
  const parts = [title || s.title, person && person.name ? person.name : "", coaPlain_(msgHtml), rec].filter(Boolean);
  coaSay_(parts.join(". ").replace(/\.\s*\./g, "."), coaIsErrorState_(state));
}
