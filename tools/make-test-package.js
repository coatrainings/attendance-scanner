#!/usr/bin/env node
// Makes a SYNTHETIC training package for testing the scanner (format: SCANNER_SYNC_SPECIFICATION.md §2).
// SYNTHETIC DATA ONLY: invented names and offices. Never use this tool with real participants: the real package is to
// be produced from SharePoint by an Office Script once the owners (and ITO, where needed) have approved it.
//
//   node tools/make-test-package.js [--participants 30] [--days 2026-12-14,2026-12-15] [--today] [--training T-TEST-001]
//        [--expires-days 7] [--sessions] [--passphrase "words"] [--out package.json] [--codes codes.csv]
//
// --codes writes the synthetic QR texts ("14-K7Q2") to a separate file, for printing test QR codes.
// --passphrase encrypts the package (PBKDF2-SHA-256, 310,000 iterations, AES-GCM-256), as the scanner expects.
"use strict";
const crypto = require("crypto"), fs = require("fs");

function arg(name, dflt) { const i = process.argv.indexOf("--" + name); if (i < 0) return dflt; const v = process.argv[i + 1]; return v === undefined || v.startsWith("--") ? true : v; }
const FIRST = ["Ana", "Ben", "Carla", "Dino", "Elsa", "Fely", "Gino", "Hana", "Ivan", "Joy", "Karl", "Lea", "Migs", "Nina", "Oscar", "Pia", "Quin", "Rina", "Sam", "Tess"];
const LAST = ["Sample", "Testa", "Demo", "Halimbawa", "Example", "Mock", "Trial", "Placeholder"];
const ALPH = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function code4() { let s = ""; const b = crypto.randomBytes(4); for (let i = 0; i < 4; i++) s += ALPH[b[i] % ALPH.length]; return s; }
const sha256 = t => crypto.createHash("sha256").update(t, "utf8").digest("hex");
function manilaDay(offsetDays) { const d = new Date(Date.now() + 8 * 3600000 + (offsetDays || 0) * 86400000); return d.toISOString().slice(0, 10); }

function build(opts) {
  const n = Number(opts.participants || 30);
  const days = opts.days ? String(opts.days).split(",") : [manilaDay(0), manilaDay(1)];
  const salt = crypto.randomBytes(24).toString("base64url");
  const now = new Date();
  const people = [], codes = [];
  for (let i = 1; i <= n; i++) {
    const no = String(i), c = opts.fixedCodes && opts.fixedCodes[no] ? opts.fixedCodes[no] : code4();
    people.push({ n: no, name: FIRST[(i - 1) % FIRST.length] + " " + LAST[(i - 1) % LAST.length] + " (Synthetic " + i + ")", office: "Sample Office " + (1 + (i % 5)), h: sha256(salt + "|" + no + "|" + c) });
    codes.push({ n: no, qr: no + "-" + c });
  }
  const body = {
    format: "coa-scanner-package", version: 1, trainingId: String(opts.training || "T-TEST-001"), title: "Synthetic Test Training (Not Real Data)", office: "SAMPLE",
    days: days, tz: "+08:00", generatedAt: now.toISOString(), expiresAt: new Date(now.getTime() + Number(opts.expiresDays == null ? 7 : opts.expiresDays) * 86400000).toISOString(),
    codeCheck: "sha256-salted", salt: salt, participants: people
  };
  if (opts.sessions) body.sessions = days.flatMap((d, i) => [{ id: "D" + (i + 1) + "-AM", date: d, label: "Day " + (i + 1) + " Morning", start: "00:00", end: "12:00" }, { id: "D" + (i + 1) + "-PM", date: d, label: "Day " + (i + 1) + " Afternoon", start: "12:00", end: "23:59" }]);
  return { body: body, codes: codes };
}

function encrypt(body, passphrase, iterations) {
  const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12), it = iterations || 310000;
  const key = crypto.pbkdf2Sync(Buffer.from(passphrase, "utf8"), salt, it, 32, "sha256");
  const aad = Buffer.from(JSON.stringify({ trainingId: body.trainingId, expiresAt: body.expiresAt }), "utf8");
  const c = crypto.createCipheriv("aes-256-gcm", key, iv); c.setAAD(aad);
  const enc = Buffer.concat([c.update(JSON.stringify(body), "utf8"), c.final(), c.getAuthTag()]);   // Web Crypto expects the tag at the end
  return { format: "coa-scanner-package-encrypted", version: 1, trainingId: body.trainingId, expiresAt: body.expiresAt,
    kdf: { name: "PBKDF2", hash: "SHA-256", iterations: it, salt: salt.toString("base64") }, cipher: { name: "AES-GCM", iv: iv.toString("base64") }, data: enc.toString("base64") };
}

module.exports = { build, encrypt };

if (require.main === module) {
  const opts = { participants: arg("participants", 30), days: arg("days", ""), training: arg("training", "T-TEST-001"), expiresDays: arg("expires-days", 7), sessions: !!arg("sessions", false) };
  const { body, codes } = build(opts);
  const pass = arg("passphrase", "");
  const out = pass ? encrypt(body, String(pass)) : body;
  const text = JSON.stringify(out, null, 2);
  const file = arg("out", "");
  if (file) fs.writeFileSync(String(file), text); else process.stdout.write(text + "\n");
  const cf = arg("codes", "");
  if (cf) fs.writeFileSync(String(cf), "ParticipantNo,QrText\n" + codes.map(c => c.n + "," + c.qr).join("\n") + "\n");
  if (file) console.error("Synthetic package written: " + file + (pass ? " (encrypted)" : "") + ", " + body.participants.length + " participants, days " + body.days.join(", "));
}
