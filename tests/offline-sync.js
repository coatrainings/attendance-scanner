// Phase 3 test: offline storage, local processing, synchronization engine, export and recovery.
//   node tests/offline-sync.js
// Serves the scanner on localhost, swaps js/config.js for the "test" adapter, and answers its batch requests from a
// local test server (tests/mock-batch-server.js). SYNTHETIC DATA ONLY (tools/make-test-package.js).
const { chromium } = require("playwright");
const http = require("http"), fs = require("fs"), path = require("path"), os = require("os");
const { makeBackend } = require("./mock-backend");
const { makeBatchServer } = require("./mock-batch-server");
const { build, encrypt } = require("../tools/make-test-package");

const ROOT = path.join(__dirname, "..");
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".mp3": "audio/mpeg", ".wav": "audio/wav", ".webmanifest": "application/manifest+json" };
let failed = 0, passed = 0;
function check(name, ok, extra) { if (ok) { passed++; console.log("  ok   " + name); } else { failed++; console.log("  FAIL " + name + (extra ? "  -> " + extra : "")); } }
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "scanner-p3-"));

(async () => {
  const batch = makeBatchServer();
  const server = http.createServer((req, res) => {
    if (req.url.startsWith("/api/attendance/batch")) return batch.handle(req, res);
    let p = decodeURIComponent(req.url.split("?")[0]); if (p.endsWith("/")) p += "index.html";
    const f = path.join(ROOT, p);
    if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end("no"); }
    res.writeHead(200, { "content-type": MIME[path.extname(f)] || "application/octet-stream" }); fs.createReadStream(f).pipe(res);
  }).listen(0);
  const port = server.address().port, base = "http://localhost:" + port + "/";
  const testUrl = "http://127.0.0.1:" + port + "/api/attendance/batch";
  const browser = await chromium.launch({ args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] });
  const be = makeBackend();
  const cfgText = fs.readFileSync(path.join(ROOT, "js/config.js"), "utf8");

  async function open(ctx, opts) {
    opts = opts || {};
    const page = await ctx.newPage();
    const errors = []; page.on("pageerror", e => errors.push(String(e)));
    page.on("console", m => { if (m.type() === "error" && !/Failed to load resource|net::ERR|could not be written|Synchronization run failed/.test(m.text())) errors.push(m.text()); });
    await page.route(u => u.hostname === "script.google.com", be.handle);
    await page.route("**/js/config.js", route => route.fulfill({ contentType: "text/javascript", body: cfgText.replace('adapter: "prototype"', 'adapter: "' + (opts.adapter || "test") + '"').replace(/testUrl: "[^"]*"/, 'testUrl: "' + testUrl + '"').replace("batchSize: 25", "batchSize: " + (opts.batchSize || 25)) }));
    if (opts.init) await page.addInitScript(opts.init);
    await page.goto(base + "index.html?scriptUrl=" + encodeURIComponent("https://script.google.com/macros/s/TESTDEPLOYMENT/exec"));
    await page.waitForFunction(() => window.CoaLocal && CoaLocal.isReady(), null, { timeout: 10000 });
    return { page, errors };
  }
  const newCtx = () => browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: "block", permissions: ["camera"] });
  const state = page => page.evaluate(() => ({ s: document.getElementById("scan-status").getAttribute("data-state"), title: document.getElementById("st-title").textContent, msg: document.getElementById("st-msg").textContent }));
  const typeCode = async (page, code) => { await page.fill("#code-input", code); await page.click("#code-submit"); await page.waitForTimeout(350); };
  const q = page => page.evaluate(async () => (await CoaLocal.queueRows()).map(r => ({ txId: r.txId, state: r.state, attempts: r.attempts, next: r.nextAttemptAt, code: r.lastCode, t: r.trainingId })));
  // wait until no tab of this browser profile holds the sync lock (automatic runs start on "online" and on a timer)
  const idle = page => page.evaluate(async () => { for (let i = 0; i < 100; i++) { const s = await navigator.locks.query(); if (!s.held.some(l => l.name === "coa-scanner-sync") && !s.pending.length) return true; await new Promise(r => setTimeout(r, 100)); } return false; });
  const syncNow = async page => { await idle(page); const r = await page.evaluate(() => CoaSync.run({ manual: true })); await idle(page); return r; };
  const runTotals = page => page.evaluate(async () => (await CoaLocal.logEntries(500, ["run"])).reduce((a, e) => { ["sent", "accepted", "duplicate", "rejected", "failed"].forEach(k => { a[k] = (a[k] || 0) + (e.data[k] || 0); }); return a; }, {}));

  // ---------------- 1. schema, device ID, upgrade from Phase 2 ----------------
  console.log("1. Database schema and upgrade");
  let ctx = await newCtx();
  const legacyTs = new Date(Date.now() - 3600000).toISOString();
  let { page, errors } = await open(ctx, { init: `if (!sessionStorage.getItem("seeded")) { sessionStorage.setItem("seeded","1");
      localStorage.setItem("attendance_offline_queue_TESTDEPLOYMENT", JSON.stringify([{ lid: "a1", id: "14-K7Q2", timestamp: "${legacyTs}", station: "Door A", mode: "", userAgent: "x", tries: 2, lastError: "Server is busy." }, { junk: true }]));
      localStorage.setItem("attendance_offline_queue_OTHERDEPLOY", JSON.stringify([{ lid: "b1", id: "15-AB12", timestamp: "${legacyTs}", station: "", mode: "break", userAgent: "x" }])); }`, adapter: "prototype" });
  const schema = await page.evaluate(async () => { const db = await CoaDb.get(); return { v: db.version, stores: Array.from(db.objectStoreNames).sort(), txIdx: Array.from(db.transaction("transactions").objectStore("transactions").indexNames).sort() }; });
  check("database version 1 with the seven stores", schema.v === 1 && JSON.stringify(schema.stores) === JSON.stringify(["config", "imports", "packages", "participants", "syncLog", "syncQueue", "transactions"]), JSON.stringify(schema));
  check("transaction indexes (captured time, training, participant-day, unique scan key)", JSON.stringify(schema.txIdx) === JSON.stringify(["byCapturedAt", "byParticipantDay", "byScanKey", "byTraining"]), JSON.stringify(schema.txIdx));
  check("device ID is a UUID kept in config", /^[0-9a-f-]{36}$/.test(await page.evaluate(() => CoaLocal.deviceId())));
  const mig = await page.evaluate(async () => ({ tx: await CoaDb.getAll("transactions"), ls: Object.keys(localStorage).filter(k => k.indexOf("attendance_offline_queue_") === 0).map(k => k + "=" + localStorage.getItem(k)) }));
  check("Phase 2 queue moved into IndexedDB with the original scan time", mig.tx.length === 2 && mig.tx.some(t => t.capturedAt === legacyTs && t.participantNo === "14" && t.station === "Door A" && t.origin === "legacy-localstorage"), JSON.stringify(mig.tx.map(t => t.capturedAt)));
  check("unreadable legacy item kept in localStorage, migrated keys removed", mig.ls.length === 1 && /junk/.test(mig.ls[0]), JSON.stringify(mig.ls));
  check("another training's queued scan is kept and marked as not sendable here", await page.evaluate(() => offlineQueue.some(x => x.foreign && x.trainingId === "gas:OTHERDEPLOY")));
  // upgrade safety: a v1 database with pending rows, opened by a (test) v2 with an extra step
  const up = await page.evaluate(async () => {
    const name = "coa-upgrade-test";
    await new Promise(r => { const d = indexedDB.deleteDatabase(name); d.onsuccess = d.onerror = d.onblocked = () => r(); });
    const v1 = await CoaDb.open({ name, migrations: CoaDb.MIGRATIONS.slice(0, 1) });
    await new Promise((res, rej) => { const t = v1.transaction(["transactions", "syncQueue"], "readwrite"); t.objectStore("transactions").add({ txId: "11111111-1111-4111-8111-111111111111", scanKey: "11111111-1111-4111-8111-111111111111", trainingId: "T", participantNo: "1", day: "2026-12-14", capturedAtMs: 1 }); t.objectStore("syncQueue").add({ txId: "11111111-1111-4111-8111-111111111111", state: "pending" }); t.oncomplete = res; t.onerror = rej; });
    v1.close();
    const v2 = await CoaDb.open({ name, migrations: CoaDb.MIGRATIONS.concat([db => { db.createObjectStore("futureStore", { keyPath: "id" }); }]) });
    const rows = await new Promise(res => { const t = v2.transaction(["transactions", "syncQueue"]); const a = t.objectStore("transactions").getAll(), b = t.objectStore("syncQueue").getAll(); t.oncomplete = () => res([a.result.length, b.result[0] && b.result[0].state]); });
    const out = { version: v2.version, stores: Array.from(v2.objectStoreNames).length, rows };
    v2.close(); return out;
  });
  check("schema upgrade keeps pending transactions (v1 -> test v2)", up.version === 2 && up.stores === 8 && up.rows[0] === 1 && up.rows[1] === "pending", JSON.stringify(up));
  check("no page errors (part 1)", errors.length === 0, errors.join(" | "));
  await ctx.close();

  // ---------------- 2. package validation and local processing ----------------
  console.log("2. Training package and local processing");
  const P = build({ participants: 30, training: "T-TEST-001", fixedCodes: { 1: "AAAA", 2: "BBBB", 3: "CCCC" } });
  const pkgFile = path.join(tmp, "pkg.json"); fs.writeFileSync(pkgFile, JSON.stringify(P.body));
  const qr = n => P.codes[n - 1].qr;
  ctx = await newCtx(); ({ page, errors } = await open(ctx));
  const loadPkg = (text, pass) => page.evaluate(([t, p]) => CoaLocal.loadPackageText(t, p).then(i => ({ ok: true, i }), e => ({ ok: false, e: e.message })), [text, pass || ""]);
  let r = await loadPkg(JSON.stringify(Object.assign({}, P.body, { participants: P.body.participants.concat([P.body.participants[0]]) })));
  check("a package with a repeated participant number is refused", !r.ok && /repeated/.test(r.e), JSON.stringify(r));
  r = await loadPkg(JSON.stringify(Object.assign({}, P.body, { expiresAt: new Date(Date.now() - 1000).toISOString() })));
  check("an expired package is refused", !r.ok && /expired/.test(r.e), JSON.stringify(r));
  r = await loadPkg(JSON.stringify(Object.assign({}, P.body, { codeCheck: "none" })));
  check("an unknown check method is refused", !r.ok && /check-code/.test(r.e), JSON.stringify(r));
  // the coordinator loads the package through the interface (needs the security code)
  await page.click("#manual-open-btn"); await page.fill("#manual-pin", "1234"); await page.click("#manual-unlock"); await page.waitForTimeout(500);
  await page.click("#cm-t-package"); await page.setInputFiles("#pkg-file", pkgFile); await page.click("#pkg-load"); await page.waitForTimeout(500);
  check("package loaded through Coordinator Tools", /Package loaded: 30 participants/.test(await page.textContent("#pkg-msg")), await page.textContent("#pkg-msg"));
  await page.click("#manual-close");
  batch.st.online = false;                                               // the backend is down: every scan stays on the device
  await page.context().setOffline(true); await page.waitForTimeout(200);
  await typeCode(page, qr(1));
  let s = await state(page);
  const t1 = await page.evaluate(async () => (await CoaDb.getAll("transactions")).sort((a, b) => b.capturedAtMs - a.capturedAtMs)[0]);
  check("valid scan offline: Saved on This Device, after the transaction was written", s.s === "saved" && t1 && t1.validation === "valid" && t1.participantNo === "1" && t1.trainingId === "T-TEST-001", JSON.stringify([s, t1 && t1.validation]));
  check("transaction keeps the original time with offset, a UUID scan key, the session", /T\d\d:\d\d:\d\d\.\d{3}[+-]\d\d:\d\d$/.test(t1.capturedAt) && t1.scanKey === t1.txId && /^[0-9a-f-]{36}$/.test(t1.txId) && t1.sessionId === t1.day, JSON.stringify(t1));
  check("participant name comes from the package", /Synthetic 1\)/.test(await page.textContent("#pi-name")));
  await typeCode(page, qr(1)); s = await state(page);
  check("same participant again within the window: Already Scanned, not queued", s.s === "localdup" && (await q(page)).length === 1, JSON.stringify(s));
  await typeCode(page, "2-ZZZZ"); s = await state(page);
  check("wrong check code: Invalid QR Code, not queued", s.s === "invalid" && (await q(page)).length === 1, JSON.stringify(s));
  await typeCode(page, "99-AAAA"); s = await state(page);
  check("number not in the package: Participant Not Registered", s.s === "notreg", JSON.stringify(s));
  const hist = await page.evaluate(async () => (await CoaLocal.history(20)).map(t => t.validation));
  check("every attempt is in the local history (valid, duplicate, invalid, not in list)", ["valid", "duplicate-window", "invalid-code", "not-in-list"].every(v => hist.indexOf(v) >= 0), JSON.stringify(hist));
  check("pending count is 1", (await page.textContent("#sb-pending-v")) === "1");
  for (let i = 2; i <= 30; i++) await page.evaluate(c => coaSubmit_(c, "handheld"), qr(i));
  await page.waitForTimeout(400);
  check("30 valid scans pending", (await page.textContent("#sb-pending-v")) === "30");
  // storage failure: the write is made to fail; the card must say NOT SAVED, never Saved
  await page.evaluate(() => { window.__run = CoaDb.run; CoaDb.run = (stores, mode, work) => mode === "readwrite" && stores.indexOf("transactions") >= 0 ? Promise.reject(new DOMException("Quota exceeded", "QuotaExceededError")) : window.__run(stores, mode, work); });
  await page.evaluate(() => coaSetStatus_("idle", "", ""));
  await typeCode(page, qr(5)); s = await state(page);
  check("storage failure offline: Scan NOT Saved with the paper procedure", s.s === "notsaved" && /NOT Saved/.test(s.title) && /Write down/.test(s.msg) && /No\. 5|5\b/.test(s.msg), JSON.stringify(s));
  await page.evaluate(() => { CoaDb.run = window.__run; });
  check("the failure is in the log; nothing extra was saved", (await page.textContent("#sb-pending-v")) === "30" && await page.evaluate(async () => (await CoaLocal.logEntries(50, ["storage"])).length >= 1));

  // ---------------- 3. synchronization engine (test adapter) ----------------
  console.log("3. Synchronization engine");
  await page.context().setOffline(false); batch.st.online = true;
  batch.st.rejectNos = new Set(["7"]); batch.st.errorNos = new Set(["8"]);
  await page.evaluate(() => coaSetStatus_("idle", COA_IDLE.title, COA_IDLE.msg));
  await page.waitForTimeout(300); await syncNow(page);
  const sum = await runTotals(page);
  let rows = await q(page);
  const by = st => rows.filter(x => x.state === st).length;
  check("batches of 25: 2 requests for 30 scans", batch.st.batches.length >= 2 && batch.st.batches[0].length === 25 && batch.st.batches[1].length === 5, JSON.stringify(batch.st.batches.map(b => b.length)));
  check("partial batch: 28 synced, 1 rejected, 1 failed (per transaction)", by("synced") === 28 && by("rejected") === 1 && by("failed") === 1, JSON.stringify({ synced: by("synced"), rejected: by("rejected"), failed: by("failed") }));
  check("run summary counts each outcome", sum.accepted === 28 && sum.rejected === 1 && sum.failed >= 1 && sum.sent >= 30, JSON.stringify(sum));
  check("the failed one has a retry time in the future (backoff)", rows.some(x => x.state === "failed" && x.next > Date.now() && x.attempts >= 1));
  check("sync log has a run row and per-transaction rows", await page.evaluate(async () => (await CoaLocal.logEntries(200, ["run"])).length >= 1 && (await CoaLocal.logEntries(200, ["tx"])).filter(e => e.outcome === "rejected").length === 1));
  const firstRun = await page.evaluate(async () => { const r = (await CoaLocal.logEntries(500, ["run"])).reverse().find(e => e.data.sent >= 25); coaSetStatus_("idle", COA_IDLE.title, COA_IDLE.msg); coaReportRun_(r.data); return r.data; });
  const rs = await state(page);
  check("door card reports a partial run as problems, per outcome (not full success)", /Problems/.test(rs.title) && /28 scans confirmed/.test(rs.msg) && /1 scan refused/.test(rs.msg) && /retries/.test(rs.msg), JSON.stringify([rs, firstRun]));
  const bo = await page.evaluate(() => [1, 2, 3, 10].map(n => CoaSync.backoffMs(n)));
  check("backoff grows (5 s, 10 s, 20 s ...) and stops at 15 min (±20%)", bo[0] >= 4000 && bo[0] <= 6000 && bo[1] >= 8000 && bo[2] >= 16000 && bo[3] <= 15 * 60000 * 1.2, JSON.stringify(bo));
  // automatic run does not resend the failed one before its time; a manual retry does
  const before = batch.st.received.length;
  await idle(page); await page.evaluate(() => CoaSync.run({})); await idle(page);
  check("automatic run waits for the retry time", batch.st.received.length === before);
  batch.st.errorNos = new Set();
  await idle(page); await page.evaluate(() => syncOfflineQueue({ manual: true })); await idle(page);
  rows = await q(page);
  check("manual Sync Now retries the failed one: now synced; the rejected one is not resent", rows.filter(x => x.state === "synced").length === 29 && rows.filter(x => x.state === "rejected").length === 1, JSON.stringify(rows.map(x => x.state)));
  // idempotency: the server records a batch but the answer is lost; the resend is recognized by Scan Key
  await typeCode(page, "1-AAAA");                                        // inside the window: local duplicate, so use the coordinator's retry path instead
  batch.st.loseAnswer = 1;
  await page.evaluate(async () => { await CoaLocal.retry([(await CoaLocal.queueRows(["rejected"]))[0].txId]); });
  batch.st.rejectNos = new Set();
  await syncNow(page);
  rows = await q(page);
  check("answer lost after the server recorded it: the scan stays failed (not marked synced)", rows.filter(x => x.state === "failed").length === 1, JSON.stringify(rows.filter(x => x.state !== "synced")));
  await syncNow(page);
  rows = await q(page);
  const uniq = new Set(batch.st.received.map(t => t.scanKey));
  check("resend answered 'duplicate' by Scan Key; the server holds each scan once", rows.filter(x => x.state === "duplicate").length === 1 && batch.st.records.size === uniq.size && batch.st.records.size === 30, JSON.stringify({ dup: rows.filter(x => x.state === "duplicate").length, records: batch.st.records.size, uniq: uniq.size }));
  // an answer that does not match the batch is not accepted
  const P2 = build({ participants: 3, training: "T-TEST-002" }); await loadPkg(JSON.stringify(P2.body));
  batch.st.online = false; await page.evaluate(c => coaSubmit_(c, "typed"), P2.codes[0].qr); await page.waitForTimeout(300); await idle(page);
  batch.st.online = true; batch.st.invalid = true;
  await syncNow(page);
  rows = (await q(page)).filter(x => x.t === "T-TEST-002");
  check("an answer for another batch is refused: the scan is not marked synced", rows.length === 1 && rows[0].state === "failed" && await page.evaluate(async () => (await CoaLocal.logEntries(50, ["error"])).some(e => e.outcome === "invalid-response")), JSON.stringify(rows));
  batch.st.invalid = false;
  await syncNow(page);
  check("after the server is fixed it is sent", (await q(page)).filter(x => x.t === "T-TEST-002").every(x => x.state === "synced" || x.state === "duplicate"), JSON.stringify((await q(page)).filter(x => x.t === "T-TEST-002")));
  // one run at a time across tabs
  const page2 = (await open(ctx)).page;
  batch.st.online = false;
  for (const c of P2.codes.slice(1)) await page.evaluate(x => coaSubmit_(x, "typed"), c.qr);
  await idle(page); batch.st.online = true;
  batch.st.delayMs = 600;
  const [a, b] = await Promise.all([page.evaluate(() => CoaSync.run({ manual: true })), page2.evaluate(() => CoaSync.run({ manual: true }))]);
  batch.st.delayMs = 0;
  check("two tabs: only one run at a time (Web Locks)", (a.busy ? 1 : 0) + (b.busy ? 1 : 0) === 1, JSON.stringify([a, b]));
  // a row left in 'sending' by a closed tab is released and sent
  await idle(page);
  const stale = await page.evaluate(async () => { const r = (await CoaLocal.queueRows(["synced"]))[0]; if (!r) return null; await CoaLocal.updateQueue(r.txId, { state: "sending", lastAttemptAt: Date.now() - 600000 }); return r.txId; });
  if (stale) { await syncNow(page); check("a stale 'sending' row is released and sent", (await q(page)).find(x => x.txId === stale).state !== "sending"); }
  check("no page errors (parts 2-3)", errors.length === 0, errors.join(" | "));

  // ---------------- 4. export and recovery ----------------
  console.log("4. Export and recovery");
  await page.context().setOffline(true); batch.st.online = false;
  const P3 = build({ participants: 5, training: "T-TEST-003" }); await loadPkg(JSON.stringify(P3.body));
  for (const c of P3.codes) await page.evaluate(x => coaSubmit_(x, "camera"), c.qr);
  await page.waitForTimeout(300);
  const ex = await page.evaluate(async () => { const n0 = (await CoaDb.getAll("transactions")).length, q0 = (await CoaLocal.counts()).unsent; const j = await CoaRecovery.exportFile("json", "unsent"); const c = await CoaRecovery.exportFile("csv", "unsent"); return { j: j.text, c: c.text, same: n0 === (await CoaDb.getAll("transactions")).length && q0 === (await CoaLocal.counts()).unsent && q0 > 0 }; });
  const ej = JSON.parse(ex.j), mine = ej.transactions.filter(t => t.trainingId === "T-TEST-003");
  check("JSON export: schema version, export time, IDs, original times, references, status", ej.schemaVersion === 1 && /[+-]\d\d:\d\d$/.test(ej.exportedAt) && mine.length === 5 && mine.every(t => /^[0-9a-f-]{36}$/.test(t.txId) && /[+-]\d\d:\d\d$/.test(t.capturedAt) && t.participantNo && t.deviceId && t.sync.state === "pending") && ej.transactions.every(t => ["pending", "sending", "failed", "rejected"].indexOf(t.sync.state) >= 0), JSON.stringify(ej).slice(0, 300));
  check("CSV export: header, a row per exported scan, no QR codes", ex.c.split("\r\n").filter(Boolean).length === ej.transactions.length + 1 && ex.c.split("T-TEST-003").length - 1 === 5 && /"ScanKey","DeviceId","TrainingId","ParticipantNo","ScannedAt"/.test(ex.c) && !P3.codes.some(c => ex.c.includes(c.qr)));
  check("export removes or changes nothing on the device", ex.same);
  const jf = path.join(tmp, "rec.json"); fs.writeFileSync(jf, ex.j);
  // another device (a new browser context) imports the file
  const ctx2 = await newCtx(); const p2 = (await open(ctx2)).page;
  await p2.evaluate(t => CoaLocal.loadPackageText(t), JSON.stringify(P3.body));
  await p2.context().setOffline(true);
  await p2.click("#manual-open-btn");
  check("offline import without authorization is not possible (no protected package)", !(await p2.isVisible("#offline-pass-box")));
  await p2.click("#offline-close"); await p2.context().setOffline(false);
  await p2.click("#manual-open-btn"); await p2.fill("#manual-pin", "1234"); await p2.click("#manual-unlock"); await p2.waitForTimeout(500);
  await p2.click("#cm-t-backup"); await p2.setInputFiles("#bk-file", jf); await p2.waitForTimeout(400);
  check("import preview: every unsent scan of the file can be added", new RegExp(ej.transactions.length + " scans can be added").test(await p2.textContent("#bk-preview")), await p2.textContent("#bk-preview"));
  batch.st.online = true;
  await p2.click("#bk-apply"); await p2.waitForTimeout(1200);
  const imp = await p2.evaluate(async () => (await CoaDb.getAll("transactions")).map(t => ({ id: t.txId, at: t.capturedAt, o: t.origin })));
  check("imported scans keep their transaction IDs and original times", imp.length === ej.transactions.length && imp.every(t => t.o === "import" && ej.transactions.some(x => x.txId === t.id && x.capturedAt === t.at)));
  await p2.setInputFiles("#bk-file", jf); await p2.waitForTimeout(400);
  check("the same file cannot be imported twice", /already imported/.test(await p2.textContent("#bk-preview")), await p2.textContent("#bk-preview"));
  await idle(p2);
  check("imported scans were sent by the second device", (await q(p2)).filter(x => x.t === "T-TEST-003").every(x => x.state === "synced"), JSON.stringify(await q(p2)));
  // the first device sends the same scans later: the server recognizes them (no double count)
  await page.context().setOffline(false);
  await syncNow(page);
  check("first device later sends the same scans: answered as already recorded (no double count)", (await q(page)).filter(x => x.t === "T-TEST-003").every(x => x.state === "duplicate"), JSON.stringify((await q(page)).filter(x => x.t === "T-TEST-003")));
  await ctx2.close();

  // ---------------- 5. protected (encrypted) package ----------------
  console.log("5. Protected package");
  const P4 = build({ participants: 4, training: "T-TEST-004" });
  const enc = JSON.stringify(encrypt(P4.body, "correct horse battery", 150000));
  const ctx3 = await newCtx(); let p3 = (await open(ctx3)).page;
  r = await p3.evaluate(t => CoaLocal.loadPackageText(t, "wrong").then(() => "ok", e => e.message), enc);
  check("wrong passphrase refused", /not correct/.test(r), r);
  r = await p3.evaluate(t => CoaLocal.loadPackageText(t, "correct horse battery").then(i => i.encrypted && !i.locked, e => e.message), enc);
  check("protected package loaded and unlocked", r === true, String(r));
  const stored = await p3.evaluate(async () => JSON.stringify(await CoaDb.getAll("packages")) + JSON.stringify(await CoaDb.getAll("participants")));
  check("no participant name or check value stored in clear", !P4.body.participants.some(x => stored.includes(x.name) || stored.includes(x.h)) && !stored.includes(P4.body.salt));
  await p3.reload(); await p3.waitForFunction(() => window.CoaLocal && CoaLocal.isReady());
  await p3.context().setOffline(true);
  await typeCode(p3, P4.codes[0].qr); s = await state(p3);
  check("after a reload the package is locked: scan refused with a clear message", s.s === "pkgissue", JSON.stringify(s));
  await p3.click("#manual-open-btn");
  check("offline: the passphrase box is offered", await p3.isVisible("#offline-pass-box"));
  await p3.fill("#offline-pass", "nope"); await p3.click("#offline-unlock"); await p3.waitForTimeout(1500);
  check("offline: a wrong passphrase does not unlock", /not correct/.test(await p3.textContent("#offline-pass-error")));
  await p3.fill("#offline-pass", "correct horse battery"); await p3.click("#offline-unlock"); await p3.waitForTimeout(1500);
  check("offline: the passphrase unlocks the package and opens Backup and Recovery", await p3.isVisible("#manual-step-backup"));
  await p3.evaluate(c => coaSubmit_(c, "typed"), P4.codes[1].qr); await p3.waitForTimeout(300);
  const [dl] = await Promise.all([p3.waitForEvent("download"), p3.click("#bk-json")]);
  check("authorized offline export works", JSON.parse(fs.readFileSync(await dl.path(), "utf8")).format === "coa-scanner-transactions");
  await p3.click("#manual-close");
  await typeCode(p3, P4.codes[0].qr); s = await state(p3);
  check("after unlocking, the scan is validated and saved", s.s === "saved", JSON.stringify(s));
  await ctx3.close();

  // ---------------- 6. file-exchange adapter ----------------
  console.log("6. File exchange adapter");
  const ctx4 = await newCtx(); const p4 = (await open(ctx4, { adapter: "file" })).page;
  await p4.evaluate(t => CoaLocal.loadPackageText(t), JSON.stringify(P3.body));
  const callsBefore = batch.st.received.length;
  await typeCode(p4, P3.codes[0].qr); s = await state(p4);
  check("file adapter: online scan is saved on the device, nothing sent", s.s === "saved" && batch.st.received.length === callsBefore && (await q(p4))[0].state === "pending", JSON.stringify(s));
  await ctx4.close();

  await ctx.close();
  await browser.close(); server.close();
  console.log("\n" + passed + " passed, " + failed + " failed");
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
