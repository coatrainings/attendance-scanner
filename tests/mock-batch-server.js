// A pretend batch backend for the Phase 3 "test" adapter. SYNTHETIC DATA ONLY. It is NOT a design of the real backend:
// it implements the request/answer contract of SCANNER_SYNC_SPECIFICATION.md §5 so the engine can be tested.
//   - idempotent by Scan Key: a Scan Key it already holds is answered "duplicate", never stored twice
//   - st.rejectNos / st.errorNos: participant numbers answered "rejected" / "error" (per transaction)
//   - st.loseAnswer = n: the next n batches are stored, then answered HTTP 500 (the answer is "lost")
//   - st.invalid: answer with a wrong batch ID; st.online = false: drop the connection; st.delayMs: slow answers
function makeBatchServer() {
  const st = { online: true, records: new Map(), received: [], batches: [], rejectNos: new Set(), errorNos: new Set(), loseAnswer: 0, invalid: false, delayMs: 0 };
  function cors(res) { res.setHeader("access-control-allow-origin", "*"); res.setHeader("access-control-allow-headers", "content-type"); res.setHeader("access-control-allow-methods", "POST, OPTIONS"); }
  function handle(req, res) {
    cors(res);
    if (req.method === "OPTIONS") { res.writeHead(204); return res.end(); }
    if (!st.online) { req.socket.destroy(); return; }
    let body = ""; req.on("data", c => { body += c; });
    req.on("end", () => setTimeout(() => {
      let b; try { b = JSON.parse(body); } catch (e) { res.writeHead(400); return res.end("bad json"); }
      const txs = Array.isArray(b.transactions) ? b.transactions : [];
      st.batches.push(txs.map(t => t.scanKey));
      const results = txs.map(t => {
        st.received.push(t);
        if (!t.scanKey || !t.txId) return { txId: t.txId, status: "rejected", code: "MISSING_KEY", message: "Scan Key missing." };
        if (st.records.has(t.scanKey)) return { txId: t.txId, status: "duplicate", code: "ALREADY_RECORDED", message: "Already recorded.", serverRef: st.records.get(t.scanKey) };
        if (st.rejectNos.has(String(t.participantNo))) return { txId: t.txId, status: "rejected", code: "NOT_IN_LIST", message: "Participant not registered for this training." };
        if (st.errorNos.has(String(t.participantNo))) return { txId: t.txId, status: "error", code: "TEMPORARY", message: "Temporary problem; try again." };
        const ref = "LOG-" + t.trainingId + "-" + (st.records.size + 1);
        st.records.set(t.scanKey, ref);
        return { txId: t.txId, status: "accepted", code: "OK", message: "Recorded.", serverRef: ref };
      });
      if (st.loseAnswer > 0) { st.loseAnswer--; res.writeHead(500, { "content-type": "application/json" }); return res.end("{}"); }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ schemaVersion: 1, batchId: st.invalid ? "00000000-0000-4000-8000-000000000000" : b.batchId, results: results }));
    }, st.delayMs));
  }
  return { st, handle };
}
module.exports = { makeBatchServer };
