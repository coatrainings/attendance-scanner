// ====================================================
// LOCAL DATABASE (IndexedDB) — Phase 3, offline-first storage
// Loaded after config.js and before script.js. Exposes window.CoaDb.
//
// Stores (schema version 1; full description in SCANNER_DATABASE_SCHEMA.md of the project repository):
//   config        one row per setting: device ID, active package, migration flags
//   packages      training packages loaded on this device (an encrypted package is kept encrypted)
//   participants  the roster of a plain (unencrypted) package: number, display name, office, salted hash of the check code
//   transactions  one row per scan: the captured facts. Written once, never changed afterwards.
//   syncQueue     one row per transaction that must reach a backend: its delivery state (pending, sending, synced, ...)
//   syncLog       what happened: sync runs, per-transaction results, errors, exports, imports, storage problems
//   imports       files imported into this device (prevents importing the same file twice)
//
// UPGRADE RULES (never break them):
//   1. A new version only ADDS: a new store, a new index, a new default. It never deletes or clears a store that can
//      hold transactions, queue rows or logs, and never rewrites a transaction's captured fields.
//   2. Each step is written as "if (oldVersion < N) { ... }" so a device several versions behind runs every step in order.
//   3. A step that must transform rows does it in the same upgrade transaction (the browser rolls everything back if
//      it fails, so the old data stays as it was).
//   4. Raise COA_DB_VERSION and add a step; never edit an old step after it has been released.
// ====================================================
(function () {
  "use strict";
  const DB_NAME = "coa-attendance-scanner";
  const COA_DB_VERSION = 1;
  const STORES = ["config", "packages", "participants", "transactions", "syncQueue", "syncLog", "imports"];

  // Each entry upgrades the database FROM version (index) TO version (index + 1).
  const MIGRATIONS = [
    // 0 -> 1: the first schema
    function v1(db) {
      db.createObjectStore("config", { keyPath: "key" });

      const pk = db.createObjectStore("packages", { keyPath: "packageId" });
      pk.createIndex("byTraining", "trainingId", { unique: false });

      const pa = db.createObjectStore("participants", { keyPath: ["packageId", "participantNo"] });
      pa.createIndex("byPackage", "packageId", { unique: false });

      const tx = db.createObjectStore("transactions", { keyPath: "txId" });
      tx.createIndex("byCapturedAt", "capturedAtMs", { unique: false });
      tx.createIndex("byTraining", "trainingId", { unique: false });
      tx.createIndex("byParticipantDay", ["trainingId", "participantNo", "day"], { unique: false });
      tx.createIndex("byScanKey", "scanKey", { unique: true });

      const q = db.createObjectStore("syncQueue", { keyPath: "txId" });
      q.createIndex("byState", "state", { unique: false });
      q.createIndex("byTraining", "trainingId", { unique: false });

      const lg = db.createObjectStore("syncLog", { keyPath: "logId", autoIncrement: true });
      lg.createIndex("byAt", "at", { unique: false });
      lg.createIndex("byKind", "kind", { unique: false });
      lg.createIndex("byTx", "txId", { unique: false });

      const im = db.createObjectStore("imports", { keyPath: "fileId" });
      im.createIndex("byContentHash", "contentHash", { unique: true });
    }
  ];

  let dbPromise = null, dbHandle = null, lastError = null;
  const listeners = [];

  function emit(ev) { listeners.forEach(fn => { try { fn(ev); } catch (e) { /* a listener's problem */ } }); }

  // open(opts): opts.name, opts.migrations and opts.version are for the tests only (an upgrade test uses an extra step)
  function open(opts) {
    opts = opts || {};
    const name = opts.name || DB_NAME, migrations = opts.migrations || MIGRATIONS, version = opts.version || migrations.length;
    return new Promise((resolve, reject) => {
      if (!("indexedDB" in window) || !window.indexedDB) { reject(new Error("This browser has no IndexedDB storage.")); return; }
      let req;
      try { req = indexedDB.open(name, version); } catch (e) { reject(e); return; }
      req.onupgradeneeded = ev => {
        const db = req.result, txn = req.transaction, from = ev.oldVersion || 0;
        for (let v = from; v < version; v++) {
          if (typeof migrations[v] !== "function") throw new Error("No upgrade step from version " + v);
          migrations[v](db, txn, v);
        }
      };
      req.onblocked = () => emit({ type: "blocked", message: "Another tab of the scanner is open with an older version. Close the other tabs, then reload." });
      req.onerror = () => reject(req.error || new Error("The local database could not be opened."));
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => { db.close(); if (db === dbHandle) { dbHandle = null; dbPromise = null; } emit({ type: "versionchange", message: "A newer version of the scanner was opened in another tab. Reload this page." }); };
        db.onclose = () => { if (db === dbHandle) { dbHandle = null; dbPromise = null; } };
        resolve(db);
      };
    });
  }

  function get() {
    if (dbHandle) return Promise.resolve(dbHandle);
    if (!dbPromise) {
      dbPromise = open().then(db => { dbHandle = db; lastError = null; return db; }, err => { dbPromise = null; lastError = err; throw err; });
    }
    return dbPromise;
  }

  // Runs work(t, done) inside ONE IndexedDB transaction. The promise resolves only after the browser reports the
  // transaction COMPLETE (written), with the value given to done(); it rejects if any request fails or it aborts.
  // work() must issue its requests synchronously or from request callbacks (no awaiting other promises inside).
  async function run(storeNames, mode, work) {
    const db = await get();
    return new Promise((resolve, reject) => {
      let t, result, failed = null;
      try { t = mode === "readwrite" ? db.transaction(storeNames, mode, { durability: "strict" }) : db.transaction(storeNames, mode); }
      catch (e) { try { t = db.transaction(storeNames, mode); } catch (e2) { reject(e2); return; } }
      t.oncomplete = () => resolve(result);
      t.onerror = ev => { failed = failed || (t.error || (ev && ev.target && ev.target.error) || new Error("Database error")); };
      t.onabort = () => reject(failed || t.error || new Error("The database change was cancelled (storage full or blocked?)."));
      try { work(t, v => { result = v; }); } catch (e) { failed = e; try { t.abort(); } catch (x) { /* already over */ } }
    });
  }

  function reqP(r) { return new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }
  async function getAll(store, index, query) {
    return run([store], "readonly", (t, done) => {
      const s = t.objectStore(store), src = index ? s.index(index) : s;
      const r = src.getAll(query === undefined ? null : query); r.onsuccess = () => done(r.result || []);
    });
  }
  async function getOne(store, key) {
    return run([store], "readonly", (t, done) => { const r = t.objectStore(store).get(key); r.onsuccess = () => done(r.result); });
  }
  async function put(store, value) {
    return run([store], "readwrite", (t, done) => { t.objectStore(store).put(value); done(value); });
  }
  async function getConfig(key, fallback) { const r = await getOne("config", key); return r ? r.value : fallback; }
  async function setConfig(key, value) { return put("config", { key: key, value: value, updatedAt: new Date().toISOString() }); }

  // ask the browser to keep this site's storage under storage pressure; tell how much room is left
  async function storageInfo() {
    const out = { persisted: null, usage: null, quota: null };
    try { if (navigator.storage && navigator.storage.persisted) out.persisted = await navigator.storage.persisted(); } catch (e) { /* unknown */ }
    try { if (navigator.storage && navigator.storage.estimate) { const e = await navigator.storage.estimate(); out.usage = e.usage; out.quota = e.quota; } } catch (e) { /* unknown */ }
    return out;
  }
  async function requestPersist() { try { if (navigator.storage && navigator.storage.persist) return await navigator.storage.persist(); } catch (e) { /* the browser decides */ } return false; }

  window.CoaDb = {
    NAME: DB_NAME, VERSION: COA_DB_VERSION, STORES: STORES, MIGRATIONS: MIGRATIONS,
    open: open, get: get, run: run, req: reqP, getAll: getAll, getOne: getOne, put: put,
    getConfig: getConfig, setConfig: setConfig, storageInfo: storageInfo, requestPersist: requestPersist,
    onEvent: fn => listeners.push(fn), lastError: () => lastError
  };
})();
