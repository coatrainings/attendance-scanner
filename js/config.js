// ====================================================
// SCANNER SETTINGS (branding and version)
// Loaded before script.js. Nothing here is a secret: this file is public.
//
// Branding is NEUTRAL by default. Nothing in the code names an office or an agency.
// The two logos and the line under the title can be set in either place:
//   1. here (a path inside this folder, or a data: picture), the same for every training; or
//   2. in the training's sheet (Customize Scanner), which overrides this file for that training.
// Leave a value empty to show nothing.
// ====================================================
window.COA_SCANNER_CONFIG = {
  // The application version shown in the header and the status bar.
  // When any file of the scanner changes, raise this AND COA_CACHE in sw.js.
  version: "3.0.0-dev",
  releaseDate: "2026-12-13",

  appName: "Training Attendance Scanner",

  // The line under the seminar title (for example the name of the office running the training).
  subtitle: "",

  // The left logo (the office running the training) and the right logo (the partner agency).
  // Example: "assets/logos/my-office.png". Empty = no logo.
  logos: { office: "", agency: "" },
  logoAlt: { office: "Office logo", agency: "Partner agency logo" },

  // ---- Phase 3: where scans are sent (js/sync.js). NOT taken from the link: only this file decides.
  //   "prototype"  the Google Apps Script web app of the training link (test data only; the default, as before)
  //   "test"       a local test server: testUrl must be http://localhost or http://127.0.0.1 (never production)
  //   "file"       no network: scans are handed over as a Scan File (file exchange, SCANNER_FILE_EXCHANGE_SPEC.md)
  // A Microsoft 365 (Graph) adapter does not exist yet: it needs ITO's authorization (AD-03 A, AD-16).
  backend: {
    adapter: "prototype",
    testUrl: "http://127.0.0.1:8787/api/attendance/batch",
    batchSize: 25,            // transactions per request (the prototype adapter still sends them one by one)
    requestTimeoutMs: 15000   // a request that takes longer counts as "not reachable" and is retried
  },

  // ---- Phase 3: local checks (js/local.js)
  attendance: {
    duplicateWindowSec: 300   // a second scan of the same participant, same mode and session within 5 minutes is "Already Scanned"
  }
};
