// ====================================================
// INTERFACE EXTRAS (loaded after script.js, which it uses)
//   - the header's date and session, the status bar, the sync chip and the counters
//   - the camera permission and scanning status chips
//   - the typed-code fallback and this device's sound switch
//   - Coordinator Tools: the menu, Synchronization Review (pending, failed, history), and Backup and Recovery
//
// Nothing here talks to the server. The scan, the queue and the server calls stay in script.js.
// The coordinator tools are behind the security code, which the SERVER checks (see script.js, unlockManual). This is a
// shared code with no personal attribution: it is a convenience gate, not strong security. See SCANNER_UI_GUIDE.md.
// ====================================================

function coaFmtTime_(ms, secs) {
  return new Date(ms).toLocaleTimeString("en-US", secs === false ? { hour: "numeric", minute: "2-digit" } : { hour: "numeric", minute: "2-digit", second: "2-digit" });
}
function coaAgo_(ms) {
  const m = Math.floor((Date.now() - ms) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return m + " min ago";
  const h = Math.floor(m / 60);
  return h < 24 ? h + " hr ago" : Math.floor(h / 24) + " day" + (h < 48 ? "" : "s") + " ago";
}
function coaPlural_(n, w) { return n + " " + w + (n === 1 ? "" : "s"); }
// the participant number without the check code ("14-K7Q2" -> "14"): the check code is never shown or written to the review lists
function coaShownId_(id) { return String(id || "").replace(/^(\d+)-[A-Za-z0-9]{4}$/, "$1"); }

// ---------- header: training date and session ----------
function coaHeaderPaint_() {
  const d = coaEl("hdr-date"), s = coaEl("hdr-session");
  if (d) { const t = new Date().toLocaleDateString("en-US", { weekday: "short", month: "long", day: "numeric", year: "numeric" }); if (d.textContent !== t) d.textContent = t; }
  if (s) { const t = coaSessionText_(); if (s.textContent !== t) s.textContent = t; }
}

// ---------- failed scans: refused by the server (rejected), an error answer, sending failed 3 times, or a scan this
// backend cannot take (another training's link); a lost connection alone is still "pending" (it is retried by itself) ----------
function coaIsFailed_(it) { return it.state === "rejected" || !!it.foreign || (it.state === "failed" && !!it.lastError && (!it.net || (it.tries || 0) >= 3)); }
function coaFailedItems_() { return offlineQueue.filter(coaIsFailed_); }

// ---------- status bar, sync chip, counters ----------
function coaStatusPaint_() {
  const n = offlineQueue.length, f = coaFailedItems_().length, on = navigator.onLine;
  const set = (id, t) => { const e = coaEl(id); if (e && e.textContent !== t) e.textContent = t; };
  // sync chip (header row)
  const chip = coaEl("sync-chip");
  if (chip) {
    let cls, text, icon;
    if (isSyncing) { cls = "sending"; text = "Sending " + coaPlural_(n, "Scan"); icon = "i-sync"; }
    else if (f) { cls = "failed"; text = "Sync Failed: " + f; icon = "i-cloud-x"; }
    else if (n) { cls = "pending"; text = coaPlural_(n, "Scan") + " Pending"; icon = "i-hourglass"; }
    else { cls = "ok"; text = "Nothing to Send"; icon = "i-cloud-ok"; }
    const key = cls + "|" + text;
    if (chip.getAttribute("data-k") !== key) {
      chip.setAttribute("data-k", key); chip.className = "chip sync-chip " + cls; chip.textContent = "";
      const sp = document.createElement("span"); sp.textContent = text; chip.append(coaIconEl_(icon), sp);
    }
  }
  // counters
  set("counter-pending", String(n));
  const pen = document.querySelector(".stat.pen"); if (pen) pen.classList.toggle("has", n > 0);
  // status bar
  set("sb-conn-v", !on ? "Offline" : coaServerFail ? "Server Not Reachable" : "Online");
  const conn = coaEl("sb-conn"); if (conn) conn.classList.toggle("offline", !on || coaServerFail);
  const cu = conn && conn.querySelector("use"); if (cu) cu.setAttribute("href", on && !coaServerFail ? "#i-wifi" : "#i-wifi-off");
  set("sb-sync-v", coaLastSync ? coaFmtTime_(coaLastSync) + " (" + coaAgo_(coaLastSync) + ")" : "Not Yet");
  set("sb-pending-v", String(n)); set("sb-failed-v", String(f));
  const bp = coaEl("sb-pending"), bf = coaEl("sb-failed");
  if (bp) bp.classList.toggle("has", n > 0);
  if (bf) { bf.classList.toggle("has", f > 0); bf.classList.add("bad"); }
  const sn = coaEl("sb-syncnow"); if (sn) sn.disabled = isSyncing;
  document.querySelectorAll(".app-ver").forEach(e => { if (e.textContent !== COA_VERSION) e.textContent = COA_VERSION; });
  if (typeof coaCoordMenuPaint_ === "function" && manualOpen) coaCoordMenuPaint_();
}

// ---------- camera permission ----------
const COA_PERM_TEXT = { granted: "Allowed", denied: "Blocked", prompt: "Not Asked Yet", unknown: "Unknown" };
function coaPermSet_(s) {
  const el = coaEl("cam-perm"); if (!el) return;
  const k = COA_PERM_TEXT[s] ? s : "unknown";
  el.className = "chip perm-chip " + k;
  el.querySelector("span").textContent = "Camera Permission: " + COA_PERM_TEXT[k];
}
async function coaPermStart_() {
  try {
    const st = await navigator.permissions.query({ name: "camera" });
    coaPermSet_(st.state); st.onchange = () => coaPermSet_(st.state);
  } catch (e) { coaPermSet_("unknown"); }                                 // the browser does not tell (Safari): the camera start sets it
}

// ---------- scanning status ----------
function coaScanStatePaint_() {
  const el = coaEl("scan-state"); if (!el) return;
  let cls, text, icon = "i-scan";
  if (COA_PREVIEW) { cls = "active"; text = "Scanning: Preview"; }
  else if (typeof manualOpen !== "undefined" && manualOpen) { cls = "paused"; text = "Scanning: Paused (Coordinator Tools Open)"; }
  else if (coaMode === "handheld") { if (document.hasFocus()) { cls = "active"; text = "Handheld Scanner: Ready"; } else { cls = "paused"; text = "Handheld Scanner: Click the Page"; } icon = "i-handheld"; }
  else if (!coaReader || !coaReader.isScanning) { cls = "off"; text = coaCamBusy ? "Scanning: Starting" : "Scanning: Off"; }
  else if (window.isProcessingScan) { cls = "busy"; text = "Scanning: Processing the Last Scan"; }
  else if (typeof coaLookup !== "undefined" && coaLookup) { cls = "busy"; text = "Scanning: My Attendance"; }
  else { cls = "active"; text = "Scanning: Active"; }
  const key = cls + "|" + text;
  if (el.getAttribute("data-k") === key) return;
  el.setAttribute("data-k", key); el.className = "chip scan-state-chip " + cls;
  el.querySelector("span").textContent = text;
  el.querySelector("use").setAttribute("href", "#" + icon);
  document.body.classList.toggle("coa-scan-busy", cls === "busy" || cls === "paused");
  document.body.classList.toggle("coa-scan-off", cls === "off");
}

// ---------- the typed-code fallback ----------
function coaCodeFormInit_() {
  const f = coaEl("code-form"), inp = coaEl("code-input"); if (!f || !inp) return;
  f.addEventListener("submit", e => {
    e.preventDefault();
    let v = String(inp.value || "").trim();
    if (!v) { coaSay_("Type the code first.", true); inp.focus(); return; }
    if (/^\d+-[A-Za-z0-9]{4}$/.test(v)) v = v.toUpperCase();
    inp.value = "";
    coaSubmit_(v, "typed");
    inp.focus();
  });
}

// ---------- this device's sound switch ----------
function coaSoundBtnInit_() {
  const b = coaEl("coa-sound-btn"); if (!b) return;
  const paint = () => {
    b.setAttribute("aria-pressed", coaDeviceSound ? "true" : "false");
    b.setAttribute("aria-label", coaDeviceSound ? "Sound on" : "Sound off");
    b.title = coaDeviceSound ? "Sound is on. Press to turn it off on this device." : "Sound is off. Press to turn it on.";
    b.querySelector("use").setAttribute("href", coaDeviceSound ? "#i-sound" : "#i-sound-off");
  };
  b.onclick = () => {
    coaDeviceSound = !coaDeviceSound;
    try { localStorage.setItem(COA_DEVICE_SOUND_KEY, coaDeviceSound ? "on" : "off"); } catch (e) { /* this session only */ }
    paint(); coaSay_(coaDeviceSound ? "Sound on." : "Sound off.");
    if (coaDeviceSound) coaPlay_("saved");
  };
  paint();
}

// ---------- download helper ----------
function coaDownload_(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type: type }));
  const a = document.createElement("a"); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
