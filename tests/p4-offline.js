// Phase 4, part 2: offline scenario tests with a REAL service worker and a real disconnect.   node tests/p4-offline.js
// "Disconnect" = the local server drops every connection (srv.down) AND the browser is set offline. A "device restart" = the
// browser is closed and started again on the same profile folder (IndexedDB, Cache Storage and the service worker survive).
// SYNTHETIC DATA ONLY.
const { chromium } = require("playwright");
const fs = require("fs"), path = require("path");
const H = require("./p4-harness");
const { build } = require("../tools/make-test-package");
const C = H.makeChecker("p4-offline"), check = C.check;

(async () => {
  const srv = await H.startServer();
  const base = srv.origin, profile = H.tmpDir("p4o-profile-"), tmp = H.tmpDir("p4o-");
  const ARGS = ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"];
  const launch = () => chromium.launchPersistentContext(profile, { args: ARGS, viewport: { width: 1280, height: 800 }, permissions: ["camera"] });
  const swSrc = fs.readFileSync(path.join(H.ROOT, "sw.js"), "utf8");
  const required = JSON.parse(swSrc.match(/const COA_REQUIRED = (\[[\s\S]*?\]);/)[1]);
  const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  const P = build({ participants: 60, training: "T-OFFL-001", days: today, fixedCodes: { 1: "AAAA", 2: "BBBB" } });
  const qr = n => P.codes[n - 1].qr;
  const errors = [];
  const track = page => { page.on("pageerror", e => errors.push(String(e))); page.on("console", m => { if (m.type() === "error" && !/Failed to load resource|net::ERR|could not be written|Synchronization run failed/.test(m.text())) errors.push(m.text()); }); };
  const go = async (ctx) => { const p = await ctx.newPage(); track(p); await p.goto(base + "index.html"); await H.waitReady(p); return p; };
  const offline = async ctx => { srv.down = true; await ctx.setOffline(true); };
  const online = async ctx => { srv.down = false; await ctx.setOffline(false); };
  const names = ["Training Attendance Scanner"];

  // ---------- 1. prepare online ----------
  C.sec("1. Open online, install the application shell, download the seminar package");
  let ctx = await launch(), page = await go(ctx);
  await page.evaluate(() => navigator.serviceWorker.ready);
  const cached = await page.evaluate(async req => { for (let i = 0; i < 100; i++) { const keys = (await caches.keys()); const c = keys.length ? await caches.open(keys[0]) : null; const urls = c ? (await c.keys()).map(r => new URL(r.url).pathname) : []; const need = req.map(u => "/" + (u === "./" ? "" : u)); if (need.every(n => urls.includes(n) || (n === "/" && (urls.includes("/") || urls.includes("/index.html"))))) return { keys, n: urls.length, ok: true }; await new Promise(r => setTimeout(r, 100)); } return { ok: false, keys: await caches.keys() }; }, required);
  check("service worker installed and every REQUIRED file is in the cache (" + required.length + " files)", cached.ok, JSON.stringify(cached));
  await page.reload(); await H.waitReady(page);
  check("the page is controlled by the service worker", await page.evaluate(() => !!navigator.serviceWorker.controller));
  const manifest = await page.evaluate(async () => { const link = document.querySelector('link[rel="manifest"]'); const m = await (await fetch(link.href)).json(); const icons = await Promise.all(m.icons.map(i => fetch(new URL(i.src, link.href)).then(r => r.ok))); return { m, icons }; });
  check("installability criteria: manifest with name, standalone display, start URL, 192 and 512 icons (all reachable), service worker", !!manifest.m.name && manifest.m.display === "standalone" && !!manifest.m.start_url && manifest.m.icons.some(i => i.sizes === "192x192") && manifest.m.icons.some(i => i.sizes === "512x512") && manifest.icons.every(Boolean));
  C.note("browser install prompt", "Playwright cannot press 'Install'. Install on Chrome / Edge (desktop and Android) and Add to Home Screen on Safari iOS must be checked by hand: see SCANNER_TEST_REPORT.md section 7");
  const r = await H.loadPkg(page, P.body);
  check("seminar package downloaded and stored on the device (60 participants)", r.ok && r.i.participantCount === 60, JSON.stringify(r));
  check("persistent storage requested / usage readable", await page.evaluate(async () => { const i = await CoaDb.storageInfo(); return i.usage !== null && i.quota > 0; }));
  check("no page errors (prepare)", errors.length === 0, errors.join(" | "));

  // ---------- 2. disconnect, close, reopen ----------
  C.sec("2. Disconnect the internet, close and reopen the scanner");
  await offline(ctx); await page.close();
  page = await go(ctx);
  check("the application loads with no internet (from the service worker's copy)", (await page.title()).length > 0 && (await page.textContent("#st-title")).length > 0);
  check("the QR library (html5-qrcode) is available offline", await page.evaluate(() => typeof Html5Qrcode === "function"));
  check("the training package is still on the device", await page.evaluate(() => !!CoaLocal.packageInfo() && CoaLocal.packageInfo().participantCount === 60));
  check("camera starts offline (fake camera)", await page.evaluate(async () => { await startCamera(); await new Promise(r => setTimeout(r, 1200)); return /Scanning|Ready|Camera/i.test(document.getElementById("cam-status").textContent) && !/Unavailable/.test(document.getElementById("cam-status").textContent); }), await page.textContent("#cam-status"));

  // ---------- 3. scan offline ----------
  C.sec("3. Scan several participants offline; transactions are stored locally");
  for (let n = 1; n <= 8; n++) await page.evaluate(c => coaSubmit_(c, "handheld"), qr(n));
  await page.waitForTimeout(500);
  let cnt = await H.counts(page);
  check("8 scans stored as pending transactions", cnt.pending === 8 && cnt.unsent === 8, JSON.stringify(cnt));
  const txs = await page.evaluate(async () => (await CoaDb.getAll("transactions")).map(t => ({ id: t.txId, key: t.scanKey, no: t.participantNo, at: t.capturedAt, train: t.trainingId, v: t.validation })));
  check("each has a unique ID, the original time, the training and the validation result", new Set(txs.map(t => t.id)).size === 8 && txs.every(t => t.key === t.id && /^\d{4}-\d\d-\d\dT/.test(t.at) && t.train === "T-OFFL-001" && t.v === "valid"));
  check("the status bar shows the pending count", (await page.textContent("#sb-pending-v")) === "8");
  await page.reload(); await H.waitReady(page);
  cnt = await H.counts(page);
  check("browser refresh: the 8 pending transactions remain", cnt.pending === 8, JSON.stringify(cnt));
  check("browser refresh: the interface shows the pending count again", (await page.textContent("#sb-pending-v")) === "8");

  // ---------- 4. browser closure and device restart ----------
  C.sec("4. Browser closure and device restart");
  await page.evaluate(c => coaSubmit_(c, "handheld"), qr(9)); await page.waitForTimeout(300);
  await ctx.close();                                                       // the browser is closed (the operator closes it, or the battery dies)
  ctx = await launch(); srv.down = true; await ctx.setOffline(true);
  page = await go(ctx);
  cnt = await H.counts(page);
  check("after the browser was closed and started again (still offline): the scanner opens and 9 transactions are pending", cnt.pending === 9, JSON.stringify(cnt));
  check("the package and the device ID survived", await page.evaluate(() => !!CoaLocal.packageInfo() && /^[0-9a-f-]{36}$/.test(CoaLocal.deviceId())));
  await page.evaluate(c => coaSubmit_(c, "handheld"), qr(10)); await page.waitForTimeout(300);
  check("scanning works after the restart, and the new scan is pending too (10)", (await H.counts(page)).pending === 10);

  // ---------- 5. restore and synchronize ----------
  C.sec("5. Restore the connection and synchronize");
  await online(ctx);
  const before = srv.batch.st.records.size;
  const run1 = await H.syncNow(page);
  cnt = await H.counts(page);
  check("synchronization sent the 10 pending transactions", cnt.synced === 10 && cnt.unsent === 0, JSON.stringify(cnt));
  check("the backend received exactly 10 records, each once", srv.batch.st.records.size - before === 10, "records=" + srv.batch.st.records.size);
  const got = srv.batch.st.received.slice(-10);
  check("the backend's records carry the scan key, training, participant number and the ORIGINAL scan time", got.every(g => /^[0-9a-f-]{36}$/.test(g.scanKey) && g.trainingId === "T-OFFL-001" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}[+-]\d\d:\d\d$/.test(g.capturedAt)) && new Set(got.map(g => g.participantNo)).size === 10, JSON.stringify(got[0]));
  check("each batch record carries the QR text as the sync specification (section 5) says, so the backend can verify it", got.every(g => P.codes.some(c => c.qr === g.code)), JSON.stringify(got[0]));
  const stored = await page.evaluate(async () => (await CoaDb.getAll("transactions")).sort((a, b) => a.capturedAtMs - b.capturedAtMs).map(t => t.capturedAt));
  const sent = got.map(g => g.capturedAt).sort();
  check("the original times were not replaced by the sending time", JSON.stringify(stored.slice().sort()) === JSON.stringify(sent));
  // retry: make the device believe nothing was confirmed, then resend
  await page.evaluate(async () => { for (const q of await CoaLocal.queueRows(["synced"])) await CoaLocal.updateQueue(q.txId, { state: "pending", nextAttemptAt: 0 }); });
  await H.syncNow(page);
  check("retry of the same transactions: the backend answers 'already recorded'; still 10 records, no duplicates", srv.batch.st.records.size - before === 10 && (await H.counts(page)).duplicate === 10, JSON.stringify(await H.counts(page)));

  // ---------- 6. interrupted and partial synchronization ----------
  C.sec("6. Interrupted synchronization and partial failure");
  await offline(ctx);
  for (let n = 11; n <= 20; n++) await page.evaluate(c => coaSubmit_(c, "handheld"), qr(n));
  await page.waitForTimeout(400);
  await online(ctx);
  srv.batch.st.delayMs = 2500;
  await page.evaluate(() => { window.__run = CoaSync.run({ manual: true }); });                // start a run, then kill the page while it is in flight
  await page.waitForTimeout(500);
  await ctx.close(); srv.batch.st.delayMs = 0;                                                  // the server still finishes the batch; the page never hears the answer
  await new Promise(r => setTimeout(r, 3200));
  ctx = await launch(); page = await go(ctx);
  cnt = await H.counts(page);
  check("page closed in the middle of a run: nothing was lost; the 10 rows are still unconfirmed (left in the sending state)", cnt.unsent === 10 && cnt.sending === 10, JSON.stringify(cnt));
  check("the server had stored the batch although the page never got the answer", srv.batch.st.records.size - before === 20, "records=" + srv.batch.st.records.size);
  await page.evaluate(async () => { for (const q of await CoaLocal.queueRows(["sending"])) await CoaLocal.updateQueue(q.txId, { lastAttemptAt: 1 }); });   // as if 2 minutes had passed
  await H.syncNow(page);
  cnt = await H.counts(page);
  check("after the restart the interrupted rows are sent again and answered 'already recorded': no double count", cnt.unsent === 0 && srv.batch.st.records.size - before === 20, JSON.stringify(cnt) + " records=" + srv.batch.st.records.size);
  // partial failure: some rejected, some temporary errors
  await offline(ctx);
  for (let n = 21; n <= 30; n++) await page.evaluate(c => coaSubmit_(c, "handheld"), qr(n));
  await page.waitForTimeout(400);
  await online(ctx);
  srv.batch.st.rejectNos = new Set(["22"]); srv.batch.st.errorNos = new Set(["25", "26"]);
  await H.syncNow(page);
  cnt = await H.counts(page);
  check("partial failure: 7 of 10 confirmed, 1 rejected, 2 failed; nothing discarded", cnt.rejected === 1 && cnt.failed === 2 && cnt.discarded === 0 && srv.batch.st.records.size - before === 27, JSON.stringify(cnt) + " records=" + (srv.batch.st.records.size - before));
  check("a rejected transaction is kept (state rejected) and visible for review", cnt.rejected === 1 && cnt.discarded === 0, JSON.stringify(cnt));
  check("the failed ones keep a retry time (backoff) and are not lost", cnt.unsent === 2 && (await H.queueRows(page)).filter(x => x.state === "failed").length === 2);
  srv.batch.st.errorNos = new Set();
  await page.evaluate(async () => { for (const q of await CoaLocal.queueRows(["failed"])) await CoaLocal.updateQueue(q.txId, { nextAttemptAt: 0 }); });
  await H.syncNow(page);
  check("after the server recovers, the failed ones are sent; the rejected one is not resent", (await H.counts(page)).unsent === 0 && (await H.counts(page)).rejected === 1);

  // ---------- 7. application update with pending records ----------
  C.sec("7. Application update while records are pending");
  await offline(ctx);
  for (let n = 31; n <= 35; n++) await page.evaluate(c => coaSubmit_(c, "handheld"), qr(n));
  await page.waitForTimeout(300);
  const dbVer0 = await page.evaluate(async () => (await CoaDb.get()).version);
  await online(ctx);
  srv.batch.st.online = false;                                                                      // the batch server stays down: the update must not need it
  const origSw = swSrc, origDb = fs.readFileSync(path.join(H.ROOT, "js/db.js"), "utf8");
  srv.overrides["sw.js"] = origSw.replace('"coa-scanner-v6"', '"coa-scanner-v7"');
  srv.overrides["js/db.js"] = origDb.replace('im.createIndex("byContentHash", "contentHash", { unique: true });\n    }\n  ];', 'im.createIndex("byContentHash", "contentHash", { unique: true });\n    },\n    function v2(db) { db.createObjectStore("updateProbe", { keyPath: "id" }); }\n  ];');
  check("(test setup) the update overrides were applied to the server's copies", srv.overrides["sw.js"].includes("v7") && srv.overrides["js/db.js"].includes("updateProbe"));
  await page.evaluate(async () => { const reg = await navigator.serviceWorker.getRegistration(); await reg.update(); });
  await page.waitForTimeout(1500);
  await page.reload(); await page.waitForTimeout(800); await H.waitReady(page);
  const upd = await page.evaluate(async () => ({ keys: await caches.keys(), v: (await CoaDb.get()).version, stores: Array.from((await CoaDb.get()).objectStoreNames) }));
  check("the new application version is installed: old cache removed, new cache present", JSON.stringify(upd.keys) === JSON.stringify(["coa-scanner-v7"]), JSON.stringify(upd.keys));
  check("the database was upgraded (v" + dbVer0 + " -> v" + upd.v + ") and only added a store", upd.v === dbVer0 + 1 && upd.stores.includes("updateProbe") && upd.stores.includes("transactions"), JSON.stringify(upd));
  cnt = await H.counts(page);
  check("the 5 unsent records survived the update (waiting; the batch server was down)", cnt.unsent === 5, JSON.stringify(cnt));
  srv.batch.st.online = true; delete srv.overrides["sw.js"]; delete srv.overrides["js/db.js"];
  await H.syncNow(page);
  check("and are sent after the update", (await H.counts(page)).unsent === 0);
  check("no page errors (offline scenarios)", errors.length === 0, errors.join(" | "));

  // ---------- 8. storage failure ----------
  C.sec("8. Local storage write failure");
  await offline(ctx);
  const pendBefore = (await H.counts(page)).unsent, txBefore = await page.evaluate(async () => (await CoaDb.getAll("transactions")).length);
  await page.evaluate(() => { window.__origAdd = IDBObjectStore.prototype.add; IDBObjectStore.prototype.add = function () { if (this.name === "transactions") throw new DOMException("simulated quota", "QuotaExceededError"); return window.__origAdd.apply(this, arguments); }; });
  await page.evaluate(c => coaSubmit_(c, "handheld"), qr(40)); await page.waitForTimeout(400);
  let s = await H.state(page);
  check("write failure: the operator is told the scan was NOT saved (never 'saved')", s.s === "notsaved", JSON.stringify(s));
  await page.evaluate(() => { IDBObjectStore.prototype.add = window.__origAdd; });
  check("write failure: nothing partial was stored", (await H.counts(page)).unsent === pendBefore && (await page.evaluate(async () => (await CoaDb.getAll("transactions")).length)) === txBefore);
  check("write failure: it is recorded in the device log", await page.evaluate(async () => (await CoaLocal.logEntries(50, ["storage"])).length >= 1));
  await page.evaluate(c => coaSubmit_(c, "handheld"), qr(40)); await page.waitForTimeout(300);
  check("after the problem is gone the same participant can be scanned and saved", (await H.state(page)).s === "saved");
  errors.length = 0;                                   // the simulated write failure is reported by the app with console.error: expected here
  C.note("real quota exhaustion", "simulated by making IndexedDB writes throw QuotaExceededError; a genuinely full disk was not tested (see SCANNER_TEST_REPORT.md section 7)");
  await ctx.close();

  // ---------- 9. camera permission denial and camera switching ----------
  C.sec("9. Camera permission denial and camera switching");
  srv.down = false;
  const b2 = await chromium.launch({ args: ARGS.concat(["--use-fake-device-for-media-stream=device-count=3"]) });
  const c2 = await b2.newContext({ serviceWorkers: "block", permissions: ["camera"], viewport: { width: 1280, height: 800 } });
  const p2 = await c2.newPage(); track(p2); await p2.goto(base + "index.html"); await H.waitReady(p2);
  await p2.waitForTimeout(1500);
  const cams = await p2.evaluate(() => Array.from(document.getElementById("cam-select").options).map(o => o.textContent));
  C.note("cameras offered by the browser in this test", cams.length + " (" + cams.join(" | ") + ")");
  if (cams.length >= 2) {
    const before = await p2.evaluate(() => document.getElementById("cam-select").value);
    await p2.selectOption("#cam-select", { index: 1 }); await p2.waitForTimeout(1500);
    check("camera switching: another camera can be chosen and the preview restarts", (await p2.evaluate(() => document.getElementById("cam-select").value)) !== before && !/Unavailable/.test(await p2.textContent("#cam-status")), await p2.textContent("#cam-status"));
    await p2.selectOption("#cam-select", { index: 0 }); await p2.waitForTimeout(1200);
    check("camera switching: and switch back", !/Unavailable/.test(await p2.textContent("#cam-status")));
  } else C.note("camera switching", "NOT VERIFIED: the test browser offers one camera; switching needs a device with two cameras");
  await p2.evaluate(() => { navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException("denied", "NotAllowedError")); });
  await p2.evaluate(() => startCamera()); await p2.waitForTimeout(800);
  s = await H.state(p2);
  check("camera permission denied: a clear state is shown and the typed-code fallback remains", s.s === "camera" && /Camera Unavailable/.test(s.title) && await p2.isVisible("#code-form"), JSON.stringify(s));
  await p2.evaluate(() => { navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException("in use", "NotReadableError")); });
  await p2.evaluate(() => startCamera()); await p2.waitForTimeout(600);
  check("camera in use by another application: shown as camera unavailable", (await H.state(p2)).s === "camera");
  await b2.close();
  check("no page errors (camera)", errors.length === 0, errors.join(" | "));

  await srv.close();
  process.exit(C.finish() ? 0 : 1);
})().catch(e => { console.error(e); process.exit(2); });
