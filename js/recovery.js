// ====================================================
// EXPORT AND RECOVERY — Phase 3 (window.CoaRecovery)
// Loaded after sync.js. Formats: SCANNER_RECOVERY_GUIDE.md and SCANNER_SYNC_SPECIFICATION.md §6 (project repository).
//
//   - Recovery file (.json): unsent (or all) transactions WITH the full QR text, so they can be sent later from any
//     scanner of the same training. As sensitive as a list of passwords.
//   - Scan File (.csv): the same transactions WITHOUT the QR text, for the file-exchange import and for reading.
//   - Import: a recovery file is checked record by record, a file is imported once only, and a transaction that is
//     already on the device is skipped (same transaction ID = same scan).
//
// An exported file is a BACKUP COPY made on a device. It is never an official attendance record, and making it never
// removes or changes anything on the device. Only the backend's confirmation records attendance.
// ====================================================
(function () {
  "use strict";
  const FORMAT = "coa-scanner-transactions", SCHEMA = 1, MAX_BYTES = 5 * 1024 * 1024, MAX_ROWS = 20000;
  const UNSENT = ["pending", "sending", "failed", "rejected"];
  const NOTICE = "Backup copy of scans saved on a scanner device. NOT an official attendance record: attendance is recorded only when the training's backend accepts each scan. Contains personal data and QR codes: keep on COA accounts or devices only; never share with an Anyone link.";
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const TRAINING_RE = /^([A-Za-z0-9][A-Za-z0-9._-]{0,39}|gas:[\w-]{1,120})$/;
  const VALIDATIONS = ["valid", "unchecked", "invalid-code", "not-in-list", "not-training-day", "package-expired", "package-locked", "duplicate-window"];
  const SENDABLE = { valid: true, unchecked: true };

  const iso = ms => (ms ? new Date(ms).toISOString() : "");

  // rows to export: scope "unsent" (default) = not yet confirmed by the backend; "all" = every transaction on the device
  async function collect(scope) {
    const hist = await CoaLocal.history(MAX_ROWS);
    // a refusal already shown at the door (rejected + ack) is final and needs no recovery; it is still in "all"
    return hist.filter(t => scope === "all" || (t.sync && UNSENT.indexOf(t.sync.state) >= 0 && !(t.sync.state === "rejected" && t.sync.ack))).sort((a, b) => a.capturedAtMs - b.capturedAtMs);
  }
  function syncOf(t) {
    const s = t.sync;
    if (!s) return { state: SENDABLE[t.validation] ? "unknown" : "not-queued", attempts: 0, lastError: "", lastCode: "", lastAttemptAt: "", syncedAt: "" };
    return { state: s.state, attempts: s.attempts || 0, lastError: s.lastError || "", lastCode: s.lastCode || "", lastAttemptAt: iso(s.lastAttemptAt), syncedAt: s.syncedAt || "" };
  }

  async function buildJson(scope) {
    const rows = await collect(scope);
    const tx = rows.map(t => ({
      txId: t.txId, scanKey: t.scanKey, schemaVersion: t.schemaVersion, deviceId: t.deviceId, trainingId: t.trainingId, packageId: t.packageId || "",
      participantNo: t.participantNo, code: t.code || "", capturedAt: t.capturedAt, day: t.day, sessionId: t.sessionId, method: t.method, mode: t.mode,
      station: t.station, validation: t.validation, flags: t.flags || [], origin: t.origin, sync: syncOf(t)
    }));
    const doc = {
      format: FORMAT, schemaVersion: SCHEMA, exportId: CoaLocal.uuid(), exportedAt: CoaLocal.isoLocal(Date.now()), deviceId: CoaLocal.deviceId(),
      appVersion: COA_VERSION, adapter: CoaSync.ADAPTER, scope: scope === "all" ? "all" : "unsent", notice: NOTICE, count: tx.length,
      transactions: tx, checksum: await CoaLocal.sha256Hex(JSON.stringify(tx))
    };
    return { doc: doc, text: JSON.stringify(doc, null, 2), count: tx.length };
  }

  // a spreadsheet may run text that starts with = + - @ as a formula: those cells are marked as text
  function cell(v) { let t = String(v == null ? "" : v); if (/^[=+\-@\t\r]/.test(t)) t = "'" + t; return '"' + t.replace(/"/g, '""') + '"'; }
  const CSV_HEAD = ["ScanKey", "DeviceId", "TrainingId", "ParticipantNo", "ScannedAt", "ClockOffsetSec", "Method", "Input", "Mode", "Station", "Day", "SessionId",
    "OfflineCheck", "Flags", "SyncStatus", "Attempts", "LastError", "Origin", "FileId", "ExportedAt", "SchemaVersion"];
  async function buildCsv(scope) {
    const rows = await collect(scope), fileId = CoaLocal.uuid(), at = CoaLocal.isoLocal(Date.now());
    const lines = [CSV_HEAD.map(cell).join(",")];
    rows.forEach(t => {
      const s = syncOf(t);
      lines.push([t.scanKey, t.deviceId, t.trainingId, t.participantNo, t.capturedAt, "", "QR Scan", t.method, t.mode, t.station, t.day, t.sessionId,
        t.validation, (t.flags || []).join(" "), s.state, s.attempts, s.lastError, t.origin, fileId, at, SCHEMA].map(cell).join(","));
    });
    return { text: "﻿" + lines.join("\r\n") + "\r\n", count: rows.length, fileId: fileId };
  }

  async function exportFile(kind, scope) {
    const r = kind === "csv" ? await buildCsv(scope) : await buildJson(scope);
    await CoaLocal.addLog("export", { outcome: kind, message: r.count + " transaction(s) exported (" + (scope === "all" ? "all" : "unsent") + ", " + kind.toUpperCase() + "). Nothing was removed from the device.", data: { fileId: r.fileId || (r.doc && r.doc.exportId), count: r.count, scope: scope || "unsent" } });
    return r;
  }

  // ---------- import ----------
  function checkTx(t, now) {
    if (!t || typeof t !== "object") return "not a record";
    if (!UUID_RE.test(String(t.txId)) || t.scanKey !== t.txId) return "transaction ID missing or malformed";
    if (t.schemaVersion !== 1) return "unsupported record version";
    if (!TRAINING_RE.test(String(t.trainingId))) return "training reference malformed";
    if (!COA_ID_OK.test(String(t.participantNo || ""))) return "participant number malformed";
    if (t.code && !COA_ID_OK.test(String(t.code))) return "QR text malformed";
    const ms = Date.parse(t.capturedAt);
    if (isNaN(ms) || ms > now + 5 * 60000 || ms < now - 400 * 86400000) return "scan time missing or out of range";
    if (["camera", "handheld", "typed"].indexOf(t.method) < 0 || ["normal", "break"].indexOf(t.mode) < 0) return "method or mode unknown";
    if (VALIDATIONS.indexOf(t.validation) < 0) return "validation result unknown";
    if (!t.sync || typeof t.sync.state !== "string") return "synchronization status missing";
    if (t.deviceId && !UUID_RE.test(String(t.deviceId))) return "device ID malformed";
    return "";
  }

  // read and check a file; nothing is written. Returns a preview with the rows that can be added.
  async function readImport(file) {
    const out = { ok: false, error: "", add: [], skipped: { already: 0, confirmed: 0, notSendable: 0, otherTraining: 0, invalid: 0 }, reasons: [], fileId: "", contentHash: "", legacy: false, sourceDeviceId: "" };
    if (!file) { out.error = "No file was chosen."; return out; }
    if (file.size > MAX_BYTES) { out.error = "The file is too large to be a scanner recovery file."; return out; }
    const text = await file.text();
    let obj; try { obj = JSON.parse(text); } catch (e) { out.error = "The file is not a readable recovery file (JSON). A .csv Scan File cannot be imported here."; return out; }
    out.contentHash = await CoaLocal.sha256Hex(text);
    const now = Date.now();
    let recs = [];
    if (obj && obj.format === FORMAT) {
      if (obj.schemaVersion !== SCHEMA) { out.error = "This recovery file uses schema version " + obj.schemaVersion + ", which this scanner does not read."; return out; }
      if (!UUID_RE.test(String(obj.exportId)) || !Array.isArray(obj.transactions)) { out.error = "The recovery file is incomplete."; return out; }
      if (obj.transactions.length > MAX_ROWS) { out.error = "The recovery file has too many records."; return out; }
      if (obj.checksum !== await CoaLocal.sha256Hex(JSON.stringify(obj.transactions))) { out.error = "The recovery file was changed after it was made (its check value does not match). It was not loaded."; return out; }
      out.fileId = obj.exportId; out.sourceDeviceId = String(obj.deviceId || "");
      recs = obj.transactions;
    } else if (obj && obj.app === "attendance-scanner" && obj.format === 1 && Array.isArray(obj.scans)) {
      // a Phase 2 backup: no transaction IDs; a new ID is given to each scan, and a scan with the same participant and time is treated as the same scan
      out.legacy = true; out.fileId = "legacy-" + out.contentHash.slice(0, 32);
      recs = obj.scans.slice(0, MAX_ROWS).map(sc => {
        const p = CoaLocal.parseCode(sc && sc.id), id = CoaLocal.uuid();
        const ms = Date.parse(sc && sc.timestamp);
        return { txId: id, scanKey: id, schemaVersion: 1, deviceId: "", trainingId: "gas:" + String(obj.training || ""), packageId: "", participantNo: p.participantNo, code: p.raw,
          capturedAt: String(sc && sc.timestamp), day: isNaN(ms) ? "" : CoaLocal.isoLocal(ms).slice(0, 10), sessionId: isNaN(ms) ? "" : CoaLocal.isoLocal(ms).slice(0, 10),
          method: "camera", mode: sc && sc.mode === "break" ? "break" : "normal", station: String((sc && sc.station) || ""), validation: "unchecked", flags: ["phase2-backup"], origin: "import", sync: { state: "pending" } };
      });
    } else { out.error = "The file is not a recovery file made by this scanner."; return out; }

    const prior = (await CoaDb.getOne("imports", out.fileId)) || (await CoaDb.getAll("imports", "byContentHash", out.contentHash))[0];
    if (prior) { out.error = "This file was already imported on this device (" + new Date(prior.importedAt).toLocaleString("en-US") + "). It was not imported again."; return out; }

    const have = await CoaDb.getAll("transactions");
    const haveIds = new Set(have.map(t => t.txId)), haveLegacy = new Set(have.map(t => t.participantNo + "|" + Date.parse(t.capturedAt))), seen = new Set();
    recs.forEach(t => {
      const why = checkTx(t, now);
      if (why) { out.skipped.invalid++; if (out.reasons.length < 5) out.reasons.push(why); return; }
      if (haveIds.has(t.txId) || seen.has(t.txId) || (out.legacy && haveLegacy.has(t.participantNo + "|" + Date.parse(t.capturedAt)))) { out.skipped.already++; return; }
      if (["synced", "duplicate"].indexOf(t.sync.state) >= 0) { out.skipped.confirmed++; return; }
      if (!SENDABLE[t.validation] || (!t.code && t.trainingId.indexOf("gas:") === 0)) { out.skipped.notSendable++; return; }
      if (!CoaSync.accepts(t)) { out.skipped.otherTraining++; return; }
      seen.add(t.txId);
      out.add.push(t);
    });
    out.ok = true;
    return out;
  }

  // write the previewed rows: each keeps its ORIGINAL transaction ID and scan time; it is queued as "pending"
  async function applyImport(preview) {
    if (!preview || !preview.ok) throw new Error("Nothing to import.");
    const nowIso = new Date().toISOString();
    await CoaDb.run(["transactions", "syncQueue", "imports", "syncLog"], "readwrite", t => {
      const ts = t.objectStore("transactions"), qs = t.objectStore("syncQueue");
      preview.add.forEach(r => {
        const ms = Date.parse(r.capturedAt);
        ts.add({ txId: r.txId, scanKey: r.scanKey, schemaVersion: 1, deviceId: r.deviceId || "", trainingId: r.trainingId, packageId: r.packageId || null, participantNo: String(r.participantNo),
          code: String(r.code || ""), capturedAt: String(r.capturedAt), capturedAtMs: ms, day: String(r.day || ""), sessionId: String(r.sessionId || ""), method: r.method, mode: r.mode,
          station: String(r.station || "").replace(/[\r\n<>]+/g, " ").slice(0, 40), validation: r.validation, flags: (Array.isArray(r.flags) ? r.flags.map(String).slice(0, 10) : []).concat(["imported"]),
          origin: "import", importFileId: preview.fileId, appVersion: COA_VERSION, userAgent: "" });
        qs.add({ txId: r.txId, trainingId: r.trainingId, capturedAtMs: ms, state: "pending", attempts: 0, nextAttemptAt: 0, lastAttemptAt: 0, lastError: "", lastErrorNet: false, lastCode: "", serverRef: "", syncedAt: "", updatedAt: nowIso, adapter: "" });
      });
      t.objectStore("imports").add({ fileId: preview.fileId, contentHash: preview.contentHash, importedAt: nowIso, added: preview.add.length, skipped: preview.skipped, sourceDeviceId: preview.sourceDeviceId, legacy: preview.legacy });
      t.objectStore("syncLog").add(CoaLocal.logRow("import", { outcome: "imported", message: preview.add.length + " transaction(s) imported from a recovery file; queued for the backend to decide", data: { fileId: preview.fileId, skipped: preview.skipped } }));
    });
    await CoaLocal.refreshMirror();
    return preview.add.length;
  }

  window.CoaRecovery = { FORMAT: FORMAT, SCHEMA: SCHEMA, NOTICE: NOTICE, CSV_HEAD: CSV_HEAD, exportFile: exportFile, buildJson: buildJson, buildCsv: buildCsv, readImport: readImport, applyImport: applyImport, checkTx: checkTx };
})();