function coaStamp_() { const d = new Date(), p = n => String(n).padStart(2, "0"); return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + "-" + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds()); }

// ---------- who may export: the coordinator tools unlocked with the security code (checked by the server), or, without
// internet, the passphrase of the protected training package on this device (checked by decrypting it). Five minutes.
let coaOfflineAuthUntil = 0;
function coaExportAllowed_() { return !!manualPin || coaOfflineAuthUntil > Date.now(); }
function coaBackToMenu_() {
  if (manualPin) { showManualMenu(); return; }
  if (!navigator.onLine) { coaOfflineStepPaint_(); manualShowStep("offline"); return; }
  showManualPinStep();
}

// ====================================================
// COORDINATOR TOOLS: countdown, menu, offline screen
// ====================================================
function coaCoordTick_() {
  const c = coaEl("cm-count"); if (!c) return;
  const left = manualLockAt ? Math.max(0, manualLockAt - Date.now()) : 0, m = Math.floor(left / 60000), s = Math.floor(left / 1000) % 60;
  const t = m + ":" + String(s).padStart(2, "0"); if (c.textContent !== t) c.textContent = t;
  if (coaOfflineAuthUntil && coaOfflineAuthUntil <= Date.now()) { coaOfflineAuthUntil = 0; if (manualOpen && !manualPin && !navigator.onLine) { coaOfflineStepPaint_(); manualShowStep("offline"); } }
}
function coaCoordMenuPaint_() {
  const n = offlineQueue.length, f = coaFailedItems_().length, b = coaEl("cm-sync-badge"); if (!b) return;
  b.hidden = !n; b.textContent = n + " pending" + (f ? ", " + f + " failed" : ""); b.classList.toggle("bad", f > 0);
  const pb = coaEl("cm-pkg-badge"), pi = window.CoaLocal ? CoaLocal.packageInfo() : null;
  if (pb) { pb.hidden = !pi; if (pi) { pb.textContent = pi.expired ? "expired" : pi.locked ? "locked" : "loaded"; pb.classList.toggle("bad", pi.expired || pi.locked); } }
}
function coaOfflineStepPaint_() {
  const box = coaEl("offline-counts"); if (!box) return;
  const n = offlineQueue.length, f = coaFailedItems_().length;
  box.textContent = "";
  [["i-hourglass", coaPlural_(n, "Scan") + " Pending"], ["i-cloud-x", f + " Failed"]].forEach(a => { const c = document.createElement("span"); c.className = "chip"; const sp = document.createElement("span"); sp.textContent = a[1]; c.append(coaIconEl_(a[0]), sp); box.appendChild(c); });
  const pi = window.CoaLocal ? CoaLocal.packageInfo() : null, enc = !!(pi && pi.encrypted);
  coaEl("offline-pass-box").hidden = !enc; coaEl("offline-nopass").hidden = enc;
  coaEl("offline-pass").value = ""; coaEl("offline-pass-error").textContent = "";
}
async function coaOfflineUnlock_() {
  const pass = coaEl("offline-pass").value, err = coaEl("offline-pass-error");
  if (!pass) { err.textContent = "Type the package passphrase."; return; }
  err.textContent = "Checking...";
  try { await CoaLocal.unlockPackage(pass); } catch (e) { err.textContent = String(e.message || e); coaEl("offline-pass").select(); return; }
  coaOfflineAuthUntil = Date.now() + 5 * 60000;
  coaEl("offline-pass").value = ""; err.textContent = "";
  CoaLocal.addLog("auth", { outcome: "offline-passphrase", message: "Package unlocked and export allowed for 5 minutes with the package passphrase (offline)" });
  await CoaLocal.refreshMirror();
  coaBackupOpen_();
  coaSay_("Package unlocked. Backup and Recovery is open for five minutes.");
}

