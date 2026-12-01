// 1. Dynamic Script URL from ?scriptUrl= parameter with fallback
const urlParams = new URLSearchParams(window.location.search);
const SCRIPT_URL = urlParams.get('scriptUrl') || "https://script.google.com/macros/s/AKfycbxCO3nqijuCoC3Cw-Oi9VMMWDSXnPZkCqYlRv_mhJ3AJr5_YKYPZBJ5IpUNeQO2souPfw/exec";

// 2. Secret Security Token (Must match SECRET_API_KEY in Code.gs)
const API_KEY = "COA_SEMINAR_2026_SECURE_TOKEN_9981";

const DEPLOYMENT_ID = (SCRIPT_URL.split("/s/")[1] || SCRIPT_URL).split("/")[0];
const QUEUE_STORAGE_KEY = "attendance_offline_queue_" + DEPLOYMENT_ID;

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

// Network Status Listeners
window.addEventListener("online", syncOfflineQueue);
window.addEventListener("offline", updateNetworkUI);

// ====================================================
// PRIMARY SCAN & NETWORK ENGINE
// ====================================================

function onScanSuccess(decodedText, decodedResult) {
  // Cooldown Lock: Prevent rapid double-scans (also paused while the Manual Check-in window is open)
  if (window.isProcessingScan || manualOpen) return;
  window.isProcessingScan = true;

  // Clean raw scanned text (supports raw IDs and URLs containing ?id=)
  let scannedId = decodedText.trim();
  if (scannedId.includes("id=")) {
    scannedId = scannedId.split("id=")[1];
    if (scannedId.includes("&")) scannedId = scannedId.split("&")[0];
    scannedId = scannedId.trim();
  }

  const scanData = {
    id: scannedId,
    timestamp: new Date().toISOString(), // Actual moment of the scan (kept even if synced later)
    userAgent: navigator.userAgent // Metadata for audit log
  };

  if (navigator.onLine) {
    sendScanToBackend(scanData);
  } else {
    saveToOfflineQueue(scanData);
  }

  // Release camera cooldown lock after 3 seconds
  setTimeout(() => {
    window.isProcessingScan = false;
  }, 3000);
}

function onScanError(errorMessage) {
  // Ignore continuous frame-scan errors
}

// Builds the request body so live scans and queued scans are sent identically
function buildPayload(item) {
  return JSON.stringify({
    id: item.id,
    apiKey: API_KEY,
    userAgent: item.userAgent,
    timestamp: item.timestamp // Server uses this as the real scan time
  });
}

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
      if (data.status === "success") {
        playSuccess(data.message);
        refreshAttendanceCount();
      } else {
        playError(data.message || "ID Not Found or Cooldown Active");
      }
    })
    .catch(err => {
      console.warn("Network request failed. Saving scan to offline queue.", err);
      saveToOfflineQueue(scanData);
    });
}

function saveToOfflineQueue(scanData) {
  offlineQueue.push(scanData);
  localStorage.setItem(QUEUE_STORAGE_KEY, JSON.stringify(offlineQueue));
  
  playSuccess(`Offline: Saved ID ${scanData.id} locally`);
  updateNetworkUI();
}

// Sends queued scans one at a time, oldest first.
// Each scan is removed from the queue only after the server has answered it,
// so a dropped connection never loses or duplicates scans.
async function syncOfflineQueue() {
  updateNetworkUI();

  if (isSyncing || !navigator.onLine || offlineQueue.length === 0) return;
  isSyncing = true;

  let synced = 0;
  let skipped = 0;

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

      // Final answers: logged, already logged, or ID not in Masterlist.
      // Anything else (bad key, missing sheet, server error) keeps the scan queued.
      const isFinal =
        result.status === "success" ||
        msg.includes("Already Logged") ||
        msg.includes("ID Not Found");
      if (!isFinal) throw new Error(msg || "Unexpected server response");

      if (result.status === "success") synced++; else skipped++;

      offlineQueue.shift();
      if (offlineQueue.length > 0) {
        localStorage.setItem(QUEUE_STORAGE_KEY, JSON.stringify(offlineQueue));
      } else {
        localStorage.removeItem(QUEUE_STORAGE_KEY);
      }
      updateNetworkUI();
    }

    if (skipped === 0) {
      playSuccess(`All offline scans successfully synced! (${synced})`);
    } else {
      playSuccess(`Synced ${synced} offline scan(s). ${skipped} skipped (duplicate or ID not found).`);
    }
    refreshAttendanceCount();
  } catch (err) {
    console.error("Failed to sync offline queue:", err);
  } finally {
    isSyncing = false;
    updateNetworkUI();
  }
}

