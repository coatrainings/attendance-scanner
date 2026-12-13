// A pretend training server for the interface tests. SYNTHETIC DATA ONLY: no real person, office or code.
// It answers the same requests the scanner sends to the Google Apps Script web app.
const PEOPLE = {
  "14": { c: "K7Q2", name: "Juan Dela Cruz", office: "Sample Regional Office" },
  "15": { c: "AB12", name: "Maria Santos", office: "Sample Provincial Office" },
  "16": { c: "ZX90", name: "Pedro Reyes", office: "Sample City Office" },
  "17": { c: "QW34", name: "Ana Lim", office: "Sample District Office" }
};
const PIN = "1234";
function makeBackend() {
  const st = { online: true, logged: new Set(), scans: [], failNext: 0, serverError: false, calls: [] };
  const json = (route, body, status) => route.fulfill({ status: status || 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify(body) });
  async function handle(route) {
    const req = route.request();
    if (!st.online) return route.abort("internetdisconnected");
    if (req.method() === "GET") {
      if (/assets=1/.test(req.url())) return json(route, { assets: { rev: "r1" } });
      const nm = new Date().getHours() * 60 + new Date().getMinutes();
      return json(route, { title: "Sample Seminar on Government Auditing Standards", schedule: "Log-in 8:00 AM \u2022 Log-out 5:00 PM", present: st.logged.size, total: 26,
        program: [{ s: nm - 30, e: nm + 60, t: "Session 3: Internal Control (Sample)", rp: "Sample Resource Person" }],
        theme: { night: "off" } });
    }
    let b = {}; try { b = JSON.parse(req.postData() || "{}"); } catch (e) { /* none */ }
    st.calls.push(b);
    if (st.serverError) return json(route, { status: "error", message: "Server is busy. Try again." });
    if (b.action) {
      if (b.action === "ping") return json(route, { status: "success" });
      if (b.pin !== PIN) return json(route, { status: "error", code: "PIN", message: "Incorrect security code." });
      if (b.action === "listParticipants") return json(route, { status: "success", participants: Object.keys(PEOPLE).map(i => ({ id: i, name: PEOPLE[i].name, office: PEOPLE[i].office })) });
      if (b.action === "roster") return json(route, { status: "success", key: "k", exp: Date.now() + 86400000, list: Object.keys(PEOPLE).map(i => ({ i: i, c: PEOPLE[i].c, n: PEOPLE[i].name, o: PEOPLE[i].office })) });
      if (b.action === "dayStatus") return json(route, { status: "success", day: { date: "Sample Day 1", slots: [{ label: "Morning Log-In", time: "8:02 AM" }, { label: "Lunch Log-Out", time: "" }] } });
      if (b.action === "manualCheckIn") { st.logged.add(b.id); return json(route, { status: "success", message: "Welcome, <strong>" + PEOPLE[b.id].name + "</strong>!", person: { id: b.id, name: PEOPLE[b.id].name, office: PEOPLE[b.id].office } }); }
      return json(route, { status: "error", message: "Not supported by the test server." });
    }
    const m = /^(\d+)-([A-Z0-9]{4})$/.exec(String(b.id || "")), who = m && PEOPLE[m[1]];
    if (!m) { const p = PEOPLE[String(b.id)]; if (p) { st.logged.add(b.id); return json(route, { status: "success", message: "Welcome, <strong>" + p.name + "</strong>!", person: { id: b.id, name: p.name, office: p.office } }); } return json(route, { status: "error", message: "ID Not Found in Masterlist: " + b.id }); }
    if (!who) return json(route, { status: "error", message: "ID Not Found in Masterlist: " + m[1] });
    if (who.c !== m[2]) return json(route, { status: "error", message: "This QR code is not valid for this training." });
    if (st.logged.has(m[1])) return json(route, { status: "error", message: "Already Logged!<br>" + who.name + " already logged at 8:03 AM." });
    st.logged.add(m[1]); st.scans.push(b);
    const late = m[1] === "16" ? { at: "8:42 AM", start: "8:00 AM", note: "" } : undefined;
    return json(route, { status: "success", message: "Welcome, <strong>" + who.name + "</strong>!", person: { id: m[1], name: who.name, office: who.office, when: new Date().toISOString() }, late: late });
  }
  return { st, handle, PEOPLE, PIN };
}
module.exports = { makeBackend };