// ====================================================
// SYNCHRONIZATION REVIEW (Coordinator Tools): pending, failed, history
// ====================================================
let coaSyncTab = "pending", coaDiscardAsk = "";
function coaSyncReviewOpen_() {
  manualEl("manual-title").textContent = "Synchronization Review";
  coaSyncTab = coaFailedItems_().length ? "failed" : "pending";
  coaDiscardAsk = "";
  manualShowStep("sync");
  resetManualLockTimer();
  coaSyncReviewPaint_();
}
const COA_STATE_WORDS = { pending: "Waiting to Be Sent", sending: "Sending", failed: "Will Retry", rejected: "Refused by the Server", synced: "Confirmed by the Server", duplicate: "Already Recorded by the Server", discarded: "Set Aside (Not Sent)" };
function coaSyncItemEl_(it, bad) {
  const li = document.createElement("div"); li.className = "sync-item" + (bad ? " bad" : "");
  const who = document.createElement("div"); who.className = "si-n";
  who.textContent = (it.name ? it.name + " • " : "") + "No. " + coaShownId_(it.id) + " • " + (it.foreign ? "Another Training's Link" : (COA_STATE_WORDS[it.state] || it.state));
  const meta = document.createElement("div"); meta.className = "si-m";
  const when = it.timestamp ? new Date(it.timestamp) : null;
  meta.textContent = "Scanned " + (when && !isNaN(when) ? coaFmtTime_(when.getTime()) + " (" + coaAgo_(when.getTime()) + ")" : "at an unknown time") +
    (it.station ? " • Station: " + it.station : "") + (it.mode === "break" ? " • Breaks mode" : "") + (it.tries ? " • Attempts: " + it.tries : "") + (it.recovered ? " • Recovered" : "") +
    (it.state === "failed" && it.nextAttemptAt > Date.now() ? " • Next try " + coaFmtTime_(it.nextAttemptAt) : "");
  li.append(who, meta);
  if (it.foreign) { const er = document.createElement("div"); er.className = "si-m"; er.textContent = "This scan was saved for another training link and cannot be sent from here. Save a recovery file and send it from that training's scanner."; li.appendChild(er); }
  else if (it.lastError) { const er = document.createElement("div"); er.className = "si-m"; er.textContent = "Last problem: " + it.lastError + (it.lastTry ? " (" + coaFmtTime_(it.lastTry) + ")" : ""); li.appendChild(er); }
  if (bad) {
    const a = document.createElement("div"); a.className = "si-a";
    if (!it.foreign) {
      const r = document.createElement("button"); r.type = "button"; r.className = "btn btn-sm btn-outline-primary"; r.textContent = "Retry";
      r.setAttribute("aria-label", "Retry the scan of No. " + coaShownId_(it.id));
      r.onclick = async () => { await CoaLocal.retry([it.lid]); coaSyncReviewPaint_(); coaSay_("Queued again."); syncOfflineQueue({ manual: true }).then(coaSyncReviewPaint_); };
      a.appendChild(r);
    }
    const b = document.createElement("button"); b.type = "button"; b.className = "btn btn-sm btn-outline-danger";
    const ask = coaDiscardAsk === it.lid;
    b.textContent = ask ? "Confirm Set Aside" : "Set Aside";
    b.setAttribute("aria-label", (ask ? "Confirm setting aside the scan of No. " : "Set aside the scan of No. ") + coaShownId_(it.id));
    b.onclick = () => { if (!ask) { coaDiscardAsk = it.lid; coaSyncReviewPaint_(); return; } coaDiscardScan_(it.lid); };
    a.appendChild(b); li.appendChild(a);
  }
  return li;
}
// "Set aside": the scan is no longer sent. The transaction stays on this device (history and exports); nothing is deleted.
async function coaDiscardScan_(lid) {
  await CoaLocal.discard(lid);
  coaRecentConfirm_(lid, "error", "Set aside by a coordinator");
  coaDiscardAsk = "";
  updateNetworkUI(); coaSyncReviewPaint_();
  coaSay_("The scan was set aside. It will not be sent. It stays in this device's history.");
}
let coaHistSeq = 0;
function coaSyncReviewPaint_() {
  const body = coaEl("sync-body"); if (!body) return;
  const failed = coaFailedItems_(), pending = offlineQueue.filter(x => !coaIsFailed_(x));
  coaEl("tab-pending-n").textContent = pending.length; coaEl("tab-failed-n").textContent = failed.length;
  coaEl("tab-failed-n").classList.toggle("bad", failed.length > 0);
  ["pending", "failed", "history"].forEach(t => { const b = coaEl("tab-" + t); b.setAttribute("aria-selected", t === coaSyncTab ? "true" : "false"); b.tabIndex = t === coaSyncTab ? 0 : -1; });
  body.setAttribute("aria-labelledby", "tab-" + coaSyncTab);
  body.textContent = "";
  const note = txt => { const d = document.createElement("div"); d.className = "sync-note"; d.textContent = txt; body.appendChild(d); };
  const empty = txt => { const d = document.createElement("div"); d.className = "manual-hint"; d.textContent = txt; body.appendChild(d); };
  if (coaSyncTab === "pending") {
    note("These scans are saved on this device only. The server has not confirmed them, so they are not yet attendance records." + (window.CoaSync && !CoaSync.network ? " This scanner hands scans over by file (Backup and Recovery > Scan File)." : ""));
    if (!pending.length) empty("No scans are waiting to be sent.");
    pending.forEach(it => body.appendChild(coaSyncItemEl_(it, false)));
  } else if (coaSyncTab === "failed") {
    if (!failed.length) empty("No failed scans.");
    else {
      note("Each scan is decided on its own: one failed scan never holds back the others. Retry sends it again now; Set Aside stops sending it but keeps it in this device's history. Save a recovery file before setting scans aside.");
      failed.forEach(it => body.appendChild(coaSyncItemEl_(it, true)));
    }
  } else {
    const seq = ++coaHistSeq;
    empty("Reading the history...");
    Promise.all([CoaLocal.history(40), CoaLocal.logEntries(40, ["run", "export", "import", "error", "migration", "package", "storage", "auth"])]).then(([tx, log]) => {
      if (seq !== coaHistSeq || coaSyncTab !== "history") return;
      body.textContent = "";
      const h = t => { const d = document.createElement("h3"); d.className = "cm-h3"; d.textContent = t; body.appendChild(d); };
      h("Scans on This Device (Newest First)");
      if (!tx.length) empty("No scans are stored on this device.");
      tx.forEach(t => {
        const st = t.sync ? t.sync.state : "not-queued";
        const li = document.createElement("div"); li.className = "sync-item" + (st === "rejected" || st === "discarded" || st === "not-queued" ? " bad" : "");
        const n = document.createElement("div"); n.className = "si-n";
        const who = CoaLocal.nameOf(t.participantNo);
        n.textContent = (who ? who.name + " • " : "") + "No. " + t.participantNo + " • " + (COA_STATE_WORDS[st] || ({ "not-queued": "Not Sent: " + t.validation }[st]) || st);
        const m = document.createElement("div"); m.className = "si-m";
        m.textContent = coaFmtTime_(t.capturedAtMs) + " (" + coaAgo_(t.capturedAtMs) + ") • " + t.method + (t.mode === "break" ? " • Breaks mode" : "") + (t.origin !== "scan" ? " • " + t.origin : "") + " • ID " + t.txId.slice(0, 8);
        li.append(n, m); body.appendChild(li);
      });
      h("Synchronization History");
      if (!log.length) empty("Nothing has been sent from this device yet.");
      log.forEach(e => {
        const li = document.createElement("div"); li.className = "sync-item" + (e.kind === "error" || e.kind === "storage" ? " bad" : "");
        const n = document.createElement("div"); n.className = "si-n"; n.textContent = ({ run: "Sync Run", export: "Export", import: "Import", error: "Error", migration: "Upgrade", package: "Package", storage: "Storage Problem", auth: "Offline Unlock" }[e.kind] || e.kind) + (e.outcome ? " • " + e.outcome : "");
        const m = document.createElement("div"); m.className = "si-m"; m.textContent = coaFmtTime_(e.atMs) + " (" + coaAgo_(e.atMs) + ")" + (e.message ? " • " + e.message : "");
        li.append(n, m); body.appendChild(li);
      });
    }).catch(() => { if (seq === coaHistSeq) { body.textContent = ""; empty("The history could not be read from this device's storage."); } });
  }
}

