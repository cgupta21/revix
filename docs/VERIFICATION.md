# REVIX Verification & Acceptance Record

- **Current Release:** `v0.8.6` (`d635dcf659970934cfa878a2c79e1f9b5fafb583`)
- **Production URL:** `https://revix-app.pages.dev/`
- **Verified Production Hash (`offline-manifest.json`):** `08811b7a6aea840c4ec4c3558f821459`

---

## 1. Test Inventory & Verification Results

- **Unit Tests (`npm test`):** **153/153 passed** across `tests/*.test.mjs` (animation, document editor/elements/formats, image editor, OCR engine/integration/PDF, offline engine/isolation, PDF annotations/content-editor/customization/forms/geometry/history/organizer/processor/signatures, performance, security, and static analysis).
- **Static Analysis (`npm run check:static`):** `104` source files under `src/**/*.js`, `0` undeclared-identifier issues (`scripts/check-undeclared.mjs`).
- **Full Cross-Browser E2E Baseline (`v0.8.5`):** **419/419** combined executions (`152` unit + `89` Chromium + `89` Firefox + `89` WebKit).
- **Targeted `v0.8.6` Cross-Browser E2E (`phase07c.spec.mjs` + `phase08c.spec.mjs`):** **36/36** passed across Chromium, Firefox, and WebKit (including `PDF-to-OCR transfer supports current, selected, and all-page scopes without errors`).
- **Online Multilingual OCR Fixture Verification (`REVIX_ONLINE_OCR=1`):** Passed for English PNG/JPEG, Hindi (`hin`: `नमस्ते भारत`), and Kannada (`kan`: `ನಮಸ್ಕಾರ ಕರ್ನಾಟಕ`) on Chromium.
- **Formatting, Build & Dependency Audit:**
  - `npm run format:check`: passed
  - `git diff --check`: passed
  - `npm run build` + `node --check dist/sw.js`: passed
  - `npm audit`: `0` reported vulnerabilities

---

## 2. Performance Measurements (`node scripts/measure-perf.mjs`)

- **Initial JS (`assets/index-DYddwRFH.js`):** `53,468 B` raw (`17,403 B` gzip, `15,380 B` Brotli), `0` eager static editor imports, `18` lazy dynamic imports preserved
- **Initial CSS (`assets/index-D-DWcAZd.css`):** `45,004 B` raw (`8,799 B` gzip, `7,802 B` Brotli)
- **Offline Cache Groups (`58,130,287 B` total):**
  - `essential`: `46` files (`458,318 B`)
  - `editors`: `253` files (`9,362,335 B`)
  - `ocr`: `20` files (`48,309,634 B`)

---

## 3. Live Production Acceptance (`https://revix-app.pages.dev/`)

- **Version & Service Worker:** `version: "0.8.6"`, `releaseHash: "08811b7a6aea840c4ec4c3558f821459"`, active Service Worker registered, `0` unexpected browser/console errors.
- **Document Workspace (`v0.8.4`):** 500-block DOCX side-by-side layout, 5-tab ribbon, unclipped margins, Find & Replace, Outline navigation, tables, hyperlinks, `.txt` export, light/dark themes, tablet/mobile zero overflow, and offline editing verified.
- **PDF Thumbnails (`v0.8.5`):** 45-page PDF distinct non-white pixel verification (`nonWhite: 3396–3405`), preservation across all 5 editing modes, scroll prioritization, page navigation synchronization, rotation pixel-hash updates, and stale thumbnail cleanup on replacement verified.
- **OCR & PDF-to-OCR (`v0.8.5`–`v0.8.6`):** English PNG/JPEG, Hindi, Kannada, mixed native/scanned PDFs, searchable PDF native reopen, preprocessing, TXT export, Document Editor transfer + OCR re-entry, PDF-to-OCR `current`/`selected`/`all` scopes, offline English OCR, and `0` private cache leaks verified.

---

## 4. Known Limitations

- **Complex-Script PDF Export:** Document Editor and Searchable PDF exports bundle `LiberationSans` (supporting English, Extended Latin, Cyrillic, Greek, and NFC combining characters) and explicitly block lossy PDF export for complex scripts (Devanagari, Kannada, CJK, Arabic/RTL, Emoji), recommending `.html` or `.docx` instead.
- **DOCX Fidelity:** HTML-oriented DOCX import/export (`mammoth`-style XML parsing and `docx`) preserves core structure, formatting, tables, images, links, headers/footers, and layout, while advanced Word features (macros `.docm`, legacy `.doc`, tracked changes, SmartArt) are rejected or summarized with compatibility warnings.
- **Optional OCR Languages:** English (`eng`) is bundled locally for offline use; the other 20 languages download versioned `.traineddata.gz` models on demand from jsDelivr with SHA-256 verification before IndexedDB caching.