// ====================================================
// UI & AUDIO FEEDBACK HELPERS
// ====================================================

let COA_SOUND = true;                                               // the console can turn the scan sounds off
function playSuccess(msg) {
  if (successAudio && COA_SOUND) {
    successAudio.currentTime = 0;
    successAudio.play().catch(() => {});
  }
  displayResultOnScreen(msg, "text-success");
}

function playError(msg) {
  if (errorAudio && COA_SOUND) {
    errorAudio.currentTime = 0;
    errorAudio.play().catch(() => {});
  }
  displayResultOnScreen(msg, "text-danger");
}

function displayResultOnScreen(msg, textClass) {
  const idleNotice = document.getElementById("idle-notice");
  const resultBox = document.getElementById("scan-result");

  if (!resultBox) return;

  // Clear any pending timeout from previous scans
  if (resultDisplayTimeout) {
    clearTimeout(resultDisplayTimeout);
  }

  // Hide idle message and show result box
  if (idleNotice) idleNotice.style.display = "none";
  
  const alertClass = textClass.includes("success") ? "alert-success" : "alert-danger";
  resultBox.className = `alert ${alertClass} fw-bold text-center w-100 my-2 shadow-sm fs-5`;
  resultBox.innerHTML = msg;
  resultBox.style.display = "block";

  // Auto-disappear after 4 seconds and return to idle state
  resultDisplayTimeout = setTimeout(() => {
    resultBox.style.display = "none";
    resultBox.innerHTML = "";
    if (idleNotice) idleNotice.style.display = "block";
  }, 4000);
}

function updateNetworkUI() {
  if (!queueBadge) return;

  if (!navigator.onLine) {
    queueBadge.className = "badge bg-warning text-dark px-3 py-2";
    queueBadge.innerHTML = `⚠️ Offline Mode (${offlineQueue.length} Queued)`;
  } else if (offlineQueue.length > 0) {
    queueBadge.className = "badge bg-info text-dark px-3 py-2";
    queueBadge.innerHTML = `🔄 Syncing ${offlineQueue.length} Scans...`;
  } else {
    queueBadge.className = "badge bg-success px-3 py-2";
    queueBadge.innerHTML = `✓ Online & Synced`;
  }
}