// ====================================================
// BACKUP AND RECOVERY (js/recovery.js)
// ====================================================
let coaBackupPending = null;
function coaBackupOpen_() {
  manualEl("manual-title").textContent = "Backup and Recovery";
  coaBackupPending = null;
  manualEl("bk-file").value = ""; manualEl("bk-preview").textContent = ""; manualEl("bk-status").textContent = ""; manualEl("bk-apply").disabled = true;
  manualShowStep("backup");
  if (manualPin) resetManualLockTimer();
}
function coaScope_() { const r = document.querySelector("input[name=bk-scope]:checked"); return r ? r.value : "unsent"; }
async function coaExport_(kind) {
  const st = manualEl("bk-status");
  if (!coaExportAllowed_()) { st.textContent = "Saving a file needs the security code, or the package passphrase when offline."; return false; }
  if (!window.CoaRecovery) { st.textContent = "Export is not available."; return false; }
  try {
    const r = await CoaRecovery.exportFile(kind, coaScope_());
    if (!r.count) { st.textContent = coaScope_() === "all" ? "There are no scans on this device." : "There are no unconfirmed scans to save."; return false; }
    coaDownload_((kind === "csv" ? "scan-file-" : "scanner-recovery-") + coaStamp_() + "." + kind, r.text, kind === "csv" ? "text/csv" : "application/json");
    st.textContent = coaPlural_(r.count, "scan") + " saved to a " + (kind === "csv" ? "Scan File" : "recovery file") + ". The scans are still on this device.";
    coaSay_(st.textContent);
    if (manualPin) resetManualLockTimer();
    return true;
  } catch (e) { st.textContent = "The file could not be made: " + (e.message || e); return false; }
}
function coaBackupInit_() {
  manualEl("bk-json").addEventListener("click", () => coaExport_("json"));
  manualEl("bk-csv").addEventListener("click", () => coaExport_("csv"));
  manualEl("bk-menu").addEventListener("click", coaBackToMenu_);
  manualEl("sync-menu").addEventListener("click", coaBackToMenu_);
  manualEl("pkg-menu").addEventListener("click", coaBackToMenu_);
  manualEl("sync-now-2").addEventListener("click", async () => { await syncOfflineQueue({ manual: true }); coaSyncReviewPaint_(); });
  manualEl("offline-unlock").addEventListener("click", coaOfflineUnlock_);
  manualEl("offline-pass").addEventListener("keydown", e => { if (e.key === "Enter") coaOfflineUnlock_(); });
  manualEl("offline-close").addEventListener("click", closeManualModal);
  manualEl("bk-file").addEventListener("change", async e => {
    const prev = manualEl("bk-preview"), apply = manualEl("bk-apply");
    coaBackupPending = null; apply.disabled = true; prev.textContent = "Reading the file...";
    if (!coaExportAllowed_()) { prev.textContent = "Importing needs the security code, or the package passphrase when offline."; return; }
    let r; try { r = await CoaRecovery.readImport(e.target.files && e.target.files[0]); } catch (x) { r = { ok: false, error: "The file could not be read." }; }
    if (!r.ok) { prev.textContent = r.error; return; }
    coaBackupPending = r;
    const k = r.skipped, parts = [];
    if (k.already) parts.push(k.already + " already on this device");
    if (k.confirmed) parts.push(k.confirmed + " already confirmed");
    if (k.notSendable) parts.push(k.notSendable + " not sendable (refused on the device)");
    if (k.otherTraining) parts.push(k.otherTraining + " for another training");
    if (k.invalid) parts.push(k.invalid + " not valid (" + r.reasons.slice(0, 2).join("; ") + ")");
    prev.textContent = coaPlural_(r.add.length, "scan") + " can be added" + (parts.length ? "; skipped: " + parts.join(", ") : "") + "." + (r.legacy ? " (An older backup format: new IDs are given.)" : "");
    apply.disabled = !r.add.length;
  });
  manualEl("bk-apply").addEventListener("click", async () => {
    if (!coaBackupPending || !coaBackupPending.add.length || !coaExportAllowed_()) return;
    const pend = coaBackupPending; coaBackupPending = null; manualEl("bk-apply").disabled = true;
    try {
      const n = await CoaRecovery.applyImport(pend);
      manualEl("bk-preview").textContent = coaPlural_(n, "scan") + " added to the unsent scans. They are not recorded until the server confirms them.";
      manualEl("bk-file").value = "";
      updateNetworkUI();
      syncOfflineQueue({ manual: true });
    } catch (e) { manualEl("bk-preview").textContent = "Nothing was imported: " + (e.message || e) + " (the file may already have been imported)."; }
  });
  coaPackageInit_();
  // the three tabs: click, and the arrow keys
  document.querySelectorAll(".cm-tabs button").forEach(b => {
    b.addEventListener("click", () => { coaSyncTab = b.getAttribute("data-tab"); coaDiscardAsk = ""; coaSyncReviewPaint_(); });
    b.addEventListener("keydown", e => {
      const order = ["pending", "failed", "history"], i = order.indexOf(coaSyncTab);
      if (e.key === "ArrowRight" || e.key === "ArrowLeft") { e.preventDefault(); coaSyncTab = order[(i + (e.key === "ArrowRight" ? 1 : 2)) % 3]; coaDiscardAsk = ""; coaSyncReviewPaint_(); coaEl("tab-" + coaSyncTab).focus(); }
    });
  });
}

