// Phase 4, part 4: performance, memory and camera stability.   node tests/p4-performance.js
// Numbers are from headless Chromium in a cloud container (no GPU, no phone): they show trends and limits, not what a field device
// will do. A second set is taken with the CPU slowed 4x (Chrome DevTools throttling, a rough stand-in for a mid-range phone).
// TARGETS below are PROPOSED by the tester for the owners' review; they are not approved requirements.
// SYNTHETIC DATA ONLY.
const { chromium } = require("playwright");
const fs = require("fs"), path = require("path"), cp = require("child_process");
const H = require("./p4-harness");
const { build } = require("../tools/make-test-package");
const C = H.makeChecker("p4-performance"), check = C.check;
const T = { scanP95Ms: 300, scanP95SlowMs: 1000, readyWarmMs: 3000, load5000Ms: 10000, heapGrowthMb: 100, sync1000Sec: 60, cameraHoldSec: 60 };
const pct = (a, p) => { const s = a.slice().sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(s.length * p))]; };
const med = a => pct(a, 0.5), r1 = x => Math.round(x * 10) / 10;

(async () => {
  const srv = await H.startServer();
  const base = srv.origin, tmp = H.tmpDir("p4p-");
  const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  const ARGS = ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--enable-precise-memory-info"];
  const browser = await chromium.launch({ args: ARGS });
  const errors = [];
  const newCtx = () => browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: "block", permissions: ["camera"] });
  async function open(ctx, url) {
    const page = await ctx.newPage();
    page.on("pageerror", e => errors.push(String(e)));
    page.on("console", m => { if (m.type() === "error" && !/Failed to load resource|net::ERR|could not be written|Synchronization run failed/.test(m.text())) errors.push(m.text()); });
    await page.goto(base + (url || "index.html"));
    await H.waitReady(page);
    return page;
  }
  const heap = async page => { const c = await page.context().newCDPSession(page); await c.send("Performance.enable"); const m = (await c.send("Performance.getMetrics")).metrics; await c.detach(); return Math.round(m.find(x => x.name === "JSHeapUsedSize").value / 1048576 * 10) / 10; };
  const throttle = async (page, rate) => { const c = await page.context().newCDPSession(page); await c.send("Emulation.setCPUThrottlingRate", { rate }); return c; };

  // ---------- 1. application loading time ----------
  C.sec("1. Application loading time");
  const small = build({ participants: 60, training: "T-PERF-S", days: today });
  let ctx = await newCtx(), page = await open(ctx);
  await H.loadPkg(page, small.body);
  const loads = [];
  for (let i = 0; i < 5; i++) {
    const t0 = Date.now(); await page.reload(); await H.waitReady(page);
    loads.push(await page.evaluate(() => { const n = performance.getEntriesByType("navigation")[0]; return { dcl: n.domContentLoadedEventEnd, load: n.loadEventEnd }; }));
    loads[i].ready = Date.now() - t0;
  }
  C.note("warm load (page + scripts from the local server, 60-participant package)", "median DOMContentLoaded " + r1(med(loads.map(l => l.dcl))) + " ms, load " + r1(med(loads.map(l => l.load))) + " ms, scanner ready " + med(loads.map(l => l.ready)) + " ms");
  check("scanner ready within " + T.readyWarmMs + " ms (warm, small package)", med(loads.map(l => l.ready)) < T.readyWarmMs, med(loads.map(l => l.ready)) + " ms");
  const sizes = fs.readdirSync(path.join(H.ROOT, "js")).map(f => fs.statSync(path.join(H.ROOT, "js", f)).size).reduce((a, b) => a + b, 0) + fs.statSync(path.join(H.ROOT, "index.html")).size + fs.statSync(path.join(H.ROOT, "css/style.css")).size;
  C.note("size of the application code (html, css, js; not the QR library or pictures)", Math.round(sizes / 1024) + " KB");
  await ctx.close();

  // ---------- 2. large roster ----------
  C.sec("2. Large participant roster (5,000 = the scanner's own limit)");
  const big = build({ participants: 5000, training: "T-PERF-B", days: today });
  const bigText = JSON.stringify(big.body);
  C.note("package file size, 5,000 participants", Math.round(bigText.length / 1024) + " KB (plain)");
  ctx = await newCtx(); page = await open(ctx);
  let t0 = Date.now(); const lr = await H.loadPkg(page, bigText); const loadMs = Date.now() - t0;
  check("5,000-participant package loads", lr.ok && lr.i.participantCount === 5000, JSON.stringify(lr).slice(0, 200));
  C.note("time to validate and store 5,000 participants", loadMs + " ms");
  check("5,000-participant package stored in under " + T.load5000Ms + " ms", loadMs < T.load5000Ms, loadMs + " ms");
  t0 = Date.now(); await page.reload(); await H.waitReady(page); const readyBig = Date.now() - t0;
  C.note("scanner ready after a reload with 5,000 participants on the device", readyBig + " ms");
  check("scanner ready within " + T.readyWarmMs + " ms with 5,000 participants on the device", readyBig < T.readyWarmMs, readyBig + " ms");
  const over = JSON.parse(bigText); over.participants.push({ n: "5001", name: "Over Limit", office: "X", h: "a".repeat(64) });
  const ro = await H.loadPkg(page, JSON.stringify(over));
  check("a package with 5,001 participants is refused (limit enforced)", !ro.ok && /too long/.test(ro.e), JSON.stringify(ro).slice(0, 160));
  await H.loadPkg(page, bigText);

  // ---------- 3. scan response time and repeated scanning ----------
  C.sec("3. QR scan response time and repeated scanning (5,000-participant roster, offline)");
  await ctx.setOffline(true); srv.down = true;
  const qr = n => big.codes[n - 1].qr;
  const timeScan = async (n) => page.evaluate(async c => { const t = performance.now(); await coaSubmit_(c, "handheld"); return performance.now() - t; }, qr(n));
  const heap0 = await heap(page);
  // (a) CPU slowed 4x, fresh device (a rough stand-in for a mid-range phone)
  const cdp = await throttle(page, 4);
  const slow = []; for (let i = 1; i <= 100; i++) slow.push(await timeScan(i));
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  C.note("scan handling with the CPU slowed 4x (first 100 scans), median / p95 / max", r1(med(slow)) + " / " + r1(pct(slow, 0.95)) + " / " + r1(Math.max(...slow)) + " ms");
  check("scan handling p95 below " + T.scanP95SlowMs + " ms with a 4x slower CPU (first 100 scans)", pct(slow, 0.95) < T.scanP95SlowMs, "p95 " + r1(pct(slow, 0.95)) + " ms");
  // (b) normal CPU, scans accumulate as pending
  const buckets = [], all = [];
  for (let b = 0; b < 4; b++) { const times = []; for (let i = 1; i <= 250; i++) times.push(await timeScan(100 + b * 250 + i)); buckets.push(times); all.push(...times); }
  const bs = buckets.map(b => r1(med(b)) + "/" + r1(pct(b, 0.95)));
  C.note("scan handling time per 250 scans (median/p95 ms), pending 100-350, 350-600, 600-850, 850-1,100", bs.join("  "));
  check("scan handling time p95 below " + T.scanP95Ms + " ms for the first 350 pending scans (a normal day for one device)", pct(buckets[0], 0.95) < T.scanP95Ms, "p95 " + r1(pct(buckets[0], 0.95)) + " ms");
  const firstMed = med(buckets[0]), lastMed = med(buckets[3]);
  C.known("F-10", "scan handling does not slow down as the pending list grows (median at 850-1,100 pending within 3x of the median at 100-350)", lastMed < 3 * Math.max(firstMed, 5), "median " + r1(firstMed) + " ms at 100-350 pending, " + r1(lastMed) + " ms at 850-1,100 pending");
  C.known("F-10", "scan handling p95 below " + T.scanP95Ms + " ms with 850-1,100 pending", pct(buckets[3], 0.95) < T.scanP95Ms, "p95 " + r1(pct(buckets[3], 0.95)) + " ms");
  const cnt = await H.counts(page);
  check("1,100 transactions are stored and none was lost (waiting; automatic retries may mark them failed while the server is unreachable)", cnt.unsent === 1100, JSON.stringify(cnt));
  await timeScan(1500); const dup = await timeScan(1500); const st = await H.state(page);
  check("duplicate detection still answers with 1,100 stored transactions", st.s === "localdup", JSON.stringify(st) + " " + r1(dup) + " ms");

  // ---------- 4. local database ----------
  C.sec("4. Local database operations with about 1,100 transactions");
  const dbt = await page.evaluate(async () => {
    const time = async (f) => { const t = performance.now(); const r = await f(); return [Math.round((performance.now() - t) * 10) / 10, r]; };
    const out = {};
    out.counts = (await time(() => CoaLocal.counts()))[0];
    out.history500 = (await time(() => CoaLocal.history(500)))[0];
    out.queueRows = (await time(() => CoaLocal.queueRows()))[0];
    out.mirror = (await time(() => CoaLocal.refreshMirror()))[0];
    out.exportJson = (await time(() => CoaRecovery.buildJson("all")))[0];
    out.exportCsv = (await time(() => CoaRecovery.buildCsv("all")))[0];
    const est = await CoaDb.storageInfo(); out.usageMb = est.usage ? Math.round(est.usage / 104857.6) / 10 : null;
    return out;
  });
  C.note("operation times (ms)", JSON.stringify(dbt));
  check("pending count, history (500 rows) and queue read each under 500 ms", dbt.counts < 500 && dbt.history500 < 500 && dbt.queueRows < 500, JSON.stringify(dbt));
  check("JSON and CSV exports of 1,100 transactions each under 3 s", dbt.exportJson < 3000 && dbt.exportCsv < 3000, JSON.stringify(dbt));
  C.note("browser storage used by this origin (5,000-participant roster + 1,100 transactions)", dbt.usageMb + " MB");
  const heap1 = await heap(page);
  C.note("JavaScript heap, before / after 1,100 scans", heap0 + " MB / " + heap1 + " MB");
  check("JavaScript heap grew by less than " + T.heapGrowthMb + " MB over 1,100 scans", heap1 - heap0 < T.heapGrowthMb, (heap1 - heap0) + " MB");
  // the interface with a long pending list
  await page.click("#manual-open-btn").catch(() => {});
  check("the status bar shows the right pending count with 1,100+ pending", (await page.textContent("#sb-pending-v")) === "1101", await page.textContent("#sb-pending-v"));
  await page.click("#manual-close").catch(() => {});

  // ---------- 5. synchronization batch size ----------
  C.sec("5. Synchronization batch size (400 transactions, 40 ms simulated server delay per request)");
  const syncRuns = {};
  for (const bsz of [10, 25, 100]) {
    srv.batchSize = bsz; srv.batch.st.records.clear(); srv.batch.st.received.length = 0; srv.batch.st.batches.length = 0; srv.batch.st.delayMs = 40; srv.down = false;
    const c2 = await newCtx(); const p2 = await open(c2);
    const small2 = build({ participants: 400, training: "T-PERF-" + bsz, days: today });
    await H.loadPkg(p2, small2.body);
    await c2.setOffline(true);
    await p2.evaluate(async codes => { for (const c of codes) await CoaLocal.recordScan({ code: c, method: "handheld", mode: "normal", station: "", claim: false }); }, small2.codes.map(c => c.qr));
    await c2.setOffline(false);
    const pend = (await H.counts(p2)).unsent;
    const t = Date.now(); await H.syncNow(p2); const ms = Date.now() - t;
    const done = await H.counts(p2);
    syncRuns[bsz] = { pend, ms, requests: srv.batch.st.batches.length, ok: done.unsent === 0 && srv.batch.st.records.size === 400 };
    await c2.close();
  }
  C.note("synchronization of 400 transactions by batch size", JSON.stringify(syncRuns));
  check("400 transactions reach the backend exactly once for every batch size tested", Object.values(syncRuns).every(x => x.pend === 400 && x.ok), JSON.stringify(syncRuns));
  check("larger batches need fewer requests (10 > 25 > 100)", syncRuns[10].requests > syncRuns[25].requests && syncRuns[25].requests > syncRuns[100].requests, JSON.stringify(Object.values(syncRuns).map(x => x.requests)));
  check("400 transactions synchronized in under " + T.sync1000Sec + " s at the configured batch size of 25", syncRuns[25].ms / 1000 < T.sync1000Sec, syncRuns[25].ms + " ms");
  srv.batch.st.delayMs = 0; srv.batchSize = 25;

  // ---------- 6. memory after synchronization ----------
  C.sec("6. Memory after synchronization (the 1,100-transaction page)");
  srv.down = false; await ctx.setOffline(false); srv.batch.st.records.clear();
  await H.syncNow(page);
  const afterSync = await H.counts(page);
  const heap2 = await heap(page);
  C.note("JavaScript heap after the 1,100 transactions were synchronized", heap2 + " MB (before sync " + heap1 + " MB)");
  check("all 1,100 transactions were synchronized", afterSync.unsent === 0 && afterSync.synced + afterSync.duplicate >= 1101, JSON.stringify(afterSync));
  check("no page errors (performance)", errors.length === 0, errors.join(" | "));
  await ctx.close();

  // ---------- 7. camera: a real QR decode, then stability ----------
  C.sec("7. Camera: real QR decode through the camera path, and stability");
  const video = path.join(tmp, "qr.y4m");
  let haveVideo = true;
  try { cp.execFileSync("python3", [path.join(H.ROOT, "tools/make-qr-video.py"), "7-ABCD", video], { stdio: "pipe" }); } catch (e) { haveVideo = false; C.note("camera QR decode", "NOT RUN: tools/make-qr-video.py needs the Python packages qrcode and Pillow and ffmpeg: " + String(e.stderr || e.message).slice(0, 120)); }
  if (haveVideo) {
    const cb = await chromium.launch({ args: ARGS.concat(["--use-file-for-fake-video-capture=" + video]) });
    const c3 = await cb.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: "block", permissions: ["camera"] });
    srv.down = false;
    const p3 = await c3.newPage(); p3.on("pageerror", e => errors.push(String(e)));
    await p3.goto(base + "index.html"); await H.waitReady(p3);
    const P7 = build({ participants: 20, training: "T-CAM-001", days: today, fixedCodes: { 7: "ABCD" } });
    await H.loadPkg(p3, P7.body);
    await c3.setOffline(true);
    t0 = Date.now();
    await p3.evaluate(() => startCamera());
    let s = { s: "" }; for (let i = 0; i < 60 && s.s !== "saved"; i++) { await p3.waitForTimeout(250); s = await H.state(p3); }
    const decodeMs = Date.now() - t0;
    check("a real QR code shown to the (fake) camera is decoded and saved as participant 7 (phone layout 390x844)", s.s === "saved" && (await p3.evaluate(async () => (await CoaLocal.history(5)).some(t => t.participantNo === "7" && t.validation === "valid" && t.method === "camera"))), JSON.stringify(s));
    C.note("time from camera start to the scan being saved (includes camera start-up)", decodeMs + " ms");
    // stability: keep the camera on and watch it
    const h0 = await heap(p3);
    const samples = [];
    for (let i = 0; i <= 4; i++) {
      samples.push(await p3.evaluate(() => { const v = document.querySelector("#reader video, video"); return v ? { t: Math.round(v.currentTime * 10) / 10, rs: v.readyState, paused: v.paused, w: v.videoWidth } : null; }));
      if (i < 4) await p3.waitForTimeout(T.cameraHoldSec * 1000 / 4);
    }
    const progressing = samples.every((x, i) => x && x.rs >= 2 && !x.paused && (i === 0 || x.t > samples[i - 1].t));
    check("camera stable for " + T.cameraHoldSec + " s: video keeps advancing, never paused or lost", progressing, JSON.stringify(samples));
    check("camera still reported as running after " + T.cameraHoldSec + " s", !/Unavailable|Stopped|Error/i.test(await p3.textContent("#cam-status")), await p3.textContent("#cam-status"));
    const h1 = await heap(p3);
    C.note("heap while the camera ran for " + T.cameraHoldSec + " s", h0 + " MB -> " + h1 + " MB");
    check("heap grew by less than 30 MB during the camera hold", h1 - h0 < 30, (h1 - h0) + " MB");
    const rowsAll = await p3.evaluate(async () => (await CoaDb.getAll("transactions")).map(t => t.validation));
    const validN = rowsAll.filter(v => v === "valid").length, dupN = rowsAll.filter(v => v === "duplicate-window").length;
    check("a QR code kept in front of the camera for " + T.cameraHoldSec + " s is counted once (1 valid, " + validN + " found)", validN === 1, JSON.stringify(rowsAll.slice(0, 5)));
    C.known("F-13", "a QR code kept in front of the camera does not fill the history (" + dupN + " duplicate rows in " + T.cameraHoldSec + " s, one every 3 s)", dupN <= 3, dupN + " duplicate history rows; none is queued or sent");
    // the same QR, the same camera picture, every supported screen size
    const vps = { "phone small 320x640": [320, 640], "phone 390x844": [390, 844], "tablet portrait 768x1024": [768, 1024], "tablet landscape 1024x768": [1024, 768], "laptop 1280x720": [1280, 720], "desktop 1440x900": [1440, 900] };
    const matrix = {};
    for (const k of Object.keys(vps)) {
      const cx = await cb.newContext({ viewport: { width: vps[k][0], height: vps[k][1] }, serviceWorkers: "block", permissions: ["camera"] });
      const px = await cx.newPage(); await px.goto(base + "index.html"); await H.waitReady(px);
      await px.evaluate(() => { window.__c = { ok: 0, err: 0 }; const o = Html5Qrcode.prototype.start; Html5Qrcode.prototype.start = function (a, cfg, ok, er) { return o.call(this, a, cfg, (t, x) => { window.__c.ok++; return ok(t, x); }, (m, x) => { window.__c.err++; return er && er(m, x); }); }; });
      await px.evaluate(() => startCamera()); await px.waitForTimeout(5000);
      const r = await px.evaluate(() => { const v = document.querySelector("#reader video").getBoundingClientRect(); return { box: Math.round(v.width) + "x" + Math.round(v.height), decoded: window.__c.ok > 0, frames: window.__c.ok + window.__c.err }; });
      matrix[k] = r; await cx.close();
    }
    C.note("camera decode by screen size (QR visible in the middle of a 640x480 camera picture)", JSON.stringify(matrix));
    for (const k of Object.keys(matrix)) C.known("F-12", "camera decodes a QR code held in front of the camera: " + k + " (preview box " + matrix[k].box + ")", matrix[k].decoded, "0 of " + matrix[k].frames + " camera frames decoded, although the QR code is plainly visible in the preview");
    check("no page errors (camera)", errors.length === 0, errors.join(" | "));
    await cb.close();
  }

  await browser.close(); await srv.close();
  process.exit(C.finish() ? 0 : 1);
})().catch(e => { console.error(e); process.exit(2); });
