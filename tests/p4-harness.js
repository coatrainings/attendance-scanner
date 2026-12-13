// Phase 4 test harness: a static server for the scanner with optional file overrides and a "network down" switch,
// plus small helpers shared by the Phase 4 suites. SYNTHETIC DATA ONLY.
//   - the scanner's config.js is served with the "test" adapter pointed at THIS server (/api/attendance/batch)
//   - srv.down = true makes every request fail at the socket (a real disconnect: nothing is answered, cached or not)
//   - srv.overrides["sw.js"] = "text" serves another version of a file (used to simulate an application update)
const http = require("http"), fs = require("fs"), path = require("path"), os = require("os");
const { makeBatchServer } = require("./mock-batch-server");

const ROOT = path.join(__dirname, "..");
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".webp": "image/webp", ".mp3": "audio/mpeg", ".wav": "audio/wav", ".webmanifest": "application/manifest+json", ".txt": "text/plain" };

function startServer(opts) {
  opts = opts || {};
  const batch = makeBatchServer();
  const srv = { batch, down: false, overrides: {}, hits: [], batchSize: opts.batchSize || 25, adapter: opts.adapter || "test", port: 0, root: opts.root || ROOT };
  const server = http.createServer((req, res) => {
    srv.hits.push(req.method + " " + req.url.split("?")[0]);
    if (srv.down) { req.socket.destroy(); return; }
    if (req.url.startsWith("/api/attendance/batch")) return batch.handle(req, res);
    let p = decodeURIComponent(req.url.split("?")[0]); if (p.endsWith("/")) p += "index.html";
    const rel = p.replace(/^\//, "");
    if (Object.prototype.hasOwnProperty.call(srv.overrides, rel)) { res.writeHead(200, { "content-type": MIME[path.extname(rel)] || "text/plain", "cache-control": "no-cache" }); return res.end(srv.overrides[rel]); }
    const f = path.join(srv.root, p);
    if (!f.startsWith(srv.root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end("no"); }
    let body = fs.readFileSync(f);
    if (rel === "js/config.js") {
      body = body.toString("utf8").replace('adapter: "prototype"', 'adapter: "' + srv.adapter + '"')
        .replace(/testUrl: "[^"]*"/, 'testUrl: "http://127.0.0.1:' + srv.port + '/api/attendance/batch"').replace("batchSize: 25", "batchSize: " + srv.batchSize);
    }
    res.writeHead(200, { "content-type": MIME[path.extname(f)] || "application/octet-stream", "cache-control": "no-cache" }); res.end(body);
  });
  return new Promise(resolve => server.listen(0, () => {
    srv.port = server.address().port; srv.origin = "http://localhost:" + srv.port + "/"; srv.close = () => new Promise(r => { server.closeAllConnections && server.closeAllConnections(); server.close(r); });
    resolve(srv);
  }));
}

function makeChecker(title) {
  const c = { title, passed: 0, failed: 0, open: 0, items: [], section: "" };
  c.sec = name => { c.section = name; console.log(name); };
  c.check = (name, ok, extra) => {
    if (ok) { c.passed++; console.log("  ok   " + name); } else { c.failed++; console.log("  FAIL " + name + (extra ? "  -> " + extra : "")); }
    c.items.push({ section: c.section, name, ok: !!ok, detail: ok ? "" : String(extra || "") });
  };
  // a check that documents an OPEN FINDING: if it passes, good; if it fails it is reported as an open finding (F-nn), not hidden and not counted as a suite failure
  c.known = (id, name, ok, extra) => {
    if (ok) { c.passed++; console.log("  ok   " + name); } else { c.open++; console.log("  OPEN " + id + "  " + name + (extra ? "  -> " + extra : "")); }
    c.items.push({ section: c.section, name, ok: !!ok, finding: ok ? "" : id, detail: ok ? "" : String(extra || "") });
  };
  c.note = (name, value) => { c.items.push({ section: c.section, name, ok: null, detail: String(value) }); console.log("  info " + name + ": " + value); };
  c.finish = () => {
    console.log("\n" + c.passed + " passed, " + c.failed + " failed" + (c.open ? ", " + c.open + " open finding(s)" : ""));
    const dir = path.join(__dirname, "results"); fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, c.title + ".json"), JSON.stringify({ suite: c.title, ranAt: new Date().toISOString(), passed: c.passed, failed: c.failed, openFindings: c.open, items: c.items }, null, 1));
    return c.failed === 0;
  };
  return c;
}

const SEED_URL = "?scriptUrl=" + encodeURIComponent("https://script.google.com/macros/s/TESTDEPLOYMENT/exec");

async function waitReady(page) { await page.waitForFunction(() => window.CoaLocal && CoaLocal.isReady(), null, { timeout: 15000 }); }
const state = page => page.evaluate(() => ({ s: document.getElementById("scan-status").getAttribute("data-state"), title: document.getElementById("st-title").textContent, msg: document.getElementById("st-msg").textContent }));
const typeCode = async (page, code) => { await page.fill("#code-input", code); await page.click("#code-submit"); await page.waitForTimeout(300); };
const queueRows = page => page.evaluate(async () => (await CoaLocal.queueRows()).map(r => ({ txId: r.txId, state: r.state, attempts: r.attempts, code: r.lastCode, t: r.trainingId })));
const idle = page => page.evaluate(async () => { for (let i = 0; i < 150; i++) { const s = await navigator.locks.query(); if (!s.held.some(l => l.name === "coa-scanner-sync") && !s.pending.length) return true; await new Promise(r => setTimeout(r, 100)); } return false; });
const syncNow = async page => { await idle(page); const r = await page.evaluate(() => CoaSync.run({ manual: true })); await idle(page); return r; };
const loadPkg = (page, text, pass) => page.evaluate(([t, p]) => CoaLocal.loadPackageText(t, p).then(i => ({ ok: true, i }), e => ({ ok: false, e: e.message })), [typeof text === "string" ? text : JSON.stringify(text), pass || ""]);
const counts = page => page.evaluate(() => CoaLocal.counts());
const tmpDir = prefix => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

module.exports = { ROOT, startServer, makeChecker, SEED_URL, waitReady, state, typeCode, queueRows, idle, syncNow, loadPkg, counts, tmpDir };