// ====================================================
// TRAINING PACKAGE (js/local.js): load, unlock, remove
// Loading and removing need the security code; unlocking a protected package needs its passphrase only.
// ====================================================
let coaPkgClearAsk = false;
function coaPackageOpen_() {
  manualEl("manual-title").textContent = "Training Package";
  coaPkgClearAsk = false;
  manualEl("pkg-msg").textContent = ""; manualEl("pkg-file").value = ""; manualEl("pkg-file-pass").value = ""; manualEl("pkg-pass").value = "";
  manualShowStep("package");
  if (manualPin) resetManualLockTimer();
  coaPackagePaint_();
}
function coaPackagePaint_() {
  const box = manualEl("pkg-info"), pi = CoaLocal.packageInfo();
  box.textContent = "";
  const line = (label, v) => { const d = document.createElement("div"); const b = document.createElement("b"); b.textContent = label + ": "; d.append(b, document.createTextNode(v)); box.appendChild(d); };
  if (!pi) {
    line("Package", "None on this device");
    const d = document.createElement("div"); d.className = "text-muted small"; d.textContent = "Without a package, every scan is checked by the server when it is sent."; box.appendChild(d);
  } else {
    line("Training", (pi.title || "(no title)") + " (" + pi.trainingId + ")");
    line("Days", pi.days.join(", "));
    if (pi.sessions.length) line("Sessions", pi.sessions.map(s => s.label || s.id).join(", "));
    line("Participants", String(pi.participantCount));
    line("Expires", new Date(pi.expiresAt).toLocaleString("en-US"));
    line("Protection", pi.encrypted ? (pi.locked ? "Protected, Locked (type the passphrase)" : "Protected, Unlocked until the page is closed") : "Not protected (synthetic test package)");
    if (pi.expired) { const d = document.createElement("div"); d.className = "manual-error"; d.textContent = "This package has expired: scans are not accepted with it. Load a new one or remove it."; box.appendChild(d); }
  }
  manualEl("pkg-unlock-box").hidden = !(pi && pi.locked && !pi.expired);
  manualEl("pkg-load-box").hidden = !manualPin;
  const clr = manualEl("pkg-clear"); clr.hidden = !(pi && manualPin);
  clr.textContent = coaPkgClearAsk ? "Confirm: Remove Package" : "Remove Package from This Device";
}
function coaPackageInit_() {
  manualEl("pkg-load").addEventListener("click", async () => {
    const msg = manualEl("pkg-msg"), f = manualEl("pkg-file").files && manualEl("pkg-file").files[0];
    if (!manualPin) { msg.textContent = "Loading a package needs the security code."; return; }
    if (!f) { msg.textContent = "Choose a package file first."; return; }
    msg.textContent = "Checking the package...";
    try {
      const pi = await CoaLocal.loadPackageText(await f.text(), manualEl("pkg-file-pass").value);
      manualEl("pkg-file-pass").value = ""; manualEl("pkg-file").value = "";
      msg.textContent = "Package loaded: " + coaPlural_(pi.participantCount, "participant") + ". Scans are now checked on this device first.";
      await CoaLocal.refreshMirror();
    } catch (e) { msg.textContent = String(e.message || e); }
    resetManualLockTimer(); coaPackagePaint_(); coaCoordMenuPaint_();
  });
  manualEl("pkg-unlock").addEventListener("click", async () => {
    const msg = manualEl("pkg-msg");
    try { await CoaLocal.unlockPackage(manualEl("pkg-pass").value); manualEl("pkg-pass").value = ""; msg.textContent = "Package unlocked on this device until the page is closed."; await CoaLocal.refreshMirror(); }
    catch (e) { msg.textContent = String(e.message || e); }
    coaPackagePaint_(); coaCoordMenuPaint_();
  });
  manualEl("pkg-clear").addEventListener("click", async () => {
    if (!manualPin) return;
    if (!coaPkgClearAsk) {
      coaPkgClearAsk = true; coaPackagePaint_();
      manualEl("pkg-msg").textContent = "The participant list will be removed from this device. Scans already saved stay on the device and are still sent." + (offlineQueue.length ? " " + coaPlural_(offlineQueue.length, "scan") + " are not yet confirmed." : "");
      return;
    }
    await CoaLocal.clearPackage(); coaPkgClearAsk = false;
    manualEl("pkg-msg").textContent = "Package removed from this device.";
    await CoaLocal.refreshMirror(); coaPackagePaint_(); coaCoordMenuPaint_();
  });
}

