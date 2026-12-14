// Phase 4, part 3: security and privacy tests.   node tests/p4-security.js
// SYNTHETIC DATA ONLY. A test that shows a LIMITATION says so with C.note(); nothing here claims local storage is tamper-proof.
const { chromium } = require("playwright");
const fs = require("fs"), path = require("path"), cp = require("child_process");
const H = require("./p4-harness");
const { build, encrypt } = require("../tools/make-test-package");
const { makeBackend } = require("./mock-backend");
const C = H.makeChecker("p4-security"), check = C.check;

(async () => {
  const srv = await H.startServer();
  const base = srv.origin, tmp = H.tmpDir("p4s-");
  const browser = await chromium.launch({ args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] });
  const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  const P = build({ participants: 20, training: "T-SEC-001", days: today, fixedCodes: { 1: "AAAA", 2: "BBBB", 3: "CCCC" } });
  const qr = n => P.codes[n - 1].qr;
  const NAMES = P.body.participants.map(p => p.name);
  const consoleAll = [];
  async function open(ctx, o) {
    o = o || {};
    const page = await ctx.newPage(), errors = [];
    page.on("pageerror", e => errors.push(String(e)));
    page.on("console", m => { consoleAll.push(m.text()); if (m.type() === "error" && !/Failed to load resource|net::ERR|could not be written|Synchronization run failed/.test(m.text())) errors.push(m.text()); });
    if (o.requests) page.on("request", r => o.requests.push(new URL(r.url()).host));
    if (o.backend) await page.route(u => u.hostname === "script.google.com", o.backend);
    await page.goto(base + "index.html" + (o.noSeed ? "" : H.SEED_URL));
    await H.waitReady(page);
    return { page, errors };
  }
  const newCtx = () => browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: "block", permissions: ["camera"] });
  // everything the page keeps: IndexedDB (all stores), localStorage, sessionStorage, Cache Storage names
  const dump = page => page.evaluate(async () => {
    const out = { idb: {}, ls: {}, ss: {} };
    const db = await CoaDb.get();
    for (const n of Array.from(db.objectStoreNames)) out.idb[n] = await CoaDb.getAll(n);
    for (let i = 0; i < localStorage.length; i++) out.ls[localStorage.key(i)] = localStorage.getItem(localStorage.key(i));
    for (let i = 0; i < sessionStorage.length; i++) out.ss[sessionStorage.key(i)] = sessionStorage.getItem(sessionStorage.key(i));
    return out;
  });
  const hasAny = (text, list) => list.filter(x => text.includes(x));

  // ===== 1. Unauthorized coordinator access =====
  C.sec("1. Unauthorized coordinator access");
  const be = makeBackend();
  let ctx = await newCtx(), { page, errors } = await open(ctx, { backend: be.handle });
  await page.click("#manual-open-btn");
  let wrong = 0;
  for (let i = 0; i < 6; i++) { await page.fill("#manual-pin", "000" + i); await page.click("#manual-unlock"); await page.waitForTimeout(250); if (/Incorrect/.test(await page.textContent("#manual-pin-error"))) wrong++; }
  check("six wrong security codes in a row are all refused and the menu never opens", wrong === 6 && !(await page.isVisible("#manual-step-menu")));
  C.note("lock-out after repeated wrong codes", "the scanner has NO client-side attempt limit or delay; any lock-out must come from the server (prototype: not verified; Microsoft 365 design: Pending Authorization)");
  await page.fill("#manual-pin", "1234"); await page.click("#manual-unlock"); await page.waitForTimeout(500);
  check("the right code opens the tools", await page.isVisible("#manual-step-menu"));
  await page.click("#manual-close");
  await page.click("#manual-open-btn"); await page.waitForTimeout(200);
  check("closing the window does not lock by itself: the tools stay unlocked, with a visible coordinator-mode banner and countdown (design)", await page.isVisible("#manual-step-menu") && await page.isVisible("#cm-session") && /\d:\d\d/.test(await page.textContent("#cm-count")));
  await page.click("#cm-lock"); await page.waitForTimeout(200);
  check("'Lock Now' locks the tools: the security code is asked again", await page.isVisible("#manual-step-pin") && !(await page.isVisible("#cm-session")));
  await page.click("#manual-close");
  await ctx.close();
  // auto-lock after 5 minutes (fast-forwarded clock)
  ctx = await newCtx(); ({ page, errors } = await open(ctx, { backend: be.handle }));
  await page.clock.install(); await page.reload(); await H.waitReady(page);
  await page.click("#manual-open-btn"); await page.fill("#manual-pin", "1234"); await page.click("#manual-unlock"); await page.clock.runFor(1000); await page.waitForTimeout(500);
  const unlockedAt = await page.isVisible("#manual-step-menu");
  await page.clock.runFor(5 * 60 * 1000 + 2000); await page.waitForTimeout(300);
  check("coordinator tools lock themselves after 5 minutes without use (security code asked again)", unlockedAt && await page.isVisible("#manual-step-pin"), "unlocked=" + unlockedAt);
  await ctx.close();
  // offline: sync review / backup / export need the passphrase of a protected package; a plain package gives no offline authorization
  ctx = await newCtx(); ({ page, errors } = await open(ctx));
  await H.loadPkg(page, P.body);
  await ctx.setOffline(true);
  await page.evaluate(c => coaSubmit_(c, "typed"), qr(1)); await page.waitForTimeout(300);
  await page.click("#manual-open-btn"); await page.waitForTimeout(300);
  check("offline with a PLAIN package: coordinator tools do not open (no way to authorize), exports are not offered", await page.isVisible("#manual-step-offline") && !(await page.isVisible("#manual-step-menu")));
  await page.click("#manual-close").catch(() => {});
  await ctx.close();
  // offline with a protected package: wrong passphrase refused, right one accepted
  const ENC = encrypt(P.body, "correct horse battery staple (synthetic)", 120000);
  ctx = await newCtx(); ({ page, errors } = await open(ctx));
  let r = await H.loadPkg(page, ENC, "correct horse battery staple (synthetic)");
  check("protected package loads with the right passphrase", r.ok, JSON.stringify(r));
  r = await H.loadPkg(page, ENC, "wrong passphrase");
  check("protected package refuses a wrong passphrase", !r.ok && /passphrase/i.test(r.e), JSON.stringify(r));
  await page.reload(); await H.waitReady(page); await ctx.setOffline(true);
  await page.click("#manual-open-btn"); await page.waitForTimeout(300);
  const passInput = await page.locator("#manual-step-offline input[type=password]").first();
  await passInput.fill("wrong one"); await page.click("#offline-unlock").catch(() => {}); await page.waitForTimeout(600);
  check("offline: a wrong passphrase does not open the tools", !(await page.isVisible("#manual-step-menu")));
  await ctx.close();

  // ===== 2. Local participant data exposure =====
  C.sec("2. Local participant data exposure");
  // (a) a PLAIN package keeps names on the device: expected, documented, and the reason real data must be a protected package
  ctx = await newCtx(); ({ page, errors } = await open(ctx));
  await H.loadPkg(page, P.body);
  await page.evaluate(c => coaSubmit_(c, "typed"), qr(1)); await page.waitForTimeout(300);
  let d = JSON.stringify(await dump(page));
  const plainHits = hasAny(d, NAMES);
  check("plain package: confirmed that names ARE stored in the browser database (documented limit; plain packages are for synthetic data only)", plainHits.length === NAMES.length, plainHits.length + " of " + NAMES.length);
  const codesInRoster = JSON.stringify((await dump(page)).idb.participants);
  check("plain package: the participants store holds no QR text or check code", !P.codes.some(c => codesInRoster.includes(c.qr)) && !P.codes.slice(0, 3).some(c => codesInRoster.includes(c.qr.split("-")[1])));
  await page.evaluate(() => CoaLocal.clearPackage());
  d = JSON.stringify(await dump(page));
  C.known("F-09", "clearing the package removes every name from the device", hasAny(d, NAMES).length === 0, "still on the device: " + Object.entries((await dump(page)).ls).filter(([k, v]) => hasAny(v, NAMES).length).map(([k]) => "localStorage[" + k.replace(/_[A-Za-z0-9]+$/, "_*") + "]").join(", "));
  check("clearing the package keeps the transactions (nothing official is deleted)", (await dump(page)).idb.transactions.length === 1);
  await ctx.close();
  // (b) a PROTECTED package: no name anywhere on the device
  ctx = await newCtx(); ({ page, errors } = await open(ctx));
  await H.loadPkg(page, ENC, "correct horse battery staple (synthetic)");
  await page.evaluate(c => coaSubmit_(c, "typed"), qr(2)); await page.waitForTimeout(300);
  const dd = await dump(page); d = JSON.stringify(dd);
  C.known("F-09", "protected package: no participant name anywhere in IndexedDB, localStorage or sessionStorage", hasAny(d, NAMES).length === 0, "found in: " + Object.entries(dd.ls).filter(([k, v]) => hasAny(v, NAMES).length).map(([k]) => "localStorage[" + k.replace(/_[A-Za-z0-9]+$/, "_*") + "]").join(", ") + "; IndexedDB: " + Object.entries(dd.idb).filter(([k, v]) => hasAny(JSON.stringify(v), NAMES).length).map(([k]) => k).join(",") + " (recent-scans list of the day)");
  check("protected package: no participant roster rows and no check-code hash on the device in clear", dd.idb.participants.length === 0 && !P.body.participants.some(p => d.includes(p.h)));
  check("protected package: the package row holds only the encrypted envelope", dd.idb.packages.length === 1 && dd.idb.packages[0].encrypted === true && !dd.idb.packages[0].salt);
  // transactions
  const tx = dd.idb.transactions[0];
  check("a transaction holds a participant NUMBER, not a name", !("name" in tx) && !("participantName" in tx) && /^\d+$/.test(tx.participantNo));
  C.note("data kept per transaction", Object.keys(tx).join(", "));
  const logsText = JSON.stringify(dd.idb.syncLog);
  check("the device log holds no name and no QR text", hasAny(logsText, NAMES).length === 0 && !P.codes.some(c => logsText.includes(c.qr)));
  // after a successful synchronization, is the QR text still stored?
  await H.syncNow(page);
  const afterSync = (await dump(page)).idb.transactions[0];
  if (afterSync.code) C.note("QR text after confirmation", "the transaction STILL holds the full QR text (" + afterSync.code.length + " characters) after the backend confirmed it: findings F-04");
  C.known("F-04", "after the backend confirmed a scan, the QR text (check code) is no longer kept on the device", !afterSync.code, "code still present on a confirmed transaction");
  // storage the page does not control
  check("no cookies are set by the scanner", (await ctx.cookies()).length === 0);
  await ctx.close();

  // ===== 3. Invalid imported files =====
  C.sec("3. Invalid imported files (training packages and recovery files)");
  ctx = await newCtx(); ({ page, errors } = await open(ctx));
  const bad = {
    "not JSON": "this is not json {",
    "an array": "[]", "null": "null", "empty object": "{}",
    "wrong format name": JSON.stringify(Object.assign({}, P.body, { format: "other" })),
    "future version": JSON.stringify(Object.assign({}, P.body, { version: 2 })),
    "training ID with markup": JSON.stringify(Object.assign({}, P.body, { trainingId: "<img src=x onerror=alert(1)>" })),
    "no participants": JSON.stringify(Object.assign({}, P.body, { participants: [] })),
    "6000 participants": JSON.stringify(Object.assign({}, P.body, { participants: Array.from({ length: 6000 }, (_, i) => ({ n: String(i + 1), name: "X " + i, office: "O", h: "a".repeat(64) })) })),
    "check value not hex": JSON.stringify(Object.assign({}, P.body, { participants: [{ n: "1", name: "A", office: "B", h: "zz" }] })),
    "salt too short": JSON.stringify(Object.assign({}, P.body, { salt: "abc" })),
    "day not a date": JSON.stringify(Object.assign({}, P.body, { days: ["tomorrow"] })),
    "expired": JSON.stringify(Object.assign({}, P.body, { expiresAt: "2020-01-01T00:00:00Z" })),
    "5 MB of padding": JSON.stringify(Object.assign({}, P.body, { pad: "x".repeat(5.2 * 1024 * 1024) }))
  };
  for (const k of Object.keys(bad)) { const r = await H.loadPkg(page, bad[k]); check("package refused: " + k, !r.ok && !!r.e, JSON.stringify(r).slice(0, 150)); }
  check("after all those refusals no package, no roster row and no transaction was stored", await page.evaluate(async () => (await CoaDb.getAll("packages")).length === 0 && (await CoaDb.getAll("participants")).length === 0 && (await CoaDb.getAll("transactions")).length === 0));
  const hostile = JSON.parse(JSON.stringify(P.body)); hostile.participants[0].name = "<img src=x onerror=window.__pwned=1>Evil\u0000Name"; hostile.participants[0].office = "<script>window.__pwned=1</script>";
  await H.loadPkg(page, hostile); await page.evaluate(c => coaSubmit_(c, "typed"), qr(1)); await page.waitForTimeout(400);
  check("markup in a participant's name or office is neutralized and never executed", !(await page.evaluate(() => window.__pwned)) && !(await page.innerHTML("#pi-name")).includes("<img") && !(await page.innerHTML("body")).includes("<img src=x"));
  await page.evaluate(() => CoaLocal.clearPackage());
  // recovery files
  const mk = async (obj) => { const f = path.join(tmp, "r" + Math.random().toString(16).slice(2) + ".json"); fs.writeFileSync(f, typeof obj === "string" ? obj : JSON.stringify(obj)); return f; };
  const readImp = f => page.evaluate(async text => { const file = new File([text], "x.json"); const r = await CoaRecovery.readImport(file); return { ok: r.ok, error: r.error, add: r.add.length, skipped: r.skipped, reasons: r.reasons }; }, fs.readFileSync(f, "utf8"));
  await H.loadPkg(page, P.body);
  await page.evaluate(c => coaSubmit_(c, "typed"), qr(3)); await page.waitForTimeout(200);
  const exportDoc = await page.evaluate(async () => { const r = await CoaRecovery.buildJson("all"); return r.doc || r; });
  const good = JSON.parse(JSON.stringify(exportDoc));
  let res = await readImp(await mk(good));
  check("a file exported by the scanner is readable (control: the file holds " + good.transactions.length + " records, all already on this device, so none is added again)", res.ok === true && good.transactions.length >= 1 && res.skipped.already === good.transactions.length, JSON.stringify(res));
  const variants = {
    "not JSON": "}{", "wrong format": { format: "x" }, "unsupported schema version": Object.assign({}, good, { schemaVersion: 99 }),
    "check value altered (a record was edited)": (() => { const g = JSON.parse(JSON.stringify(good)); if (g.transactions[0]) g.transactions[0].participantNo = "2"; return g; })(),
    "records removed without fixing the check value": (() => { const g = JSON.parse(JSON.stringify(good)); g.transactions = []; return g; })(),
    "export ID is not a UUID": Object.assign({}, good, { exportId: "../../etc/passwd" })
  };
  for (const k of Object.keys(variants)) { res = await readImp(await mk(variants[k])); check("recovery file refused: " + k, res.ok === false && !!res.error, JSON.stringify(res)); }
  const sha = async text => page.evaluate(t => CoaLocal.sha256Hex(t), text);
  // a file whose check value is right but whose records are malformed (an attacker can recompute the check value: it detects accident, not attack)
  const evil = JSON.parse(JSON.stringify(good)); evil.transactions = [Object.assign({}, good.transactions[0], { txId: "not-a-uuid" }), Object.assign({}, good.transactions[0], { txId: "11111111-1111-4111-8111-111111111111", scanKey: "11111111-1111-4111-8111-111111111111", participantNo: "<script>", capturedAt: "2099-01-01T00:00:00Z" })];
  evil.checksum = await sha(JSON.stringify(evil.transactions));
  res = await readImp(await mk(evil));
  check("malformed or future-dated records inside a file with a correct check value are skipped one by one", res.ok && res.add === 0 && res.skipped.invalid === 2, JSON.stringify(res));
  C.note("check value of a recovery file", "it is a plain SHA-256 of the records: it detects accidental damage, NOT deliberate tampering (anyone can recompute it). Findings F-07");
  check("no page errors (invalid files)", errors.length === 0, errors.join(" | "));
  await ctx.close();

  // ===== 4. Tampered records and duplicate IDs =====
  C.sec("4. Tampered transaction records and duplicate transaction IDs");
  ctx = await newCtx(); ({ page, errors } = await open(ctx));
  await H.loadPkg(page, P.body); await ctx.setOffline(true);
  await page.evaluate(c => coaSubmit_(c, "typed"), qr(1)); await page.waitForTimeout(250);
  await page.evaluate(c => coaSubmit_(c, "typed"), qr(2)); await page.waitForTimeout(250);
  // someone edits the stored record with the browser's developer tools
  const edited = await page.evaluate(async () => { const t = (await CoaDb.getAll("transactions")).find(x => x.participantNo === "1"); t.participantNo = "3"; t.capturedAt = "2026-01-01T00:00:00.000+08:00"; await CoaDb.put("transactions", t); return t.txId; });
  await ctx.setOffline(false);
  await H.syncNow(page);
  const rec = srv.batch.st.received.find(x => x.txId === edited);
  check("(limitation, confirmed) a record edited in the browser's storage is sent as edited: the device cannot detect it", !!rec && rec.participantNo === "3", JSON.stringify(rec && [rec.participantNo, rec.capturedAt]));
  C.note("tamper evidence", "local browser storage is NOT tamper-proof and the scanner does not claim it is; the backend must validate every transaction (participant in the roster, time, device) and keep its own audit trail");
  const html = fs.readFileSync(path.join(H.ROOT, "index.html"), "utf8") + fs.readFileSync(path.join(H.ROOT, "js/ui.js"), "utf8") + fs.readFileSync(path.join(H.ROOT, "js/recovery.js"), "utf8");
  check("the interface and the exports do not claim the data is secure, certified, official or tamper-proof", !/tamper[- ]?proof|certified|official record|legally binding|digitally signed/i.test(html) || /not an official/i.test(html));
  const notice = await page.evaluate(() => CoaRecovery.NOTICE);
  check("every export carries a notice that it is a backup copy and not an official record", /backup/i.test(notice) && /not/i.test(notice), notice);
  // duplicate transaction IDs
  const dup = await page.evaluate(async () => { const t = (await CoaDb.getAll("transactions"))[0]; try { await CoaDb.run(["transactions"], "readwrite", (tr) => { tr.objectStore("transactions").add(Object.assign({}, t)); }); return "added"; } catch (e) { return "refused"; } });
  check("a second transaction with an existing transaction ID is refused by the database", dup === "refused");
  const dupKey = await page.evaluate(async () => { const t = (await CoaDb.getAll("transactions"))[0]; try { await CoaDb.run(["transactions"], "readwrite", (tr) => { tr.objectStore("transactions").add(Object.assign({}, t, { txId: "22222222-2222-4222-8222-222222222222" })); }); return "added"; } catch (e) { return "refused"; } });
  check("a second transaction with an existing scan key is refused by the database (unique index)", dupKey === "refused");
  const recs0 = srv.batch.st.records.size;
  await page.evaluate(async () => { for (const q of await CoaLocal.queueRows(["synced"])) await CoaLocal.updateQueue(q.txId, { state: "pending", nextAttemptAt: 0 }); });
  await H.syncNow(page);
  check("the backend never stores one scan key twice, even when a confirmed row is sent again", srv.batch.st.records.size === recs0);
  // the batch server's own checks
  const post = body => page.evaluate(async ([url, b]) => { const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: b }); return { status: r.status, text: (await r.text()).slice(0, 300) }; }, [base + "api/attendance/batch", body]);
  let pr = await post("not json"); check("(test backend) malformed JSON is refused with HTTP 400", pr.status === 400, JSON.stringify(pr));
  pr = await post(JSON.stringify({ batchId: "x", transactions: [{ txId: "a", participantNo: "1" }] })); check("(test backend) a transaction without a scan key is rejected, not stored", /rejected/.test(pr.text) && /MISSING_KEY/.test(pr.text), pr.text);
  await ctx.close();

  // ===== 5. Unauthorized corrections =====
  C.sec("5. Unauthorized corrections (voiding, setting aside, retry, import)");
  ctx = await newCtx(); ({ page, errors } = await open(ctx, { backend: be.handle }));
  await H.loadPkg(page, P.body);
  await page.evaluate(c => coaSubmit_(c, "typed"), qr(1)); await page.waitForTimeout(300);
  for (const sel of ["#sb-pending", "#sb-failed"]) { if (await page.locator(sel).count()) { await page.locator(sel).first().click().catch(() => {}); await page.waitForTimeout(200); } }
  await page.click("#manual-open-btn").catch(() => {}); await page.waitForTimeout(300);
  check("without the security code the correction tools (void, set aside, retry, import, export) are not reachable from the interface", !(await page.isVisible("#manual-step-menu")) && !(await page.isVisible("#manual-step-sync")) && !(await page.isVisible("#manual-step-backup")));
  await page.click("#manual-close").catch(() => {});
  // the server rejects a void with a wrong code
  const vr = await page.evaluate(async () => { const r = await fetch("https://script.google.com/macros/s/TESTDEPLOYMENT/exec", { method: "POST", body: JSON.stringify({ action: "voidScan", pin: "0000", id: "14", row: 1, stamp: "x", reason: "t" }) }); return r.json(); });
  check("(prototype test server) a void request with a wrong security code is refused", vr.code === "PIN", JSON.stringify(vr));
  C.note("corrections made from the browser console", "anyone with access to the device's developer tools can call the scanner's own functions or edit IndexedDB; the tools' security code protects the INTERFACE and the SERVER, not the local database (findings F-08)");
  await ctx.close();

  // ===== 6. Sensitive information in logs =====
  C.sec("6. Sensitive information in logs and console output");
  const logAll = consoleAll.join("\n");
  check("the browser console never printed a participant name, QR text, the security code or the application key (whole run)", hasAny(logAll, NAMES).length === 0 && !P.codes.some(c => logAll.includes(c.qr)) && !/1234/.test(logAll) && !logAll.includes("COA_SEMINAR_2026_SECURE_TOKEN"), logAll.slice(0, 300));
  const logPage = fs.readFileSync(path.join(H.ROOT, "js/script.js"), "utf8") + fs.readFileSync(path.join(H.ROOT, "js/local.js"), "utf8") + fs.readFileSync(path.join(H.ROOT, "js/sync.js"), "utf8");
  const consoleCalls = (logPage.match(/console\.(log|info|debug)\(/g) || []).length;
  check("the source has no console.log / info / debug calls that could print data", consoleCalls === 0, consoleCalls + " found");

  // ===== 7. Credentials and integrations =====
  C.sec("7. Exposure of integration credentials; unauthorized backend integration");
  const files = cp.execSync("git ls-files", { cwd: H.ROOT }).toString().split("\n").filter(f => /\.(js|html|css|json|webmanifest|md|txt)$/.test(f) && !f.startsWith("vendor/") && !f.startsWith("tests/results/"));
  const text = f => fs.readFileSync(path.join(H.ROOT, f), "utf8");
  const rx = {
    "Microsoft Graph or login endpoints": /graph\.microsoft\.com|login\.microsoftonline\.com|login\.windows\.net/i,
    "SharePoint, OneDrive or Power Platform hosts": /sharepoint\.com|onedrive\.|powerapps\.com|flow\.microsoft\.com|logic\.azure\.com|api\.powerplatform|dynamics\.com/i,
    "MSAL or Azure SDK": /\bmsal\b|@azure\/|PublicClientApplication/i,
    "client secret, bearer token, private key or password literals": /client_secret|BEGIN (RSA |EC )?PRIVATE KEY|Bearer\s+[A-Za-z0-9._-]{20,}|password\s*[:=]\s*["'][^"']{4,}/i,
    "GitHub / cloud access tokens": /ghp_[A-Za-z0-9]{20,}|github_pat_|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,}/
  };
  for (const k of Object.keys(rx)) { const hits = files.filter(f => !/^tests\//.test(f) && rx[k].test(text(f))); check("no " + k + " in the tracked source", hits.length === 0, hits.join(", ")); }
  const key = files.filter(f => /COA_SEMINAR_2026_SECURE_TOKEN/.test(text(f)));
  C.note("prototype application key", "'COA_SEMINAR_2026_SECURE_TOKEN_9981' is written in js/script.js (public file) and sent with every prototype request: it is a shared constant, not a secret. It must NOT be reused for Microsoft 365 (findings F-05). Present in: " + key.join(", "));
  check("the prototype application key is not repeated in the new modules (local, sync, db, recovery, ui)", !["js/local.js", "js/sync.js", "js/db.js", "js/recovery.js", "js/ui.js", "js/feedback.js", "js/config.js"].some(f => /SECURE_TOKEN/.test(text(f))));
  const urlDefault = /COA_URL_DEFAULT = "([^"]+)"/.exec(text("js/script.js"));
  C.note("hard-coded default server", "js/script.js holds a default Google Apps Script address (" + (urlDefault ? urlDefault[1].slice(0, 60) + "..." : "none") + "): a device opened without a training link would send test scans there. Findings F-06");
  check("sync.js: only the prototype, test and file adapters exist", /adapters = \{[\s\S]*prototype[\s\S]*test[\s\S]*file/.test(text("js/sync.js")) && !/graph\s*:\s*\{/.test(text("js/sync.js")));
  // what the page really contacts
  const reqs = [];
  ctx = await newCtx(); ({ page, errors } = await open(ctx, { requests: reqs, backend: be.handle }));
  await H.loadPkg(page, P.body);
  for (const n of [1, 2, 3]) await page.evaluate(c => coaSubmit_(c, "typed"), qr(n));
  await H.syncNow(page); await page.waitForTimeout(500);
  const hosts = Array.from(new Set(reqs));
  check("a full session contacts only this server and the (test) prototype server host: " + hosts.join(", "), hosts.every(h => /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(h) || h === "script.google.com"), hosts.join(", "));
  // the training link cannot redirect scans
  const pEvil = await ctx.newPage(); const evilReqs = []; pEvil.on("request", r => evilReqs.push(new URL(r.url()).host));
  await pEvil.goto(base + "index.html?scriptUrl=" + encodeURIComponent("https://evil.example.com/macros/s/AAAA/exec")); await H.waitReady(pEvil); await pEvil.waitForTimeout(800);
  check("a crafted ?scriptUrl= pointing to another server is ignored (no request goes there)", !evilReqs.includes("evil.example.com") && await pEvil.evaluate(() => SCRIPT_URL.startsWith("https://script.google.com/")));
  await ctx.close();
  // the test adapter refuses a remote address
  srv.overrides["js/config.js"] = text("js/config.js").replace('adapter: "prototype"', 'adapter: "test"').replace(/testUrl: "[^"]*"/, 'testUrl: "https://example.com/api/attendance/batch"');
  ctx = await newCtx(); const rq2 = []; ({ page, errors } = await open(ctx, { requests: rq2 }));
  await H.loadPkg(page, P.body); await page.evaluate(c => coaSubmit_(c, "typed"), qr(1)); await page.waitForTimeout(300);
  const rr = await H.syncNow(page);
  check("the test adapter refuses a non-local address: nothing is sent to it, the scan stays pending", !rq2.includes("example.com") && (await H.counts(page)).unsent === 1, JSON.stringify([rq2.filter(h => !/localhost/.test(h)), await H.counts(page)]));
  delete srv.overrides["js/config.js"];
  await ctx.close();

  // ===== 8. Public access to backend endpoints =====
  C.sec("8. Public access to backend endpoints");
  check("(test backend) answers only the batch path; any other path is not served", await (async () => { const r = await fetch(base + "api/other"); return r.status === 404; })());
  C.note("authentication and authorization of a real backend", "NOT TESTABLE: no Microsoft 365 endpoint exists (adapter 'graph' not built; Pending Authorization: ITO, AD-03 A / AD-16). The prototype's Google Apps Script web app is outside this repository and was not contacted (network policy blocks script.google.com; no test data was sent to it)");

  await browser.close(); await srv.close();
  process.exit(C.finish() ? 0 : 1);
})().catch(e => { console.error(e); process.exit(2); });
