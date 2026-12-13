// ====================================================
// LOCAL ATTENDANCE PROCESSING — Phase 3 (window.CoaLocal)
// Loaded after script.js (uses DEPLOYMENT_ID, COA_CFG, COA_VERSION, offlineQueue) and db.js.
//
//   - this device's ID; the training package (roster) and its validation; the encrypted-package lock
//   - one scan = one TRANSACTION with a unique ID (also its Scan Key), written to IndexedDB BEFORE any "saved" message
//   - participant, seminar (training) and session validation against the package; duplicate detection
//   - the delivery row in syncQueue for every transaction that must reach a backend
//   - local history, counts, and the in-memory mirror "offlineQueue" that the interface reads
//
// A transaction's captured fields are never changed after it is written. Its delivery state lives in syncQueue.
// Personal data: the package roster (names, offices) is personal data; synthetic data only until the owners and ITO
// have given the approvals in CLAUDE.md §1a and §2a of the project repository.
// ====================================================
(function () {
  "use strict";
  const CFG = (COA_CFG && COA_CFG.attendance) || {};
  const DUP_WINDOW_SEC = Number(CFG.duplicateWindowSec) > 0 ? Number(CFG.duplicateWindowSec) : 300;
  const TX_SCHEMA = 1;                                   // version of the transaction record (exports carry it too)
  const PROTO_TRAINING = "gas:" + DEPLOYMENT_ID;         // training reference when no package is loaded (prototype adapter)
  const ACTIVE = ["pending", "sending", "failed", "rejected"];   // not yet confirmed: shown in the review lists

  let deviceId = "", ready = false, readyError = null;
  let pkg = null;            // the active package as loaded: { meta (store row), body (plain package, null while locked), map }
  const readyWaiters = [];

  // ---------- small helpers ----------
  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    const b = new Uint8Array(16); crypto.getRandomValues(b); b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
    const h = Array.from(b, x => x.toString(16).padStart(2, "0")).join("");
    return h.slice(0, 8) + "-" + h.slice(8, 12) + "-" + h.slice(12, 16) + "-" + h.slice(16, 20) + "-" + h.slice(20);
  }
  const p2 = n => String(n).padStart(2, "0");
  // ISO 8601 with the DEVICE's own offset, e.g. 2026-12-14T08:01:02.123+08:00 (the original scan time, kept as captured)
  function isoLocal(ms) {
    const d = new Date(ms), off = -d.getTimezoneOffset(), s = off >= 0 ? "+" : "-", a = Math.abs(off);
    return d.getFullYear() + "-" + p2(d.getMonth() + 1) + "-" + p2(d.getDate()) + "T" + p2(d.getHours()) + ":" + p2(d.getMinutes()) + ":" + p2(d.getSeconds()) +
      "." + String(d.getMilliseconds()).padStart(3, "0") + s + p2(Math.floor(a / 60)) + ":" + p2(a % 60);
  }
  function offsetMin(tz) { const m = /^([+-])(\d{2}):(\d{2})$/.exec(String(tz || "")); return m ? (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : null; }
  // the calendar day and minute of the day at a fixed offset (the package's time zone), or the device's own
  function dayParts(ms, tz) {
    const off = offsetMin(tz);
    if (off === null) { const d = new Date(ms); return { day: d.getFullYear() + "-" + p2(d.getMonth() + 1) + "-" + p2(d.getDate()), min: d.getHours() * 60 + d.getMinutes() }; }
    const d = new Date(ms + off * 60000);
    return { day: d.getUTCFullYear() + "-" + p2(d.getUTCMonth() + 1) + "-" + p2(d.getUTCDate()), min: d.getUTCHours() * 60 + d.getUTCMinutes() };
  }
  const hmToMin = t => { const m = /^(\d{2}):(\d{2})$/.exec(String(t || "")); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
  async function sha256Hex(text) {
    const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return Array.from(new Uint8Array(buf), x => x.toString(16).padStart(2, "0")).join("");
  }
  const b64d = s => Uint8Array.from(atob(String(s || "")), c => c.charCodeAt(0));
  const clip = (v, n) => String(v == null ? "" : v).replace(/[\u0000-\u001f<>]+/g, " ").trim().slice(0, n);

  // "14-K7Q2" -> { participantNo: "14", check: "K7Q2" }; a plain participant number has no check code
  function parseCode(text) {
    const raw = String(text || "").trim();
    const m = /^(\d{1,6})-([A-Za-z0-9]{4})$/.exec(raw);
    if (m) return { raw: m[1] + "-" + m[2].toUpperCase(), participantNo: String(Number(m[1])), check: m[2].toUpperCase() };
    return { raw: raw, participantNo: raw, check: "" };
  }

  // ---------- the training package ----------
  // Format (version 1): see SCANNER_SYNC_SPECIFICATION.md §2 of the project repository. Validated strictly before use.
  const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/, DAY_RE = /^\d{4}-\d{2}-\d{2}$/, HEX64 = /^[0-9a-f]{64}$/;
  function checkPackageBody(p) {
    const bad = why => { throw new Error("The training package is not valid: " + why + "."); };
    if (!p || typeof p !== "object") bad("not a package");
    if (p.format !== "coa-scanner-package") bad("unknown format");
    if (p.version !== 1) bad("unsupported version " + p.version);
    if (!ID_RE.test(String(p.trainingId || ""))) bad("training ID missing or malformed");
    if (!Array.isArray(p.days) || !p.days.length || p.days.length > 31 || !p.days.every(d => DAY_RE.test(d) && !isNaN(Date.parse(d)))) bad("training days missing or malformed");
    if (p.tz !== undefined && offsetMin(p.tz) === null) bad("time zone malformed");
    if (isNaN(Date.parse(p.generatedAt))) bad("generation time missing");
    if (isNaN(Date.parse(p.expiresAt))) bad("expiry missing");
    if (p.codeCheck !== "sha256-salted") bad("unsupported check-code method");
    if (typeof p.salt !== "string" || p.salt.length < 16 || p.salt.length > 128) bad("salt missing");
    if (p.sessions !== undefined) {
      if (!Array.isArray(p.sessions) || p.sessions.length > 200) bad("sessions malformed");
      const ids = new Set();
      p.sessions.forEach(s => {
        if (!s || !ID_RE.test(String(s.id || "")) || ids.has(s.id) || p.days.indexOf(s.date) < 0 || hmToMin(s.start) === null || hmToMin(s.end) === null || hmToMin(s.end) <= hmToMin(s.start)) bad("a session is malformed");
        ids.add(s.id);
      });
    }
    if (!Array.isArray(p.participants) || !p.participants.length || p.participants.length > 5000) bad("participant list missing or too long");
    const seen = new Set();
    p.participants.forEach(x => {
      if (!x || !/^\d{1,6}$/.test(String(x.n)) || seen.has(String(Number(x.n)))) bad("a participant number is missing, malformed or repeated");
      if (!HEX64.test(String(x.h || ""))) bad("a participant's check value is malformed");
      if (typeof x.name !== "string" || !x.name.trim() || x.name.length > 120) bad("a participant's name is missing or too long");
      seen.add(String(Number(x.n)));
    });
    return true;
  }
  function packageMap(body) {
    const map = {};
    body.participants.forEach(x => { map[String(Number(x.n))] = { name: clip(x.name, 120), office: clip(x.office, 120), h: String(x.h) }; });
    return map;
  }
  function metaFrom(body, packageId, encrypted, envelope) {
    return {
      packageId: packageId, trainingId: body.trainingId, title: clip(body.title, 200), office: clip(body.office, 60), days: body.days.slice(),
      sessions: Array.isArray(body.sessions) ? body.sessions.map(s => ({ id: s.id, date: s.date, label: clip(s.label, 60), start: s.start, end: s.end })) : [],
      tz: body.tz || "+08:00", generatedAt: body.generatedAt, expiresAt: body.expiresAt, codeCheck: body.codeCheck, salt: encrypted ? "" : body.salt,
      participantCount: body.participants.length, encrypted: !!encrypted, envelope: encrypted ? envelope : null, loadedAt: new Date().toISOString()
    };
  }
  async function decryptEnvelope(env, pass) {
    if (!env || env.format !== "coa-scanner-package-encrypted" || env.version !== 1) throw new Error("Not an encrypted training package.");
    const k = env.kdf || {}, c = env.cipher || {};
    if (k.name !== "PBKDF2" || k.hash !== "SHA-256" || !(k.iterations >= 100000 && k.iterations <= 5000000) || c.name !== "AES-GCM") throw new Error("Unsupported package encryption.");
    const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(String(pass || "")), "PBKDF2", false, ["deriveKey"]);
    const key = await crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: b64d(k.salt), iterations: k.iterations }, base, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
    let plain;
    try {
      const aad = new TextEncoder().encode(JSON.stringify({ trainingId: env.trainingId, expiresAt: env.expiresAt }));
      plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64d(c.iv), additionalData: aad }, key, b64d(env.data));
    } catch (e) { throw new Error("The passphrase is not correct, or the package file was changed."); }
    const body = JSON.parse(new TextDecoder().decode(plain));
    checkPackageBody(body);
    if (body.trainingId !== env.trainingId || body.expiresAt !== env.expiresAt) throw new Error("The package's outer details do not match its content.");
    return body;
  }

  // Load a package file's text. A plain package is stored with its roster in "participants"; an encrypted one is stored
  // ENCRYPTED only and opened in memory with the passphrase (asked again after every reload).
  async function loadPackageText(text, passphrase) {
    await whenReady();
    if (String(text).length > 5 * 1024 * 1024) throw new Error("The file is too large to be a training package.");
    let obj; try { obj = JSON.parse(text); } catch (e) { throw new Error("The file is not a readable training package (JSON)."); }
    const packageId = (await sha256Hex(String(text))).slice(0, 32);
    let body, encrypted = false;
    if (obj && obj.format === "coa-scanner-package-encrypted") {
      if (!passphrase) throw new Error("This package is protected. Type its passphrase.");
      body = await decryptEnvelope(obj, passphrase); encrypted = true;
    } else { checkPackageBody(obj); body = obj; }
    if (Date.parse(body.expiresAt) <= Date.now()) throw new Error("This training package has expired. Ask the coordinator for a new one.");
    const meta = metaFrom(body, packageId, encrypted, encrypted ? obj : null);
    await CoaDb.run(["packages", "participants", "config", "syncLog"], "readwrite", t => {
      t.objectStore("packages").put(meta);
      const ps = t.objectStore("participants");
      if (!encrypted) body.participants.forEach(x => ps.put({ packageId: packageId, participantNo: String(Number(x.n)), name: clip(x.name, 120), office: clip(x.office, 120), h: String(x.h) }));
      t.objectStore("config").put({ key: "activePackageId", value: packageId, updatedAt: new Date().toISOString() });
      t.objectStore("syncLog").add(logRow("package", { trainingId: meta.trainingId, outcome: "loaded", message: (encrypted ? "Encrypted" : "Plain") + " package loaded: " + meta.participantCount + " participants" }));
    });
    pkg = { meta: meta, body: body, map: packageMap(body) };
    return info();
  }
  async function unlockPackage(passphrase) {
    await whenReady();
    if (!pkg || !pkg.meta.encrypted) return info();
    const body = await decryptEnvelope(pkg.meta.envelope, passphrase);
    pkg.body = body; pkg.map = packageMap(body);
    return info();
  }
  // check a passphrase against the loaded encrypted package (used to authorize an export while offline)
  async function verifyPassphrase(passphrase) {
    if (!pkg || !pkg.meta.encrypted) return false;
    try { await decryptEnvelope(pkg.meta.envelope, passphrase); return true; } catch (e) { return false; }
  }
  function lockPackage() { if (pkg && pkg.meta.encrypted) { pkg.body = null; pkg.map = null; } }
  // remove the package and its roster from this device. Transactions and their delivery rows are NOT touched.
  async function clearPackage() {
    await whenReady();
    if (!pkg) return;
    const id = pkg.meta.packageId, tid = pkg.meta.trainingId;
    await CoaDb.run(["packages", "participants", "config", "syncLog"], "readwrite", t => {
      t.objectStore("packages").delete(id);
      const idx = t.objectStore("participants").index("byPackage");
      const r = idx.openKeyCursor(IDBKeyRange.only(id));
      r.onsuccess = () => { const c = r.result; if (c) { t.objectStore("participants").delete(c.primaryKey); c.continue(); } };
      t.objectStore("config").delete("activePackageId");
      t.objectStore("syncLog").add(logRow("package", { trainingId: tid, outcome: "cleared", message: "Package and roster removed from this device" }));
    });
    pkg = null;
  }
  function info() {
    if (!pkg) return null;
    const m = pkg.meta;
    return { packageId: m.packageId, trainingId: m.trainingId, title: m.title, days: m.days, sessions: m.sessions, tz: m.tz, expiresAt: m.expiresAt,
      participantCount: m.participantCount, encrypted: m.encrypted, locked: !pkg.map, expired: Date.parse(m.expiresAt) <= Date.now() };
  }
  function nameOf(participantNo) { const p = pkg && pkg.map && pkg.map[String(participantNo)]; return p ? { name: p.name, office: p.office } : null; }

  // ---------- validation ----------
  // The result decides whether the scan is queued for a backend:
  //   valid      checked against the package: queued
  //   unchecked  no package on this device: queued; the backend (prototype server) checks it
  //   invalid-code, not-in-list, not-training-day, package-expired, package-locked, duplicate-window: recorded, NOT queued
  async function validate(parsed, nowMs, mode) {
    const out = { validation: "unchecked", flags: [], trainingId: PROTO_TRAINING, packageId: null, sessionId: "", day: "", person: null };
    if (!pkg) { const dp = dayParts(nowMs, null); out.day = dp.day; out.sessionId = dp.day; return out; }
    const m = pkg.meta, dp = dayParts(nowMs, m.tz);
    out.trainingId = m.trainingId; out.packageId = m.packageId; out.day = dp.day; out.sessionId = dp.day;
    if (Date.parse(m.generatedAt) - 86400000 > nowMs) out.flags.push("clock-suspect");   // device clock earlier than the package was made
    if (Date.parse(m.expiresAt) <= nowMs) { out.validation = "package-expired"; return out; }
    if (!pkg.map) { out.validation = "package-locked"; return out; }
    if (m.days.indexOf(dp.day) < 0) { out.validation = "not-training-day"; return out; }
    const s = (m.sessions || []).find(x => x.date === dp.day && dp.min >= hmToMin(x.start) && dp.min < hmToMin(x.end));
    if (s) out.sessionId = s.id; else if ((m.sessions || []).length) out.flags.push("outside-session");
    const p = pkg.map[parsed.participantNo];
    if (!p) { out.validation = "not-in-list"; return out; }
    out.person = { name: p.name, office: p.office };
    const salt = m.salt || (pkg.body && pkg.body.salt) || "";          // an encrypted package keeps its salt inside the encrypted body
    if (!parsed.check || !salt || (await sha256Hex(salt + "|" + parsed.participantNo + "|" + parsed.check)) !== p.h) { out.validation = "invalid-code"; out.person = null; return out; }
    out.validation = "valid";
    return out;
  }
  const QUEUED = { valid: true, unchecked: true };

  function logRow(kind, d) {
    return { at: new Date().toISOString(), atMs: Date.now(), kind: kind, txId: d.txId || "", trainingId: d.trainingId || "", outcome: d.outcome || "", code: d.code || "", message: clip(d.message, 300), data: d.data || null };
  }

  // ---------- one scan -> one transaction ----------
  // input: { code, method: camera|handheld|typed, mode: normal|break, station, claim: true when the caller will send it at once }
  // Resolves only after the browser confirmed the write. On failure: { ok:false, error } (nothing was saved).
  async function recordScan(input) {
    const nowMs = Date.now();
    try { await whenReady(); } catch (e) { return { ok: false, error: e, stage: "open" }; }
    const parsed = parseCode(input.code);
    let v;
    try { v = await validate(parsed, nowMs, input.mode); } catch (e) { return { ok: false, error: e, stage: "validate" }; }
    const txId = uuid();
    const tx = {
      txId: txId, scanKey: txId, schemaVersion: TX_SCHEMA, deviceId: deviceId,
      trainingId: v.trainingId, packageId: v.packageId, participantNo: clip(parsed.participantNo, 40),
      code: QUEUED[v.validation] ? parsed.raw : "",              // the full QR text is kept only when a backend still needs it
      capturedAt: isoLocal(nowMs), capturedAtMs: nowMs, day: v.day, sessionId: v.sessionId,
      method: ["camera", "handheld", "typed"].indexOf(input.method) >= 0 ? input.method : "camera",
      mode: input.mode === "break" ? "break" : "normal", station: clip(input.station, 40),
      validation: v.validation, flags: v.flags, origin: "scan", importFileId: "", appVersion: COA_VERSION,
      userAgent: clip(navigator.userAgent, 200)
    };
    let dupOf = null, queued = false;
    try {
      await CoaDb.run(["transactions", "syncQueue", "syncLog"], "readwrite", t => {
        const ts = t.objectStore("transactions");
        // duplicate detection: same training, participant and day, same mode, inside the window, already counted (valid/unchecked)
        const r = ts.index("byParticipantDay").getAll([tx.trainingId, tx.participantNo, tx.day]);
        r.onsuccess = () => {
          // candidates: counted scans (valid/unchecked) of the same mode and session inside the window. A scan the backend
          // REJECTED, or one a coordinator set aside, does not count, so the participant can be scanned again at once.
          // Without a package (unchecked), only the SAME QR text counts: a different check code may be a forged or wrong code, which the server must see.
          const cands = QUEUED[tx.validation] ? (r.result || []).filter(x => QUEUED[x.validation] && x.mode === tx.mode && x.sessionId === tx.sessionId &&
            (tx.validation === "valid" || x.code === tx.code) &&
            nowMs - x.capturedAtMs >= 0 && nowMs - x.capturedAtMs < DUP_WINDOW_SEC * 1000) : [];
          const qs = t.objectStore("syncQueue"), live = [];
          let left = cands.length;
          const finish = () => {
            const prev = live.sort((a, b) => b.capturedAtMs - a.capturedAtMs)[0];
            if (prev) { dupOf = prev; tx.validation = "duplicate-window"; tx.code = ""; tx.flags = tx.flags.concat(["duplicate-of:" + prev.txId]); }
            ts.add(tx);
            if (QUEUED[tx.validation]) {
              queued = true;
              qs.add({
                txId: txId, trainingId: tx.trainingId, capturedAtMs: nowMs, state: input.claim ? "sending" : "pending", attempts: 0,
                nextAttemptAt: 0, lastAttemptAt: input.claim ? nowMs : 0, lastError: "", lastErrorNet: false, lastCode: "", serverRef: "", syncedAt: "", updatedAt: new Date().toISOString(), adapter: ""
              });
            }
            t.objectStore("syncLog").add(logRow("scan", { txId: txId, trainingId: tx.trainingId, outcome: tx.validation, message: "Scan saved on this device" + (queued ? " and queued" : " (not queued)") }));
          };
          if (!left) { finish(); return; }
          cands.forEach(c => {
            const g = qs.get(c.txId);
            g.onsuccess = () => { const st = g.result && g.result.state; if (st !== "rejected" && st !== "discarded") live.push(c); if (--left === 0) finish(); };
          });
        };
      });
    } catch (e) {
      try { await CoaDb.run(["syncLog"], "readwrite", t => t.objectStore("syncLog").add(logRow("storage", { outcome: "write-failed", message: String(e && e.message || e) }))); } catch (x) { /* storage unusable */ }
      return { ok: false, error: e, stage: "write" };
    }
    await refreshMirror();
    return { ok: true, tx: tx, queued: queued, validation: tx.validation, person: v.person, duplicateOf: dupOf ? dupOf.txId : "" };
  }

  // ---------- the delivery rows (used by sync.js and the review screens) ----------
  async function queueRows(states) {
    const rows = await CoaDb.getAll("syncQueue");
    return states ? rows.filter(r => states.indexOf(r.state) >= 0) : rows;
  }
  async function updateQueue(txId, change, log) {
    await CoaDb.run(["syncQueue", "syncLog"], "readwrite", t => {
      const s = t.objectStore("syncQueue"), r = s.get(txId);
      r.onsuccess = () => {
        if (!r.result) return;
        s.put(Object.assign(r.result, change, { updatedAt: new Date().toISOString() }));
        if (log) t.objectStore("syncLog").add(logRow(log.kind || "tx", Object.assign({ txId: txId, trainingId: r.result.trainingId }, log)));
      };
    });
  }
  // a coordinator's manual retry: failed and rejected rows go back to "pending" (due now)
  async function retry(txIds) {
    for (const id of txIds) await updateQueue(id, { state: "pending", nextAttemptAt: 0, lastError: "", lastCode: "" }, { kind: "tx", outcome: "manual-retry", message: "Queued again by a coordinator" });
    await refreshMirror();
  }
  // set a scan aside: it is no longer sent. The transaction itself stays on the device (history, export).
  async function discard(txId, reason) {
    await updateQueue(txId, { state: "discarded", nextAttemptAt: 0 }, { kind: "tx", outcome: "discarded", message: reason || "Set aside by a coordinator; not sent" });
    await refreshMirror();
  }
  // after a crash or a closed tab: rows left in "sending" for over 2 minutes go back to "pending" (the backend's Scan Key check makes a resend safe)
  async function releaseStale(olderThanMs) {
    const rows = await queueRows(["sending"]), limit = Date.now() - (olderThanMs || 120000);
    for (const r of rows) if ((r.lastAttemptAt || 0) < limit) await updateQueue(r.txId, { state: "pending" }, { kind: "tx", outcome: "released", message: "Was being sent when the page closed; queued again" });
  }

  async function getTransactions(ids) {
    return CoaDb.run(["transactions"], "readonly", (t, done) => {
      const out = [], s = t.objectStore("transactions"); let left = ids.length;
      if (!left) { done(out); return; }
      ids.forEach((id, i) => { const r = s.get(id); r.onsuccess = () => { out[i] = r.result; if (--left === 0) done(out); }; });
    });
  }
  async function history(limit) {
    const tx = await CoaDb.getAll("transactions"), q = await CoaDb.getAll("syncQueue"), qm = {};
    q.forEach(r => { qm[r.txId] = r; });
    return tx.sort((a, b) => b.capturedAtMs - a.capturedAtMs).slice(0, limit || 500).map(t => Object.assign({}, t, { sync: qm[t.txId] || null }));
  }
  async function logEntries(limit, kinds) {
    const rows = await CoaDb.getAll("syncLog");
    return rows.filter(r => !kinds || kinds.indexOf(r.kind) >= 0).sort((a, b) => b.logId - a.logId).slice(0, limit || 200);
  }
  async function addLog(kind, d) { try { await CoaDb.run(["syncLog"], "readwrite", t => t.objectStore("syncLog").add(logRow(kind, d || {}))); } catch (e) { /* not kept */ } }
  async function counts() {
    const q = await CoaDb.getAll("syncQueue"), c = { pending: 0, sending: 0, failed: 0, rejected: 0, synced: 0, duplicate: 0, discarded: 0 };
    q.forEach(r => { c[r.state] = (c[r.state] || 0) + 1; });
    c.unsent = c.pending + c.sending + c.failed;            // the "pending synchronization count"
    return c;
  }

  // The interface (ui.js, script.js) reads the global array offlineQueue synchronously. It is a MIRROR of the
  // unconfirmed delivery rows (pending, sending, failed, rejected), oldest first, refreshed after every change.
  async function refreshMirror() {
    let rows = [];
    try { rows = (await queueRows(ACTIVE)).filter(r => !(r.state === "rejected" && r.ack)); } catch (e) { return; }   // a refusal already shown at the door needs no review
    const txs = await getTransactions(rows.map(r => r.txId));
    const view = rows.map((r, i) => {
      const t = txs[i] || {}, who = t.trainingId === (pkg && pkg.meta.trainingId) ? nameOf(t.participantNo) : null;
      return {
        lid: r.txId, id: t.participantNo || "?", name: who ? who.name : "", timestamp: t.capturedAt || "", capturedAtMs: t.capturedAtMs || 0,
        station: t.station || "", mode: t.mode === "break" ? "break" : "", tries: r.attempts || 0, lastError: r.lastError || "",
        lastTry: r.lastAttemptAt || 0, net: !!r.lastErrorNet, recovered: t.origin === "import" || t.origin === "legacy-localstorage",
        state: r.state, validation: t.validation, trainingId: t.trainingId, foreign: !!(window.CoaSync && !CoaSync.accepts(t)), nextAttemptAt: r.nextAttemptAt || 0
      };
    }).sort((a, b) => a.capturedAtMs - b.capturedAtMs);
    offlineQueue.length = 0;
    view.forEach(v => offlineQueue.push(v));
    if (typeof updateNetworkUI === "function") updateNetworkUI();
  }

  // ---------- upgrade from the Phase 2 scanner: the localStorage queue moves into IndexedDB ----------
  // Every key "attendance_offline_queue_<deployment>" is read (also other trainings' links, issue O-8). Its scans become
  // transactions with their ORIGINAL scan time; the localStorage key is removed only after the database confirmed the write.
  async function migrateLegacy() {
    const keys = [];
    try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && k.indexOf("attendance_offline_queue_") === 0) keys.push(k); } } catch (e) { return 0; }
    let moved = 0;
    for (const k of keys) {
      let items = []; try { items = JSON.parse(localStorage.getItem(k) || "[]"); } catch (e) { items = []; }
      if (!Array.isArray(items)) items = [];
      const dep = k.slice("attendance_offline_queue_".length), tid = "gas:" + dep;
      const rows = items.filter(it => it && typeof it.id === "string" && COA_ID_OK.test(it.id) && !isNaN(Date.parse(it.timestamp))).map(it => {
        const ms = Date.parse(it.timestamp), parsed = parseCode(it.id), txId = uuid();
        return {
          tx: { txId: txId, scanKey: txId, schemaVersion: TX_SCHEMA, deviceId: deviceId, trainingId: tid, packageId: null, participantNo: clip(parsed.participantNo, 40), code: parsed.raw,
            capturedAt: String(it.timestamp), capturedAtMs: ms, day: dayParts(ms, null).day, sessionId: dayParts(ms, null).day,
            method: /handheld/.test(it.userAgent || "") ? "handheld" : /typed/.test(it.userAgent || "") ? "typed" : "camera", mode: it.mode === "break" ? "break" : "normal",
            station: clip(it.station, 40), validation: "unchecked", flags: ["legacy-queue"], origin: "legacy-localstorage", importFileId: "", appVersion: "phase2", userAgent: clip(it.userAgent, 200) },
          q: { txId: txId, trainingId: tid, capturedAtMs: ms, state: "pending", attempts: Number(it.tries) || 0, nextAttemptAt: 0, lastAttemptAt: Number(it.lastTry) || 0,
            lastError: clip(it.lastError, 160), lastErrorNet: !!it.net, lastCode: "", serverRef: "", syncedAt: "", updatedAt: new Date().toISOString(), adapter: "" }
        };
      });
      await CoaDb.run(["transactions", "syncQueue", "syncLog", "config"], "readwrite", t => {
        rows.forEach(r => { t.objectStore("transactions").add(r.tx); t.objectStore("syncQueue").add(r.q); });
        t.objectStore("syncLog").add(logRow("migration", { trainingId: tid, outcome: "legacy-queue", message: rows.length + " scan(s) moved from the Phase 2 storage" + (items.length - rows.length ? "; " + (items.length - rows.length) + " unreadable item(s) kept in localStorage" : "") }));
        t.objectStore("config").put({ key: "legacyMigrated:" + k, value: { at: new Date().toISOString(), moved: rows.length, total: items.length }, updatedAt: new Date().toISOString() });
      });
      // only now, after the write is confirmed: unreadable items stay where they were, so nothing is silently lost
      try {
        const left = items.filter(it => !(it && typeof it.id === "string" && COA_ID_OK.test(it.id) && !isNaN(Date.parse(it.timestamp))));
        if (left.length) localStorage.setItem(k, JSON.stringify(left)); else localStorage.removeItem(k);
      } catch (e) { /* removed next time */ }
      moved += rows.length;
    }
    return moved;
  }

  // ---------- start ----------
  async function init() {
    try {
      await CoaDb.get();
      deviceId = await CoaDb.getConfig("deviceId", "");
      if (!deviceId) { deviceId = uuid(); await CoaDb.setConfig("deviceId", deviceId); }
      const created = await CoaDb.getConfig("createdAt", ""); if (!created) await CoaDb.setConfig("createdAt", new Date().toISOString());
      const pid = await CoaDb.getConfig("activePackageId", "");
      if (pid) {
        const meta = await CoaDb.getOne("packages", pid);
        if (meta && !meta.encrypted) {
          const parts = await CoaDb.getAll("participants", "byPackage", pid), map = {};
          parts.forEach(x => { map[x.participantNo] = { name: x.name, office: x.office, h: x.h }; });
          pkg = { meta: meta, body: null, map: map };
        } else if (meta) pkg = { meta: meta, body: null, map: null };     // encrypted: locked until the passphrase is typed
      }
      ready = true; readyError = null;
      readyWaiters.splice(0).forEach(w => w.res());
      await migrateLegacy();
      await refreshMirror();
    } catch (e) {
      readyError = e; ready = false;
      readyWaiters.splice(0).forEach(w => w.rej(e));
      throw e;
    }
  }
  function whenReady() {
    if (ready) return Promise.resolve();
    if (readyError) return Promise.reject(readyError);
    return new Promise((res, rej) => readyWaiters.push({ res: res, rej: rej }));
  }

  window.CoaLocal = {
    init: init, whenReady: whenReady, isReady: () => ready, error: () => readyError, deviceId: () => deviceId,
    uuid: uuid, isoLocal: isoLocal, parseCode: parseCode, sha256Hex: sha256Hex, PROTO_TRAINING: PROTO_TRAINING, TX_SCHEMA: TX_SCHEMA, DUP_WINDOW_SEC: DUP_WINDOW_SEC,
    loadPackageText: loadPackageText, unlockPackage: unlockPackage, lockPackage: lockPackage, clearPackage: clearPackage, verifyPassphrase: verifyPassphrase,
    packageInfo: info, nameOf: nameOf, checkPackageBody: checkPackageBody,
    recordScan: recordScan, queueRows: queueRows, updateQueue: updateQueue, retry: retry, discard: discard, releaseStale: releaseStale,
    getTransactions: getTransactions, history: history, logEntries: logEntries, addLog: addLog, counts: counts, refreshMirror: refreshMirror,
    logRow: logRow
  };
})();