// Updates the "Present today: X / Y" counter from the server
async function refreshAttendanceCount() {
  const presentEl = document.getElementById("counter-present");
  const totalEl = document.getElementById("counter-total");
  if (!presentEl || !totalEl || !navigator.onLine) return;

  try {
    const sep = SCRIPT_URL.includes("?") ? "&" : "?";
    const res = await fetch(SCRIPT_URL + sep + "t=" + Date.now(), { redirect: "follow" });
    const data = await res.json();
    if (typeof applyScannerTheme === "function" && "theme" in data) applyScannerTheme(data.theme);
    if (typeof data.present === "number" && typeof data.total === "number") {
      presentEl.textContent = data.present;
      totalEl.textContent = data.total;
    }
  } catch (err) {
    console.warn("Could not refresh attendance counter:", err);
  }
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

// Sends a request to the backend with the API key and device info attached
async function postToBackend(payload) {
  const response = await fetch(SCRIPT_URL, {
    method: "POST",
    mode: "cors",
    headers: { "Content-Type": "text/plain;charset=utf-8" },
    body: JSON.stringify({ apiKey: API_KEY, userAgent: navigator.userAgent, ...payload })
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
      goToManualSearch();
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
      timestamp: new Date().toISOString()
    });

    if (result.status === "success") {
      closeManualModal();
      playSuccess(result.message);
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
      closeManualModal();
      playSuccess(result.message);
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
      playSuccess(result.message);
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
  updateNetworkUI();

  // If scans were left in the queue (e.g. page was closed while offline), send them now
  syncOfflineQueue();

  // Manual check-in button & window
  initManualCheckin();

  // Live counter: load once now, then refresh every 30 seconds
  refreshAttendanceCount();
  setInterval(refreshAttendanceCount, 30000);

  const html5QrcodeScanner = new Html5QrcodeScanner(
    "reader",
    { 
      fps: 10, 
      qrbox: { width: 250, height: 250 },
      experimentalFeatures: { useBarCodeDetectorIfSupported: true }
    },
    false
  );
  html5QrcodeScanner.render(onScanSuccess, onScanError);
});


// ====================================================
// OPTIONAL LOOK (colors and fonts) chosen by the coordinator in the Coordinator Console
// The sheet sends a "theme" with the title. Only colors and fonts change: the layout and the sizes stay as they are.
// Everything received is checked here (hex colors and a fixed list of fonts) before it is used.
// ====================================================
const THEME_TITLE_FONTS = ["Cinzel", "Montserrat", "Playfair Display", "Poppins", "Roboto Slab", "Merriweather", "Oswald", "Lato"];
const THEME_TEXT_FONTS = ["Inter", "Roboto", "Open Sans", "Lato", "Poppins", "Nunito", "Montserrat"];
// The logos and the uploaded background come from the sheet itself (?assets=1), once each time they change (t.assetRev).
// Only pictures (data:image/...) are accepted.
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
    applyScannerTheme(window.__coaTheme);                          // shows them now
  }).catch(() => { COA_ASSETS.loading = false; });
}
// The banner above the clock: the night version (blacklogo.png) in night mode, the day one (whitelogo.png) by day,
// from the assets/logos folder on GitHub; if the night one cannot be loaded, the day banner is used,
// and if that is missing too, the picture is hidden (instead of showing its description text).
const COA_BANNER = { day: ["assets/logos/whitelogo.png"], night: ["assets/logos/blacklogo.png"] };
function coaHeaderLogo_(night) {
  const hl = document.querySelector(".header-logo");
  if (!hl) return;
  if (!hl.dataset.orig) { hl.dataset.orig = hl.getAttribute("src") || ""; hl.setAttribute("alt", ""); }
  const list = (night ? COA_BANNER.night : []).concat(COA_BANNER.day, hl.dataset.orig ? [hl.dataset.orig] : []).filter((x, i, a) => x && a.indexOf(x) === i);
  const want = (night ? "night|" : "day|") + list[0].slice(0, 80) + list.length;
  if (hl.dataset.mode === want && hl.dataset.done) return;           // already showing the right one
  hl.dataset.mode = want; hl.dataset.done = "";
  let i = 0;
  const tryNext = () => {
    if (hl.dataset.mode !== want) return;                              // the mode changed meanwhile
    if (i >= list.length) { hl.style.visibility = "hidden"; hl.dataset.done = "1"; return; }
    const src = list[i++];
    hl.onerror = tryNext;
    hl.onload = () => { hl.style.visibility = ""; hl.dataset.done = "1"; };
    if (hl.getAttribute("src") === src && hl.complete && hl.naturalWidth) { hl.style.visibility = ""; hl.dataset.done = "1"; return; }
    hl.setAttribute("src", src);
  };
  tryNext();
}
function applyScannerTheme(t) {
  try {
    window.__coaTheme = t;
    coaLoadAssets_(t);
    const old = document.getElementById("coa-theme"), oldLink = document.getElementById("coa-theme-font");
    // the logos at the sides of the screen: one standard size for every logo, on a white badge or plain (the styles live here so they always travel with this file)
    if (!document.getElementById("coa-logo-css")) {
      const ls = document.createElement("style"); ls.id = "coa-logo-css";
      ls.textContent =
        ".title-row{display:flex;align-items:center;justify-content:center;gap:16px;flex-wrap:wrap}.title-row #event-title{margin:0}" +
        ".title-row .side-logo{width:96px;height:96px;object-fit:contain;box-sizing:border-box}.title-row .side-logo[hidden]{display:none !important}" +
        ".title-row .side-logo.badge{background:rgba(255,255,255,.95);border-radius:22px;padding:10px;box-shadow:0 6px 22px rgba(0,0,0,.35)}" +
        ".title-row .side-logo.plain{filter:drop-shadow(0 4px 10px rgba(0,0,0,.5))}" +
        "@media (min-width:1100px){.title-row .side-logo{position:fixed;top:50%;transform:translateY(-50%);width:clamp(140px,13vw,210px);height:clamp(140px,13vw,210px);z-index:5}" +
        ".title-row #logo-office{left:2.5vw}.title-row #logo-agency{right:2.5vw}}";
      document.head.appendChild(ls);
    }
    // the background chosen in the console: a picture on GitHub (assets/background), a plain color, or the coordinator's own picture (from Drive).
    // Nothing chosen = the original picture.
    (function () {
      let bs = document.getElementById("coa-bg-css");
      let css = "";
      if (t && t.bgMode === "color" && /^#[0-9a-fA-F]{6}$/.test(String(t.bgColor || ""))) css = "body{background-image:none !important;background-color:" + t.bgColor + " !important}";
      else if (t && t.bgMode === "upload" && COA_ASSETS.bg && typeof t.assetRev === "string") css = "body{background-image:url('" + COA_ASSETS.bg + "') !important}";
      else if (t && t.bgMode === "upload" && typeof t.assetRev === "string") css = "";   // the picture is still on its way from the sheet
      else if (t && t.bgMode === "upload" && /^https:\/\/drive\.google\.com\/thumbnail\?id=[\w-]+&sz=w\d+$/.test(String(t.bgUpload || ""))) css = "body{background-image:url('" + t.bgUpload + "') !important}";
      else if (t && typeof t.background === "string" && /^[\w][\w .()-]{0,80}\.(png|jpe?g|webp)$/i.test(t.background)) css = "body{background-image:url('" + new URL("assets/background/" + encodeURIComponent(t.background), document.baseURI).href + "') !important}";
      if (!css) { if (bs) bs.remove(); return; }
      if (!bs) { bs = document.createElement("style"); bs.id = "coa-bg-css"; document.head.appendChild(bs); }
      if (bs.textContent !== css) bs.textContent = css;
    })();
    // night mode: a dark look for dim venues. The console sets off / on / automatic; the moon button on a device overrides it for that device.
    (function () {
      if (!document.getElementById("coa-night-css")) {
        const ns = document.createElement("style"); ns.id = "coa-night-css";
        ns.textContent =
          "body.coa-night::before{background:rgba(2,6,23,.9) !important}" +
          "body.coa-night #event-title{background:#111827 !important;color:#e5e7eb !important}" +
          "body.coa-night .scanner-card,body.coa-night .card{background-color:rgba(17,24,39,.96) !important;color:#e5e7eb !important}" +
          "body.coa-night h2,body.coa-night h3,body.coa-night h4,body.coa-night .scanner-instruction,body.coa-night label,body.coa-night .text-muted{color:#cbd5e1 !important}" +
          "body.coa-night .clock-panel{background:#0f172a !important}body.coa-night .clock-panel .digital-clock{color:#93c5fd !important}" +
          "body.coa-night .manual-modal{background:#111827 !important;color:#e5e7eb !important}body.coa-night .manual-modal h5,body.coa-night .manual-result-name,body.coa-night .manual-confirm-name{color:#e5e7eb !important}" +
          "body.coa-night .manual-modal input,body.coa-night .manual-modal select{background:#0b1220 !important;color:#e5e7eb !important;border-color:#374151 !important}" +
          "body.coa-night .manual-result{background:#1f2937 !important;color:#e5e7eb !important;border-color:#374151 !important}body.coa-night .manual-result-meta,body.coa-night .manual-hint{color:#94a3b8 !important}" +
          "body.coa-night .manual-footer{color:#cbd5e1 !important}body.coa-night .side-logo{filter:brightness(.85)}" +
          "#coa-night-btn{position:fixed;left:12px;bottom:12px;z-index:20;width:42px;height:42px;border-radius:50%;border:0;background:rgba(15,23,42,.8);color:#fff;font-size:20px;line-height:42px;padding:0;box-shadow:0 4px 12px rgba(0,0,0,.4);cursor:pointer}";
        document.head.appendChild(ns);
      }
      const today = new Date().toDateString();
      let dev = ""; try { const v = String(localStorage.getItem("coaNight") || "").split("|"); dev = v[1] === today ? v[0] : ""; } catch (e) { dev = ""; }   // the moon button counts for today only
      const mode = t && (t.night === "on" || t.night === "auto") ? t.night : "off", h = new Date().getHours();
      const night = dev === "on" ? true : dev === "off" ? false : (mode === "on" || (mode === "auto" && (h >= 18 || h < 6)));
      document.body.classList.toggle("coa-night", night);
      coaHeaderLogo_(night);
      let b = document.getElementById("coa-night-btn");
      if (!b) {
        b = document.createElement("button"); b.id = "coa-night-btn"; b.type = "button";
        b.onclick = function () { const on = !document.body.classList.contains("coa-night"); try { localStorage.setItem("coaNight", (on ? "on" : "off") + "|" + new Date().toDateString()); } catch (e) { /* not saved */ } document.body.classList.toggle("coa-night", on); coaHeaderLogo_(on); b.textContent = on ? "\u2600" : "\u263E"; b.title = on ? "Back to the day look" : "Night mode"; };
        document.body.appendChild(b);
      }
      b.textContent = night ? "\u2600" : "\u263E"; b.title = night ? "Back to the day look" : "Night mode";
    })();
    [["logo-office", "logoOffice"], ["logo-agency", "logoAgency"]].forEach(function (p) {
      const el = document.getElementById(p[0]); if (!el) return;
      const fromSheet = p[0] === "logo-office" ? COA_ASSETS.office : COA_ASSETS.agency;
      const u = !t || t.logoMode === "off" ? "" : typeof t.assetRev === "string" ? fromSheet                 // the picture sent by the sheet
        : (typeof t[p[1]] === "string" && /^https:\/\/drive\.google\.com\/thumbnail\?id=[\w-]+&sz=w\d+$/.test(t[p[1]]) ? t[p[1]] : "");   // an older sheet: the Drive link
      el.classList.toggle("badge", !!t && t.logoMode !== "plain");
      el.classList.toggle("plain", !!t && t.logoMode === "plain");
      el.onerror = function () { el.hidden = true; el.removeAttribute("src"); };
      if (u) { if (el.getAttribute("src") !== u) el.setAttribute("src", u); el.hidden = false; } else { el.hidden = true; el.removeAttribute("src"); }
    });
    if (!t || typeof t !== "object") { if (old) old.remove(); if (oldLink) oldLink.remove(); return; }
    const hex = (v, d) => (/^#[0-9a-fA-F]{6}$/.test(String(v || "")) ? String(v) : d);
    const rgb = h => [1, 3, 5].map(i => parseInt(h.substr(i, 2), 16)).join(",");
    const A = hex(t.accent, "#0d6efd"), D = hex(t.dark, "#0b2e6b"), TB = hex(t.titleBg, "#ffffff"), TT = hex(t.titleText, "#000000"), TN = hex(t.tint, "#0f172a");
    const TF = THEME_TITLE_FONTS.indexOf(t.titleFont) >= 0 ? t.titleFont : "Cinzel", XF = THEME_TEXT_FONTS.indexOf(t.textFont) >= 0 ? t.textFont : "Inter";
    const fam = [TF, XF].filter((f, i, a) => a.indexOf(f) === i && f !== "Inter" && f !== "Montserrat" && f !== "Cinzel");
    if (fam.length) {
      let link = oldLink;
      if (!link) { link = document.createElement("link"); link.id = "coa-theme-font"; link.rel = "stylesheet"; document.head.appendChild(link); }
      const href = "https://fonts.googleapis.com/css2?" + fam.map(f => "family=" + encodeURIComponent(f).replace(/%20/g, "+") + ":wght@400;600;700").join("&") + "&display=swap";
      if (link.getAttribute("href") !== href) link.href = href;            // only when the fonts changed (the look is applied again every 30 seconds)
    } else if (oldLink) oldLink.remove();
    let css =
      ".clock-panel{border-color:" + A + " !important;box-shadow:0 0 0 4px rgba(" + rgb(A) + ",.12),0 6px 18px rgba(" + rgb(A) + ",.25) !important}" +
      ".clock-panel .digital-date{background:" + A + " !important}" +
      ".clock-panel .digital-clock,.manual-modal h5,.manual-result-name,.manual-confirm-name{color:" + D + " !important}" +
      ".manual-modal{border-top-color:" + A + " !important}.manual-result:hover,.manual-result:focus{border-color:" + A + " !important}" +
      ".btn-primary{--bs-btn-bg:" + A + ";--bs-btn-border-color:" + A + ";--bs-btn-hover-bg:" + A + ";--bs-btn-hover-border-color:" + A + ";--bs-btn-active-bg:" + A + ";--bs-btn-active-border-color:" + A + ";--bs-btn-disabled-bg:" + A + ";--bs-btn-disabled-border-color:" + A + "}" +
      "#event-title{background:" + TB + " !important;color:" + TT + " !important;font-family:'" + TF + "',serif !important}" +
      "body::before{background:rgba(" + rgb(TN) + "," + (typeof t.tintAlpha === "number" && t.tintAlpha >= 0 && t.tintAlpha <= 0.95 ? t.tintAlpha : 0.65) + ") !important}" +
      "body,h2,h3,h4,.scanner-instruction,.digital-clock,.digital-date,.manual-modal h5,.manual-result-name,.manual-confirm-name{font-family:'" + XF + "',-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif}";
    // title size, layout (a bigger clock for a projector, or a compact one) and sound, chosen on the console
    const TS = { small: "clamp(1rem,0.9rem + 1vw,1.6rem)", smaller: "clamp(1.15rem,1rem + 1.4vw,2rem)", large: "clamp(1.8rem,1.5rem + 2.5vw,3.4rem)" }[t.titleSize];
    const layoutCss = t.layout === "big" ? ".clock-panel .digital-clock{font-size:clamp(3rem,8vw,5.5rem) !important}.clock-panel .digital-date{font-size:1.4rem !important}.scanner-instruction{font-size:1.25rem !important}"
      : t.layout === "compact" ? ".clock-panel .digital-clock{font-size:clamp(1.5rem,4vw,2rem) !important}.clock-panel .digital-date{font-size:.85rem !important}.scanner-card .card-body{padding:1rem !important}" : "";
    css += (TS ? "#event-title{font-size:" + TS + " !important;line-height:1.25 !important}" : "") + layoutCss;
    COA_SOUND = t.sound !== "off";
    let st = old;
    if (!st) { st = document.createElement("style"); st.id = "coa-theme"; document.head.appendChild(st); }
    if (st.textContent !== css) st.textContent = css;                      // only when the look changed
  } catch (err) { /* the normal look stays */ }
}
