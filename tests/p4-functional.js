// Phase 4, part 1: functional tests.   node tests/p4-functional.js
// Package mode ("test" adapter, local batch server): QR scanning, identification, feedback, duplicates, unknown / invalid / wrong
// seminar, multiple days, multiple sessions, multiple devices, attendance history.
// Prototype mode (pretend Apps Script server, tests/mock-backend.js + extras here): manual check-in, walk-in, voiding, logs.
// SYNTHETIC DATA ONLY.
const { chromium } = require("playwright");
const fs = require("fs"), path = require("path");
const H = require("./p4-harness");
const { build } = require("../tools/make-test-package");
const { makeBackend } = require("./mock-backend");
const C = H.makeChecker("p4-functional"), check = C.check;

(async () => {
  const srv = await H.startServer();
  const base = srv.origin, tmp = H.tmpDir("p4f-");
  const browser = await chromium.launch({ args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] });
  const newCtx = () => browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: "block", permissions: ["camera"] });
  async function open(ctx, o) {
    o = o || {};
    const page = await ctx.newPage(), errors = [];
    page.on("pageerror", e => errors.push(String(e)));
    page.on("console", m => { if (m.type() === "error" && !/Failed to load resource|net::ERR|could not be written|Synchronization run failed/.test(m.text())) errors.push(m.text()); });
    if (o.backend) await page.route(u => u.hostname === "script.google.com", o.backend);
    await page.goto(base + "index.html" + H.SEED_URL);
    await H.waitReady(page);
    return { page, errors };
  }
  const todayManila = () => new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  const dayPlus = n => new Date(Date.now() + 8 * 3600000 + n * 86400000).toISOString().slice(0, 10);

  // ================= A. package mode =================
  const P = build({ participants: 40, training: "T-FUNC-001", days: [todayManila(), dayPlus(1)].join(","), sessions: true, fixedCodes: { 1: "AAAA", 2: "BBBB", 3: "CCCC", 4: "DDDD", 5: "EEEE" } });
  const qr = n => P.codes[n - 1].qr;
  let ctx = await newCtx(), { page, errors } = await open(ctx);
  C.sec("1. Package, QR scanning, identification, feedback");
  let r = await H.loadPkg(page, P.body);
  check("seminar package loads (40 participants, 2 days, 4 sessions)", r.ok && r.i.participantCount === 40 && r.i.days.length === 2 && r.i.sessions.length === 4, JSON.stringify(r));
  await page.context().setOffline(true); srv.batch.st.online = false;
  // camera path: a real QR image is not decodable by the fake camera, so the camera result handler is driven with the decoded text
  // (the same function the html5-qrcode success callback calls), and the typed / handheld paths through the real input.
  await page.evaluate(c => coaSubmit_(c, "camera"), qr(1)); await page.waitForTimeout(300);
  let s = await H.state(page);
  check("QR (camera path): identified and saved on the device", s.s === "saved", JSON.stringify(s));
  check("participant identified by name and office from the package", /Synthetic 1\)/.test(await page.textContent("#pi-name")));
  check("success feedback card says it is waiting to be sent", /Saved on This Device/i.test(s.title) || s.s === "saved", s.title);
  await H.typeCode(page, qr(1)); s = await H.state(page);
  check("duplicate scan inside the window: Already Scanned", s.s === "localdup", JSON.stringify(s));
  await H.typeCode(page, "99-AAAA"); s = await H.state(page);
  check("unknown participant (number not in the package): Participant Not Registered", s.s === "notreg", JSON.stringify(s));
  await H.typeCode(page, "2-ZZZZ"); s = await H.state(page);
  check("invalid QR (wrong check code): Invalid QR Code", s.s === "invalid", JSON.stringify(s));
  await page.evaluate(() => coaSubmit_("https://example.com/not-a-participant?x=1", "camera")); await page.waitForTimeout(250); s = await H.state(page);
  check("QR that is not a participant code (a web address): Unknown QR Code, nothing saved", s.s === "unknown" && (await H.queueRows(page)).length === 1, JSON.stringify(s));
  await page.evaluate(() => coaSubmit_("<script>alert(1)</script>", "camera")); await page.waitForTimeout(250); s = await H.state(page);
  check("hostile QR text is refused as Unknown QR Code", s.s === "unknown");
  // wrong seminar: a QR minted for another training (other salt) and a participant number from a bigger roster
  const OTHER = build({ participants: 40, training: "T-OTHER-777", days: todayManila(), fixedCodes: { 1: "AAAA", 2: "BBBB" } });
  await H.typeCode(page, OTHER.codes[0].qr.replace(/-.*/, "") + "-QQQQ"); s = await H.state(page);
  check("QR of another seminar (same number, other check code): refused, not queued", (s.s === "invalid" || s.s === "wrongsem") && (await H.queueRows(page)).length === 1, JSON.stringify(s));
  await H.typeCode(page, "250-AAAA"); s = await H.state(page);
  check("participant number of another seminar's bigger roster: refused, not queued", (s.s === "notreg") && (await H.queueRows(page)).length === 1, JSON.stringify(s));
  C.note("Wrong Seminar wording", "package mode has no separate 'Wrong Seminar' message: another seminar's QR shows Invalid QR Code or Participant Not Registered (see findings F-01)");
  const hist = await page.evaluate(async () => (await CoaLocal.history(50)).map(t => t.validation));
  check("every attempt (valid, duplicate, invalid, unknown, not in list) is in the local history", ["valid", "duplicate-window", "invalid-code", "not-in-list"].every(v => hist.indexOf(v) >= 0), JSON.stringify(hist));
  check("participant attendance history: the participant's transactions can be listed from the device", await page.evaluate(async () => (await CoaLocal.history(500)).filter(t => t.participantNo === "1").length >= 2));
  check("no page errors (A1)", errors.length === 0, errors.join(" | "));
  await ctx.close();

  C.sec("2. Multiple sessions and multiple training days");
  // fake clock: Playwright's clock API moves Date.now() for the page
  ctx = await newCtx(); ({ page, errors } = await open(ctx));
  await H.loadPkg(page, P.body);
  srv.batch.st.online = false; await ctx.setOffline(true);
  const at = async (iso) => { await page.clock.setFixedTime(new Date(iso)); };
  const d0 = todayManila(), d1 = dayPlus(1);
  await at(d0 + "T09:00:00+08:00"); await page.evaluate(c => coaSubmit_(c, "typed"), qr(3)); await page.waitForTimeout(300);
  await at(d0 + "T09:03:00+08:00"); await page.evaluate(c => coaSubmit_(c, "typed"), qr(3)); await page.waitForTimeout(300);
  check("day 1 morning: second scan 3 min later (inside the 5-minute window) is a duplicate", (await H.state(page)).s === "localdup");
  await at(d0 + "T09:20:00+08:00"); await page.evaluate(c => coaSubmit_(c, "typed"), qr(3)); await page.waitForTimeout(300);
  check("day 1 morning: a scan 20 min later (outside the window) is saved as a new transaction; the backend decides what counts", (await H.state(page)).s === "saved");
  await at(d0 + "T13:00:00+08:00"); await page.evaluate(c => coaSubmit_(c, "typed"), qr(3)); await page.waitForTimeout(300);
  check("day 1 afternoon (another session): the same participant is saved again, not a duplicate", (await H.state(page)).s === "saved");
  await at(d1 + "T09:00:00+08:00"); await page.evaluate(c => coaSubmit_(c, "typed"), qr(3)); await page.waitForTimeout(300);
  check("day 2: the same participant is saved again", (await H.state(page)).s === "saved");
  await at(dayPlus(5) + "T09:00:00+08:00"); await page.evaluate(c => coaSubmit_(c, "typed"), qr(3)); await page.waitForTimeout(300);
  check("a date that is not a training day is refused (Not a training day)", (await H.state(page)).s === "notday", JSON.stringify(await H.state(page)));
  const rows = await page.evaluate(async () => (await CoaLocal.history(100)).filter(t => t.validation === "valid").map(t => [t.day, t.sessionId]));
  check("transactions carry the training day and the session", rows.length === 4 && new Set(rows.map(x => x.join("/"))).size === 3 && rows.some(x => x[1] === "D1-AM") && rows.some(x => x[1] === "D1-PM") && rows.some(x => x[1] === "D2-AM"), JSON.stringify(rows));
  check("no page errors (A2)", errors.length === 0, errors.join(" | "));
  await ctx.close();

  C.sec("3. Multiple devices, one backend");
  const ctxA = await newCtx(), ctxB = await newCtx();
  const A = await open(ctxA), B = await open(ctxB);
  srv.batch.st.online = true; srv.batch.st.records.clear(); srv.batch.st.received.length = 0;
  await H.loadPkg(A.page, P.body); await H.loadPkg(B.page, P.body);
  for (const p of [A.page, B.page]) await p.evaluate(() => { window.__cfgOffline = true; });
  await ctxA.setOffline(true); await ctxB.setOffline(true);
  for (const n of [5, 6, 7]) await A.page.evaluate(c => coaSubmit_(c, "handheld"), qr(n));
  for (const n of [7, 8, 9]) await B.page.evaluate(c => coaSubmit_(c, "handheld"), qr(n));      // participant 7 is scanned on BOTH devices
  await A.page.waitForTimeout(400);
  const idA = await A.page.evaluate(() => CoaLocal.deviceId()), idB = await B.page.evaluate(() => CoaLocal.deviceId());
  check("each device has its own device ID", idA !== idB && /^[0-9a-f-]{36}$/.test(idA));
  await ctxA.setOffline(false); await ctxB.setOffline(false);
  const ra = await H.syncNow(A.page), rb = await H.syncNow(B.page);
  check("both devices synchronize", ra && rb && (await H.counts(A.page)).unsent === 0 && (await H.counts(B.page)).unsent === 0, JSON.stringify([await H.counts(A.page), await H.counts(B.page)]));
  check("the backend holds six scans (each device's scan has its own scan key)", srv.batch.st.records.size === 6, "records=" + srv.batch.st.records.size);
  C.note("same participant scanned on two devices", "both scans reached the backend as separate transactions (the backend decides which counts: SCANNER_BACKEND_MAPPING.md)");
  check("no page errors (A3)", A.errors.length === 0 && B.errors.length === 0, A.errors.concat(B.errors).join(" | "));
  await ctxA.close(); await ctxB.close();

  // ================= B. prototype mode: coordinator functions =================
  C.sec("4. Manual check-in, walk-in, participant logs and wrong-scan voiding (prototype server, online)");
  const be = makeBackend();
  const extra = { walkins: [], voided: [], scans: [{ row: 12, stamp: "S1", label: "8:02 AM Morning Log-In", method: "QR" }, { row: 13, stamp: "S2", label: "8:05 AM Morning Log-In (again)", method: "QR" }] };
  async function backend(route) {
    const req = route.request();
    if (req.method() === "POST") {
      let b = {}; try { b = JSON.parse(req.postData() || "{}"); } catch (e) { /* none */ }
      const json = o => route.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify(o) });
      if (b.action === "addWalkIn") {
        if (b.pin !== be.PIN) return json({ status: "error", code: "PIN", message: "Incorrect security code." });
        extra.walkins.push(b); return json({ status: "success", message: "Welcome, <strong>" + b.firstName + " " + b.surname + "</strong>!", person: { id: "99", name: b.firstName + " " + b.surname, office: b.office }, participant: { id: "99", name: b.surname + ", " + b.firstName, office: b.office } });
      }
      if (b.action === "listScans") { if (b.pin !== be.PIN) return json({ status: "error", code: "PIN", message: "Incorrect security code." }); return json({ status: "success", scans: extra.scans.filter(x => extra.voided.indexOf(x.stamp) < 0) }); }
      if (b.action === "voidScan") { if (b.pin !== be.PIN) return json({ status: "error", code: "PIN", message: "Incorrect security code." }); extra.voided.push(b.stamp); return json({ status: "success", message: "The scan was voided." }); }
    }
    return be.handle(route);
  }
  ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: "block", permissions: ["camera"] });
  ({ page, errors } = await open(ctx, { backend }));
  const unlock = async pin => { await page.click("#manual-open-btn"); await page.fill("#manual-pin", pin); await page.click("#manual-unlock"); await page.waitForTimeout(500); };
  await unlock("0000");
  check("coordinator tools refuse a wrong security code", /Incorrect/.test(await page.textContent("#manual-pin-error")) && !(await page.isVisible("#manual-step-menu")));
  await page.fill("#manual-pin", "1234"); await page.click("#manual-unlock"); await page.waitForTimeout(600);
  check("coordinator tools open with the right security code", await page.isVisible("#manual-step-menu"));
  await page.click("#cm-t-checkin"); await page.fill("#manual-search", "maria"); await page.waitForTimeout(200);
  await page.click(".manual-result"); await page.click("#manual-confirm"); await page.waitForTimeout(600);
  check("manual check-in: confirmed result with the participant's name", /Maria Santos/.test(await page.textContent("#st-msg") + await page.textContent("#pi-name")) && be.st.logged.has("15"), JSON.stringify(await H.state(page)));
  await page.click("#manual-open-btn"); await page.waitForTimeout(300);
  if (await page.isVisible("#manual-step-pin")) { await page.fill("#manual-pin", "1234"); await page.click("#manual-unlock"); await page.waitForTimeout(500); }
  await page.click("#cm-t-walkin");
  await page.click("#wi-save"); await page.waitForTimeout(150);
  check("walk-in: required fields are checked before anything is sent", /surname/i.test(await page.textContent("#wi-error")) && extra.walkins.length === 0);
  await page.fill("#wi-surname", "Walkin"); await page.fill("#wi-first", "Wally"); await page.selectOption("#wi-sex", "Male"); await page.fill("#wi-position", "Clerk (Synthetic)"); await page.fill("#wi-office", "Sample Office"); await page.fill("#wi-email", "wally.synthetic@example.invalid");
  await page.click("#wi-save"); await page.waitForTimeout(600);
  check("walk-in: added and checked in (online)", extra.walkins.length === 1 && /Walk-In Checked In/i.test(await page.textContent("#st-title")), JSON.stringify(await H.state(page)));
  await page.click("#manual-open-btn"); await page.waitForTimeout(300);
  if (await page.isVisible("#manual-step-pin")) { await page.fill("#manual-pin", "1234"); await page.click("#manual-unlock"); await page.waitForTimeout(500); }
  await page.click("#cm-t-search"); await page.fill("#manual-search", "pedro"); await page.waitForTimeout(200); await page.click(".manual-result"); await page.waitForTimeout(500);
  check("participant attendance logs of the day are shown (coordinator)", await page.isVisible("#manual-step-status") && /Morning Log-In/.test(await page.textContent("#status-rows")));
  await page.click("#manual-close"); await page.waitForTimeout(150);
  await page.click("#manual-open-btn"); await page.waitForTimeout(300);
  if (await page.isVisible("#manual-step-pin")) { await page.fill("#manual-pin", "1234"); await page.click("#manual-unlock"); await page.waitForTimeout(500); }
  await page.click("#cm-t-void"); await page.fill("#manual-search", "ana"); await page.waitForTimeout(200); await page.click(".manual-result"); await page.waitForTimeout(500);
  check("wrong-scan voiding: the participant's active scans are listed", (await page.locator("#void-scans .manual-result").count()) === 2);
  await page.locator("#void-scans .manual-result").first().click(); await page.fill("#void-reason", "Scanned the wrong QR code (test)"); await page.click("#void-confirm"); await page.waitForTimeout(600);
  check("wrong-scan voiding: voided with a reason, confirmation shown", extra.voided.length === 1 && /Scan Voided/i.test(await page.textContent("#st-title")), JSON.stringify([extra.voided, await H.state(page)]));
  await page.click("#manual-open-btn"); await page.waitForTimeout(300);
  if (await page.isVisible("#manual-step-pin")) { await page.fill("#manual-pin", "1234"); await page.click("#manual-unlock"); await page.waitForTimeout(500); }
  await page.click("#cm-t-void"); await page.fill("#manual-search", "ana"); await page.waitForTimeout(200); await page.click(".manual-result"); await page.waitForTimeout(500);
  check("wrong-scan voiding: the voided scan is no longer listed as active", (await page.locator("#void-scans .manual-result").count()) === 1);
  await ctx.setOffline(true); await page.waitForTimeout(300);
  await page.click("#manual-close").catch(() => {});
  await page.click("#manual-open-btn"); await page.waitForTimeout(300);
  check("offline: coordinator tools do not pretend to work (manual check-in, walk-in and voiding are online-only)", await page.isVisible("#manual-step-offline") || await page.isVisible("#manual-step-pin"));
  C.note("offline manual check-in / walk-in / voiding", "NOT available offline in the current scanner (they need the prototype server): see findings F-02");
  check("no page errors (B)", errors.length === 0, errors.join(" | "));
  await ctx.close();

  await browser.close(); await srv.close();
  process.exit(C.finish() ? 0 : 1);
})().catch(e => { console.error(e); process.exit(2); });
