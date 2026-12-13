// Interface smoke test: node tests/ui-smoke.js [--shots <folder>]
// Serves the scanner on localhost, pretends to be the training server (tests/mock-backend.js, synthetic data only),
// drives Chromium with a fake camera, and checks the feedback states, the synchronization flow and the layout.
const { chromium } = require("playwright");
const http = require("http"), fs = require("fs"), path = require("path");
const { makeBackend } = require("./mock-backend");

const ROOT = path.join(__dirname, "..");
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".mp3": "audio/mpeg", ".wav": "audio/wav", ".webmanifest": "application/manifest+json", ".webp": "image/webp" };
const shotsDir = process.argv.indexOf("--shots") > 0 ? process.argv[process.argv.indexOf("--shots") + 1] : "";
if (shotsDir) fs.mkdirSync(shotsDir, { recursive: true });

let failed = 0, passed = 0;
function check(name, ok, extra) { if (ok) { passed++; console.log("  ok   " + name); } else { failed++; console.log("  FAIL " + name + (extra ? "  -> " + extra : "")); } }

(async () => {
  const server = http.createServer((req, res) => {
    let p = decodeURIComponent(req.url.split("?")[0]); if (p.endsWith("/")) p += "index.html";
    const f = path.join(ROOT, p);
    if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end("no"); }
    res.writeHead(200, { "content-type": MIME[path.extname(f)] || "application/octet-stream" }); fs.createReadStream(f).pipe(res);
  }).listen(0);
  const base = "http://localhost:" + server.address().port + "/";
  const browser = await chromium.launch({ args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required"] });
  const be = makeBackend();

  async function open(vp, opts) {
    opts = opts || {};
    const ctx = await browser.newContext({ viewport: vp, deviceScaleFactor: opts.dpr || 1, permissions: opts.noCamera ? [] : ["camera"], serviceWorkers: "block", hasTouch: !!opts.touch, isMobile: !!opts.mobile, colorScheme: "light" });
    const page = await ctx.newPage();
    const errors = []; page.on("pageerror", e => errors.push(String(e))); page.on("console", m => { if (m.type() === "error" && !/Failed to load resource|net::ERR|Failed to sync offline queue/.test(m.text())) errors.push(m.text()); });
    await page.route(u => u.hostname === "script.google.com", be.handle);
    await page.goto(base + "index.html?scriptUrl=" + encodeURIComponent("https://script.google.com/macros/s/TESTDEPLOYMENT/exec"));
    await page.waitForSelector("#event-title");
    await page.waitForFunction(() => !/^Loading/.test(document.getElementById("event-title").textContent), null, { timeout: 8000 });
    return { ctx, page, errors };
  }
  const shot = async (page, name, o) => { if (shotsDir) await page.screenshot(Object.assign({ path: path.join(shotsDir, name + ".png") }, o || {})); };
  const state = page => page.evaluate(() => ({ s: document.getElementById("scan-status").getAttribute("data-state"), cls: document.getElementById("scan-status").className, title: document.getElementById("st-title").textContent, badge: document.getElementById("st-badge").textContent, msg: document.getElementById("st-msg").textContent }));
  const typeCode = async (page, code) => { await page.fill("#code-input", code); await page.click("#code-submit"); await page.waitForTimeout(500); };

  // ---------------- desktop ----------------
  console.log("Desktop 1440x900");
  let { ctx, page, errors } = await open({ width: 1440, height: 900 }, { dpr: 1 });
  check("title comes from the server", (await page.textContent("#event-title")).includes("Sample Seminar"));
  check("version shown in header and status bar", (await page.locator(".app-ver").allTextContents()).every(t => t === "2.0.0"));
  check("no hard-coded agency branding in the page", !/commission on audit|COA/i.test(await page.evaluate(() => document.querySelector("header").textContent)));
  check("camera starts with the fake device", await page.waitForFunction(() => /Camera Ready/.test(document.getElementById("cam-status").textContent), null, { timeout: 8000 }).then(() => true, () => false));
  check("camera permission chip says Allowed", /Allowed/.test(await page.textContent("#cam-perm")));
  await page.waitForTimeout(700);
  check("scanning status says Active", /Active/.test(await page.textContent("#scan-state")), await page.textContent("#scan-state"));
  check("desktop fits one screen (no page scroll)", await page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight + 1), String(await page.evaluate(() => document.documentElement.scrollHeight)));
  check("no horizontal overflow", await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  await shot(page, "01-desktop-ready");

  await typeCode(page, "14-k7q2");
  let s = await state(page);
  check("success state: Attendance Recorded", s.s === "success" && s.title === "Attendance Recorded" && /Confirmed by Server/.test(s.badge), JSON.stringify(s));
  check("participant name, number, office, status shown", (await page.textContent("#pi-name")).includes("Juan Dela Cruz") && (await page.textContent("#pi-id")) === "14" && /Sample Regional/.test(await page.textContent("#pi-office")) && /Present/.test(await page.textContent("#pi-status")));
  check("latest successful scan time shown", !/None yet/.test(await page.textContent("#pi-lastok")));
  check("screen-reader message announced", /Attendance Recorded.*Juan Dela Cruz.*Confirmed by the server/.test(await page.textContent("#sr-polite")), await page.textContent("#sr-polite"));
  check("check code is not shown on screen", !(await page.evaluate(() => document.body.innerText)).includes("K7Q2"));
  await shot(page, "02-desktop-success");

  await page.waitForTimeout(200);
  await typeCode(page, "14-K7Q2");
  s = await state(page);
  check("duplicate state: Already Logged (warn, not error)", s.s === "duplicate" && /warn/.test(s.cls) && s.title === "Already Logged", JSON.stringify(s));
  await shot(page, "03-desktop-duplicate");

  await typeCode(page, "99-ZZZZ"); s = await state(page);
  check("not registered state", s.s === "notreg" && s.title === "Participant Not Registered", JSON.stringify(s));
  await shot(page, "04-desktop-not-registered");
  await typeCode(page, "15-BAD1"); s = await state(page);
  check("invalid QR state", s.s === "invalid" && s.title === "Invalid QR Code", JSON.stringify(s));
  await shot(page, "05-desktop-invalid");
  const before = be.st.calls.length;
  await page.evaluate(() => coaSubmit_("https://example.org/not-a-participant", "camera")); await page.waitForTimeout(300); s = await state(page);
  check("unknown QR state, nothing sent to the server", s.s === "unknown" && be.st.calls.length === before, JSON.stringify(s));
  await page.evaluate(() => showScanResult({ kind: "error", state: "wrongsem", msg: "", code: "WRONG_SEMINAR" })); s = await state(page);
  check("wrong seminar state", s.s === "wrongsem" && s.title === "Wrong Seminar");
  await typeCode(page, "16-ZX90"); s = await state(page);
  check("late state", s.s === "late" && /Late/.test(s.title), JSON.stringify(s));
  await shot(page, "06-desktop-late");

  // ---- offline: a saved scan is NOT a confirmed record
  await page.evaluate(() => { document.getElementById("code-input").blur(); });
  be.st.online = false; await ctx.setOffline(true);
  await page.waitForTimeout(300);
  check("offline chip shows Offline", /Offline/.test(await page.textContent("#queue-status-badge")));
  await typeCode(page, "21-AAAA"); s = await state(page);
  check("offline scan: Saved on This Device, local color, NOT Confirmed", s.s === "saved" && /local/.test(s.cls) && /Saved on This Device Only/.test(s.badge) && !/Confirmed/.test(s.badge), JSON.stringify(s));
  check("offline message says the server has not confirmed", /not.*confirmed/i.test(s.msg), s.msg);
  check("pending counter and status bar show 1", (await page.textContent("#sb-pending-v")) === "1" && (await page.textContent("#counter-pending")) === "1");
  check("recent list marks it Saved on Device", /Saved on Device/.test(await page.textContent("#cam-recent li:first-child")));
  await typeCode(page, "22-BBBB");
  await shot(page, "07-desktop-saved-offline");
  check("status bar says Offline", /Offline/.test(await page.textContent("#sb-conn-v")));

  // ---- coordinator tools while offline: cannot unlock, can export
  await page.click("#manual-open-btn");
  check("offline coordinator tools show the offline step", await page.isVisible("#manual-step-offline"));
  await shot(page, "08-coordinator-offline");
  const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#offline-export-json")]);
  const saved = JSON.parse(fs.readFileSync(await dl.path(), "utf8"));
  check("export file holds the 2 unsent scans and the training id", saved.scans.length === 2 && saved.training === "TESTDEPLOYMENT" && saved.app === "attendance-scanner");
  await page.click("#offline-close");

  // ---- back online: sync
  be.st.online = true; await ctx.setOffline(false);
  await page.evaluate(() => { coaSyncFailShown = false; });
  await page.click("#sb-syncnow"); await page.waitForTimeout(900);
  s = await state(page);
  check("sync success state", s.s === "synced" && /Synchronization Successful/.test(s.title), JSON.stringify(s));
  check("pending is 0 and last sync is set", (await page.textContent("#sb-pending-v")) === "0" && !/Not Yet/.test(await page.textContent("#sb-sync-v")));
  check("recent list line changed from Saved on Device to Confirmed", !/Saved on Device/.test(await page.textContent("#cam-recent")));
  await shot(page, "09-desktop-sync-success");

  // ---- sync failure (server error): stays queued, shows as Failed, can be discarded
  await page.evaluate(() => { document.activeElement && document.activeElement.blur(); });
  be.st.online = false; await ctx.setOffline(true); await typeCode(page, "23-CCCC");
  be.st.online = true; await ctx.setOffline(false); be.st.serverError = true;
  await page.click("#sb-syncnow"); await page.waitForTimeout(900); s = await state(page);
  check("sync failed state", s.s === "syncfail" && /Synchronization Failed/.test(s.title), JSON.stringify(s));
  check("failed counter is 1 and the scan is still queued", (await page.textContent("#sb-failed-v")) === "1" && (await page.textContent("#sb-pending-v")) === "1");
  check("sync chip says Sync Failed", /Sync Failed/.test(await page.textContent("#sync-chip")));
  await shot(page, "10-desktop-sync-failed");
  be.st.serverError = false;                                              // the problem is over; the failed scan stays queued until it is sent or discarded

  // ---- coordinator: unlock, menu, sync review
  await page.click("#sb-failed");
  check("pin step shows when locked", await page.isVisible("#manual-step-pin"));
  check("pin step offers saving unsent scans without the code", await page.isVisible("#pin-export-link"));
  await page.fill("#manual-pin", "0000"); await page.click("#manual-unlock"); await page.waitForTimeout(500);
  check("wrong code is refused with a message", /Incorrect/.test(await page.textContent("#manual-pin-error")));
  await shot(page, "11-coordinator-locked");
  await page.fill("#manual-pin", "1234"); await page.click("#manual-unlock"); await page.waitForTimeout(700);
  check("after unlocking, the review opens on Failed (we came from the Failed button)", await page.isVisible("#manual-step-sync") && (await page.getAttribute("#tab-failed", "aria-selected")) === "true");
  check("coordinator-mode banner with countdown shows", await page.isVisible("#cm-session") && /\d:\d\d/.test(await page.textContent("#cm-count")));
  check("failed item shows its last problem", /Server is busy/.test(await page.textContent("#sync-body")));
  check("check code is not shown in the review", !(await page.textContent("#sync-body")).includes("CCCC"));
  await shot(page, "12-coordinator-sync-review");
  // backup tab: export csv
  await page.click("#sync-menu");
  check("menu shows six tools", (await page.locator(".cm-tile").count()) === 6);
  await shot(page, "13-coordinator-menu");
  await page.click("#cm-t-backup");
  const [dl2] = await Promise.all([page.waitForEvent("download"), page.click("#bk-csv")]);
  const csv = fs.readFileSync(await dl2.path(), "utf8");
  check("csv has no QR check codes", !csv.includes("CCCC") && /Failed/.test(csv), csv);
  const [dl3] = await Promise.all([page.waitForEvent("download"), page.click("#bk-json")]);
  const jpath = path.join(require("os").tmpdir(), "bk-test.json"); fs.copyFileSync(await dl3.path(), jpath);
  await shot(page, "14-coordinator-backup");
  // discard the failed scan, then recover it from the backup
  await page.click("#bk-menu"); await page.click("#cm-t-sync");
  await page.click("#sync-body button:has-text('Discard')"); await page.click("#sync-body button:has-text('Confirm Discard')"); await page.waitForTimeout(300);
  check("discard removes the scan from the queue", (await page.textContent("#sb-pending-v")) === "0");
  await page.click("#sync-menu"); await page.click("#cm-t-backup");
  await page.setInputFiles("#bk-file", jpath); await page.waitForTimeout(400);
  check("recovery previews 1 scan", /1 scan can be added/.test(await page.textContent("#bk-preview")), await page.textContent("#bk-preview"));
  be.st.serverError = false;
  await page.click("#bk-apply"); await page.waitForTimeout(1200);
  check("recovered scan was sent and confirmed", (await page.textContent("#sb-pending-v")) === "0", await page.textContent("#bk-preview"));
  await page.setInputFiles("#bk-file", { name: "bad.json", mimeType: "application/json", buffer: Buffer.from("{\"app\":\"attendance-scanner\",\"training\":\"OTHER\",\"scans\":[]}") }); await page.waitForTimeout(300);
  check("a backup from another training is refused", /different training/.test(await page.textContent("#bk-preview")));
  await page.click("#cm-lock").catch(() => {});
  // manual check-in flow
  await page.click("#manual-close").catch(() => {});
  await page.click("#manual-open-btn");
  await page.fill("#manual-pin", "1234"); await page.click("#manual-unlock"); await page.waitForTimeout(500);
  await page.click("#cm-t-checkin"); await page.fill("#manual-search", "pedro"); await page.waitForTimeout(200);
  await shot(page, "15-coordinator-manual-checkin");
  await page.click(".manual-result"); await page.click("#manual-confirm"); await page.waitForTimeout(600);
  check("manual check-in shows a confirmed result", /Checked In/.test((await state(page)).title), JSON.stringify(await state(page)));
  check("modal closed and focus returned", !(await page.isVisible("#manual-overlay")));
  check("no page errors on desktop", errors.length === 0, errors.join(" | "));
  await ctx.close();

  // ---------------- camera unavailable ----------------
  console.log("Camera blocked");
  ({ ctx, page, errors } = await open({ width: 1440, height: 900 }, { noCamera: true }));
  await page.evaluate(() => { navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException("denied", "NotAllowedError")); });
  await page.evaluate(() => startCamera()); await page.waitForTimeout(800);
  s = await state(page);
  check("camera unavailable state shown on the big card", s.s === "camera" && /Camera Unavailable/.test(s.title), JSON.stringify(s));
  check("typed-code fallback still visible", await page.isVisible("#code-form"));
  await shot(page, "16-desktop-camera-unavailable");
  await ctx.close();

  // ---------------- night mode ----------------
  console.log("Night mode");
  ({ ctx, page, errors } = await open({ width: 1440, height: 900 }));
  await page.waitForTimeout(500); await typeCode(page, "14-K7Q2"); await page.click("#coa-night-btn"); await page.waitForTimeout(200);
  await shot(page, "17-desktop-night");
  await ctx.close();

  // ---------------- other screens ----------------
  const sizes = [
    ["laptop-1280x720", { width: 1280, height: 720 }, {}],
    ["tablet-landscape-1024x768", { width: 1024, height: 768 }, { touch: true }],
    ["tablet-portrait-768x1024", { width: 768, height: 1024 }, { touch: true }],
    ["phone-390x844", { width: 390, height: 844 }, { touch: true, mobile: true, dpr: 2 }],
    ["phone-small-320x640", { width: 320, height: 640 }, { touch: true, mobile: true, dpr: 2 }]
  ];
  for (const [name, vp, o] of sizes) {
    console.log(name);
    ({ ctx, page, errors } = await open(vp, o));
    await page.waitForTimeout(700); await typeCode(page, "14-K7Q2");
    check(name + ": no horizontal overflow", await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), String(await page.evaluate(() => document.documentElement.scrollWidth)));
    const tooSmall = await page.evaluate(() => Array.from(document.querySelectorAll("button, input, select")).filter(e => e.offsetParent && !e.closest("[hidden]")).filter(e => { const r = e.getBoundingClientRect(); return r.height < 36 || r.width < 36; }).map(e => (e.id || e.className || e.tagName) + ":" + Math.round(e.getBoundingClientRect().width) + "x" + Math.round(e.getBoundingClientRect().height)));
    check(name + ": controls at least 36px", tooSmall.length === 0, tooSmall.join(", "));
    const cam = await page.evaluate(() => { const r = document.querySelector(".scan-view").getBoundingClientRect(); return { w: r.width, h: r.height }; });
    check(name + ": camera preview usable (>= 220px)", cam.w >= 220 && cam.h >= 200, JSON.stringify(cam));
    if (vp.width >= 900 && vp.height >= 620) check(name + ": fits one screen", await page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight + 1), String(await page.evaluate(() => document.documentElement.scrollHeight)));
    await shot(page, "20-" + name, { fullPage: vp.width < 900 });
    if (vp.width < 900) {                                                   // on phones and tablets the result card sits above the camera
      const order = await page.evaluate(() => { const a = document.getElementById("scan-status").getBoundingClientRect().top, b = document.getElementById("scanner-panel").getBoundingClientRect().top, c = document.querySelector(".pinfo").getBoundingClientRect().top; return a < b && b < c; });
      check(name + ": stacked order is result, scanner, participant", order);
    }
    check(name + ": no page errors", errors.length === 0, errors.join(" | "));
    await ctx.close();
  }
  // phone: coordinator window
  ({ ctx, page, errors } = await open({ width: 390, height: 844 }, { touch: true, mobile: true, dpr: 2 }));
  await page.click("#manual-open-btn"); await page.fill("#manual-pin", "1234"); await page.click("#manual-unlock"); await page.waitForTimeout(500);
  await shot(page, "21-phone-coordinator-menu");
  await ctx.close();

  await browser.close(); server.close();
  console.log("\n" + passed + " passed, " + failed + " failed");
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
