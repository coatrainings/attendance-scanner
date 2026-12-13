// ====================================================
// SYNCHRONIZATION ENGINE — Phase 3 (window.CoaSync)
// Loaded after local.js. Moves transactions from this device to ONE backend adapter, chosen in js/config.js
// (backend.adapter). It never decides attendance: the backend does. Specification: SCANNER_SYNC_SPECIFICATION.md.
//
//   - takes due rows from syncQueue (pending, or failed whose retry time has come), oldest scan first
//   - sends them in batches of backend.batchSize; every transaction carries its Scan Key (= transaction ID)
//   - checks the backend's answer; each transaction gets ITS OWN result (a batch is never "all or nothing")
//   - retries failures with exponential backoff and jitter; a rejected transaction never blocks the others
//   - one run at a time across all tabs of this device (Web Locks; one-tab fallback)
//   - writes a log row per transaction result and one per run (synchronization history)
//
// Adapters (an adapter only TRANSPORTS; it holds no attendance rules):
//   prototype  the Google Apps Script web app of the prototype (test data only). One POST per transaction.
//   test       a local test server (http://localhost or http://127.0.0.1 ONLY), real batches, idempotent by Scan Key.
//   file       no network: transactions stay queued and are handed over as an exported scan file (file exchange, M-2).
//   (graph)    NOT IMPLEMENTED: needs ITO authorization of the app registration and hosting (AD-03 A, AD-16).
// ====================================================
(function () {
  "use strict";
  const BCFG = (COA_CFG && COA_CFG.backend) || {};
  const ADAPTER = String(BCFG.adapter || "prototype");
  const BATCH = Math.max(1, Math.min(100, Number(BCFG.batchSize) || 25));
  const TIMEOUT_MS = Math.max(3000, Number(BCFG.requestTimeoutMs) || 15000);
  const BASE_MS = 5000, CAP_MS = 15 * 60000;          // retry 5 s, 10 s, 20 s ... at most every 15 minutes
  const TEST_URL_OK = /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?\/[\w\/.-]*$/;
  const OUTCOMES = { accepted: 1, duplicate: 1, rejected: 1, retry: 1 };

  let running = false, lastRun = null, timer = null;
  const subs = [], runSubs = [];
  function emit() { subs.forEach(f => { try { f(); } catch (e) { /* listener */ } }); }

  // retry delay after the n-th failed attempt (n >= 1), with ±20% jitter so many devices do not retry together
  function backoffMs(n) { const d = Math.min(CAP_MS, BASE_MS * Math.pow(2, Math.max(0, n - 1))); return Math.round(d * (0.8 + Math.random() * 0.4)); }

  async function fetchTimeout(url, init, ms) {
    const ac = typeof AbortController !== "undefined" ? new AbortController() : null;
    const t = ac ? setTimeout(() => ac.abort(), ms) : null;
    try { return await fetch(url, Object.assign({}, init, ac ? { signal: ac.signal } : {})); }
    finally { if (t) clearTimeout(t); }
  }
  const isNetErr = e => !!e && (e.name === "AbortError" || e instanceof TypeError || /failed to fetch|network|load failed|timed? ?out/i.test(String(e.message)));
  const plain = s => String(s || "").replace(/<br\s*\/?>/gi, " ").replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim().slice(0, 200);

  // ---------- adapters ----------
  const adapters = {
    // The prototype server takes one scan per request and has no Scan Key check: a resend after a lost answer is
    // caught only by its own "Already Logged" cooldown rule (see SCANNER_BACKEND_MAPPING.md §4).
    prototype: {
      name: "prototype", label: "Prototype Server (Test Data)", network: true,
      accepts: tx => tx.trainingId === CoaLocal.PROTO_TRAINING || (!!tx.packageId && !String(tx.trainingId).startsWith("gas:")),
      async submit(items) {
        const results = [];
        for (const it of items) {
          const tx = it.tx;
          let res;
          try {
            res = await fetchTimeout(SCRIPT_URL, { method: "POST", mode: "cors", headers: { "Content-Type": "text/plain;charset=utf-8" },
              body: JSON.stringify({ id: tx.code || tx.participantNo, apiKey: API_KEY, userAgent: tx.userAgent, timestamp: tx.capturedAt, station: tx.station, mode: tx.mode === "break" ? "break" : "", scanKey: tx.scanKey }) }, TIMEOUT_MS);
          } catch (e) {
            results.push({ txId: tx.txId, outcome: "retry", net: true, message: "The server could not be reached." });
            break;                                              // the connection is down: do not try the rest of the batch now
          }
          if (!res.ok) { results.push({ txId: tx.txId, outcome: "retry", code: "HTTP" + res.status, message: "Server answered HTTP " + res.status + "." }); continue; }
          let data; try { data = await res.json(); } catch (e) { results.push({ txId: tx.txId, outcome: "retry", code: "BADJSON", message: "The server's answer was not readable." }); continue; }
          if (!data || typeof data !== "object" || typeof data.status !== "string") { results.push({ txId: tx.txId, outcome: "retry", code: "BADSHAPE", message: "The server's answer was not in the expected form." }); continue; }
          const msg = String(data.message || "");
          let outcome = "retry", code = "SERVER";
          if (data.status === "success") { outcome = "accepted"; code = "OK"; }
          else if (/already logged/i.test(msg)) { outcome = "duplicate"; code = "ALREADY_LOGGED"; }
          else if (/id not found|not in the masterlist|not valid for this training|no participant number/i.test(msg)) { outcome = "rejected"; code = /not valid/i.test(msg) ? "INVALID_CODE" : "NOT_IN_LIST"; }
          results.push({ txId: tx.txId, outcome: outcome, code: code, message: plain(msg), data: data });
        }
        return { results: results };
      }
    },

    // A batch endpoint on THIS computer, for development and tests. Request and answer: SCANNER_SYNC_SPECIFICATION.md §5.
    test: {
      name: "test", label: "Local Test Server", network: true,
      accepts: () => true,
      async submit(items) {
        const url = String(BCFG.testUrl || "");
        if (!TEST_URL_OK.test(url)) throw Object.assign(new Error("The test adapter accepts only a http://localhost or http://127.0.0.1 address."), { config: true });
        const batchId = CoaLocal.uuid();
        const body = { schemaVersion: 1, batchId: batchId, deviceId: CoaLocal.deviceId(), sentAt: CoaLocal.isoLocal(Date.now()), appVersion: COA_VERSION,
          transactions: items.map(it => { const t = it.tx; return { txId: t.txId, scanKey: t.scanKey, trainingId: t.trainingId, participantNo: t.participantNo, code: t.code, capturedAt: t.capturedAt,
            day: t.day, sessionId: t.sessionId, method: t.method, mode: t.mode, station: t.station, validation: t.validation, flags: t.flags, origin: t.origin }; }) };
        const res = await fetchTimeout(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }, TIMEOUT_MS);
        if (!res.ok) throw Object.assign(new Error("Server answered HTTP " + res.status + "."), { http: res.status });
        let data; try { data = await res.json(); } catch (e) { throw Object.assign(new Error("The server's answer was not readable."), { invalid: true }); }
        if (!data || data.batchId !== batchId || !Array.isArray(data.results)) throw Object.assign(new Error("The server's answer does not belong to this batch."), { invalid: true });
        const map = { accepted: "accepted", duplicate: "duplicate", rejected: "rejected", error: "retry" };
        return { results: data.results.map(r => ({ txId: r && r.txId, outcome: map[r && r.status] || "?" + String(r && r.status), code: String((r && r.code) || "").slice(0, 40), message: plain(r && r.message), serverRef: String((r && r.serverRef) || "").slice(0, 80) })) };
      }
    },

    file: {
      name: "file", label: "File Exchange (Export a Scan File)", network: false,
      accepts: () => true,
      async submit() { throw Object.assign(new Error("This device hands scans over by file: use Backup and Recovery > Scan File."), { manualOnly: true }); }
    }
  };
  const adapter = adapters[ADAPTER] || adapters.prototype;

  // ---------- answer validation: one result per sent transaction, known outcomes only ----------
  function checkResults(items, answer) {
    const sent = new Set(items.map(i => i.tx.txId)), got = new Map(), problems = [];
    (answer && Array.isArray(answer.results) ? answer.results : []).forEach(r => {
      if (!r || !sent.has(r.txId)) { problems.push("an answer for a transaction that was not sent"); return; }
      if (got.has(r.txId)) { problems.push("two answers for one transaction"); got.set(r.txId, { txId: r.txId, outcome: "retry", code: "AMBIGUOUS", message: "The server answered this scan twice." }); return; }
      if (!OUTCOMES[r.outcome]) { got.set(r.txId, { txId: r.txId, outcome: "retry", code: "UNKNOWN_STATUS", message: "The server gave an unknown status." }); return; }
      got.set(r.txId, r);
    });
    return { got: got, problems: problems };
  }

  // write one transaction's result; returns the new state
  async function applyResult(row, r, attemptAt) {
    const attempts = (row.attempts || 0) + (r.notAttempted ? 0 : 1);
    let change, outcome = r.outcome;
    if (outcome === "accepted" || outcome === "duplicate") {
      change = { state: outcome === "accepted" ? "synced" : "duplicate", attempts: attempts, lastAttemptAt: attemptAt, lastError: "", lastErrorNet: false, lastCode: r.code || "", serverRef: r.serverRef || "", syncedAt: new Date().toISOString(), nextAttemptAt: 0, adapter: adapter.name };
    } else if (outcome === "rejected") {
      change = { state: "rejected", attempts: attempts, lastAttemptAt: attemptAt, lastError: r.message || "Refused by the server.", lastErrorNet: false, lastCode: r.code || "", nextAttemptAt: 0, adapter: adapter.name };
    } else if (r.notAttempted) {
      change = { state: row.state === "sending" ? (row.attempts ? "failed" : "pending") : row.state };
    } else {
      change = { state: "failed", attempts: attempts, lastAttemptAt: attemptAt, lastError: r.message || "Not sent.", lastErrorNet: !!r.net, lastCode: r.code || "", nextAttemptAt: attemptAt + backoffMs(attempts), adapter: adapter.name };
    }
    await CoaLocal.updateQueue(row.txId, change, r.notAttempted ? null : { kind: "tx", outcome: outcome, code: r.code || "", message: r.message || "" });
    if (typeof coaRecentConfirm_ === "function" && !r.notAttempted) {      // the recent-scans line of this transaction, if it is on screen
      if (change.state === "synced") coaRecentConfirm_(row.txId, "ok", "Sent to the server");
      else if (change.state === "duplicate") coaRecentConfirm_(row.txId, "dup", "Already recorded by the server");
      else if (change.state === "rejected") coaRecentConfirm_(row.txId, "error", String(r.message || "Refused").slice(0, 40));
    }
    return change.state;
  }

  // send a set of rows (already in "sending"); returns per-transaction results
  async function sendRows(rows) {
    const txs = await CoaLocal.getTransactions(rows.map(r => r.txId));
    const items = rows.map((r, i) => ({ row: r, tx: txs[i] })).filter(i => i.tx);
    const at = Date.now();
    let answer = null, failure = null;
    try { answer = await adapter.submit(items); } catch (e) { failure = e; }
    const out = [];
    if (failure) {
      const net = isNetErr(failure);
      for (const it of items) {
        const r = { txId: it.tx.txId, outcome: "retry", net: net, code: net ? "NETWORK" : failure.invalid ? "INVALID_RESPONSE" : failure.http ? "HTTP" + failure.http : "ERROR", message: net ? "The server could not be reached." : String(failure.message || failure).slice(0, 200), notAttempted: !!failure.manualOnly || !!failure.config };
        out.push(Object.assign(r, { state: await applyResult(it.row, r, at) }));
      }
      if (failure.invalid || failure.config || failure.http) await CoaLocal.addLog("error", { outcome: failure.invalid ? "invalid-response" : failure.config ? "configuration" : "http", message: String(failure.message) });
      return { results: out, net: net, failure: failure };
    }
    const chk = checkResults(items, answer);
    if (chk.problems.length) await CoaLocal.addLog("error", { outcome: "response-problem", message: chk.problems.slice(0, 3).join("; ") });
    let netSeen = false;
    for (const it of items) {
      let r = chk.got.get(it.tx.txId);
      if (!r) r = { txId: it.tx.txId, outcome: "retry", code: "NO_ANSWER", message: "The server did not answer this scan.", notAttempted: netSeen };
      if (r.net) netSeen = true;
      out.push(Object.assign({}, r, { state: await applyResult(it.row, r, at) }));
    }
    return { results: out, net: netSeen };
  }

  async function withLock(fn) {
    if (navigator.locks && navigator.locks.request) {
      return navigator.locks.request("coa-scanner-sync", { ifAvailable: true }, lock => (lock ? fn() : { busy: true }));
    }
    if (running) return { busy: true };
    return fn();
  }

  function accepts(tx) { return !!tx && adapter.accepts(tx); }

  // One synchronization run. opts.manual: ignore the retry times (a coordinator pressed Sync Now).
  async function run(opts) {
    opts = opts || {};
    if (!adapter.network) return { skipped: "file", adapter: adapter.name };
    if (!CoaLocal.isReady()) return { skipped: "not-ready" };
    if (!navigator.onLine) return { skipped: "offline" };
    const res = await withLock(async () => {
      running = true; emit();
      const sum = { adapter: adapter.name, manual: !!opts.manual, startedAt: Date.now(), sent: 0, accepted: 0, duplicate: 0, rejected: 0, failed: 0, batches: 0, stoppedBy: "" };
      try {
        await CoaLocal.releaseStale();
        const deadline = Date.now() + 120000;            // one run never takes more than two minutes
        for (;;) {
          const now = Date.now();
          const due = (await CoaLocal.queueRows(["pending", "failed"])).filter(r => opts.manual || !r.nextAttemptAt || r.nextAttemptAt <= now)
            .sort((a, b) => a.capturedAtMs - b.capturedAtMs);
          const txs = await CoaLocal.getTransactions(due.map(r => r.txId));
          const batch = due.filter((r, i) => accepts(txs[i])).filter(r => !sum.tried || !sum.tried.has(r.txId)).slice(0, BATCH);
          if (!batch.length) break;
          sum.tried = sum.tried || new Set(); batch.forEach(r => sum.tried.add(r.txId));
          for (const r of batch) await CoaLocal.updateQueue(r.txId, { state: "sending", lastAttemptAt: Date.now() });
          await CoaLocal.refreshMirror(); emit();
          const out = await sendRows(batch.map(r => Object.assign({}, r, { state: "sending" })));
          sum.batches++;
          out.results.forEach(r => {
            if (r.notAttempted) return;
            sum.sent++;
            if (r.state === "synced") sum.accepted++; else if (r.state === "duplicate") sum.duplicate++; else if (r.state === "rejected") sum.rejected++; else sum.failed++;
          });
          await CoaLocal.refreshMirror(); emit();
          if (out.net || (out.failure && !out.failure.invalid)) { sum.stoppedBy = out.net ? "network" : "error"; break; }
          if (Date.now() > deadline) { sum.stoppedBy = "time"; break; }
        }
      } finally {
        running = false;
        delete sum.tried;
        sum.finishedAt = Date.now();
        lastRun = sum;
        if (sum.sent || opts.manual) await CoaLocal.addLog("run", { outcome: sum.stoppedBy || "done", message: `${sum.sent} sent: ${sum.accepted} accepted, ${sum.duplicate} already recorded, ${sum.rejected} rejected, ${sum.failed} to retry`, data: sum });
        await CoaLocal.refreshMirror(); emit();
      }
      runSubs.forEach(f => { try { f(sum); } catch (e) { /* reporter */ } });   // the interface reports every run (automatic or manual)
      return sum;
    });
    schedule();
    return res;
  }

  // The live path: a scan just written as "sending" is sent at once, so the door shows the server's answer.
  async function sendNow(txId) {
    if (!adapter.network) { await CoaLocal.updateQueue(txId, { state: "pending" }); await CoaLocal.refreshMirror(); return { outcome: "queued", reason: "file" }; }
    const rows = await CoaLocal.queueRows(["sending"]);
    const row = rows.find(r => r.txId === txId);
    if (!row) return { outcome: "queued", reason: "missing" };
    const tx = (await CoaLocal.getTransactions([txId]))[0];
    if (!accepts(tx)) { await CoaLocal.updateQueue(txId, { state: "pending" }); await CoaLocal.refreshMirror(); return { outcome: "queued", reason: "foreign" }; }
    const out = await sendRows([row]);
    const r = out.results[0] || { outcome: "retry" };
    if (r.state === "rejected") await CoaLocal.updateQueue(txId, { ack: true });   // the operator sees this refusal on the card now
    await CoaLocal.refreshMirror(); emit();
    schedule();
    return r;
  }

  // the next automatic run: at the earliest retry time of a failed row (and at least every 60 s while anything waits)
  async function schedule() {
    clearTimeout(timer); timer = null;
    if (!adapter.network || !CoaLocal.isReady()) return;
    let rows = []; try { rows = await CoaLocal.queueRows(["pending", "failed"]); } catch (e) { return; }
    if (!rows.length) return;
    const now = Date.now(), next = rows.reduce((m, r) => Math.min(m, r.nextAttemptAt && r.nextAttemptAt > now ? r.nextAttemptAt : now), Infinity);
    timer = setTimeout(() => run().catch(() => {}), Math.max(1000, Math.min(60000, next - now)));
  }

  function start() {
    window.addEventListener("online", () => run().catch(() => {}));
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") run().catch(() => {}); });
    run().catch(() => {});
  }

  window.CoaSync = {
    ADAPTER: adapter.name, adapterLabel: adapter.label, network: adapter.network, BATCH: BATCH,
    run: run, sendNow: sendNow, start: start, schedule: schedule, accepts: accepts, isRunning: () => running, lastRun: () => lastRun,
    onChange: f => subs.push(f), onRun: f => runSubs.push(f), backoffMs: backoffMs, checkResults: checkResults, _adapters: adapters
  };
})();