// ====================================================
// START
// ====================================================
document.addEventListener("DOMContentLoaded", () => {
  coaHeaderPaint_();
  coaStatusPaint_();
  coaCodeFormInit_();
  coaSoundBtnInit_();
  coaPermStart_();
  if (!COA_PREVIEW) coaBackupInit_();
  const pend = coaEl("sb-pending"), fail = coaEl("sb-failed"), sn = coaEl("sb-syncnow");
  if (pend) pend.onclick = () => openManualModal("sync");
  if (fail) fail.onclick = () => openManualModal("sync");
  if (sn) sn.onclick = () => syncOfflineQueue({ manual: true });
  setInterval(coaScanStatePaint_, 400); coaScanStatePaint_();
  setInterval(coaStatusPaint_, 15000);                                    // "3 min ago" stays true
  setInterval(coaCoordTick_, 1000);
  // a spoken change of connection
  window.addEventListener("offline", () => coaSay_("Connection lost. New scans are saved on this device and sent when the connection returns.", true));
  window.addEventListener("online", () => coaSay_(offlineQueue.length ? "Connection restored. Sending " + coaPlural_(offlineQueue.length, "saved scan") + "." : "Connection restored."));
  if (COA_PREVIEW) { document.querySelectorAll("#code-input, #code-submit, #sb-syncnow").forEach(e => { e.disabled = true; }); }
});
