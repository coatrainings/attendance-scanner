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
  version: "2.0.0",
  releaseDate: "2026-12-13",

  appName: "Training Attendance Scanner",

  // The line under the seminar title (for example the name of the office running the training).
  subtitle: "",

  // The left logo (the office running the training) and the right logo (the partner agency).
  // Example: "assets/logos/my-office.png". Empty = no logo.
  logos: { office: "", agency: "" },
  logoAlt: { office: "Office logo", agency: "Partner agency logo" }
};
