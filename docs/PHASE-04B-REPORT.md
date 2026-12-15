# PAPERFORGE Phase 04B Report — Signatures and PDF Forms

**Status:** **COMPLETE / ACCEPTED (`v0.4.1`, Phases 04B and 04B.1)**

Phase 04B implements local visual electronic signatures (drawn, typed, uploaded) and native PDF AcroForm detection, filling, field creation, validation, and interactive/flattened export on top of the accepted `v0.4.0` baseline.

---

## 1. Implemented Features & Architecture

- **Electronic Signatures (`src/pdf/signatures/`)**:
  - `limits.js`, `store.js` (`SignatureStore`), `pdf-export.js` (`drawSignaturesOnPdfPage`), `sign-fill-ui.js` (`createSignFillController`).
  - **Draw**: Bounded canvas pad (`320 × 120`) with pointer capture, undo stroke, clear, color, stroke width, automatic bounding box, and native vector PDF export.
  - **Type**: Custom name or initials using locally bundled Standard 14 fonts (`Times`, `Helvetica`, `Courier`), WinAnsi encoding validation, and selectable text export.
  - **Upload**: PNG, JPG, and WebP via `decodeAndNormalizeImage`, shared `ContentObjectStore` image asset deduplication, and `trimTransparentImageBounds()` helper.
  - **Lifecycle**: Reusable definitions stored in memory only (no `localStorage`/`IndexedDB`); separated from placed signature instances so removing a definition preserves existing placements.
- **PDF Forms (`src/pdf/forms/`)**:
  - `limits.js`, `detect.js` (`inspectPdfFormStructures`), `store.js` (`FormStore`), `pdf-export.js` (`applyFormsToPdfDocument`).
  - **Detection**: Detects `PDFTextField` (single/multiline), `PDFCheckBox`, `PDFRadioGroup`, `PDFDropdown`, `PDFOptionList`, multi-widget logical fields, `required` / `readOnly` flags, `maxLength`, `options`, XFA presence (`form.hasXFA()`), `/Sig` cryptographic signature fields, and unsupported field types. Never executes embedded PDF JavaScript or actions.
  - **Creation & Filling**: Create native AcroForm fields (`text`, `multiline`, `checkbox`, `radio`, `dropdown`, `listbox`), edit values with multi-widget synchronization, validate (`required`, `maxLength`, WinAnsi encoding, valid options, optional `email`/`number` rules), reset values, and navigate across pages.
  - **Export**: **Interactive** mode updates/creates native `AcroForm` fields and runs `form.updateFieldAppearances()`; **Flattened** mode runs `form.flatten({ updateFieldAppearances: true })` and blocks flattening on XFA, signed, or unsupported forms.

---

## 2. Electronic Signature & Form Limitations

- **Visual Electronic Signatures Only**: PaperForge does not implement cryptographic digital signatures, PKI certificates, identity verification, or trusted timestamps.
- **Existing Cryptographic Signatures**: Modifying or exporting a document with existing `/Sig` fields displays a warning banner and confirmation prompt before export, as modifications may invalidate existing cryptographic signatures.
- **XFA & Unsupported Structures**: XFA forms and unsupported AcroForm field types are detected and warned about, not silently converted; flattening is blocked when XFA, `/Sig`, or unsupported fields exist.
- **Page Organization & Geometry**: Duplicating a page creates unique field names (`_copy`) for PaperForge-created fields; Phase 03C resize protection for imported `/Widget` and `/Link` structures remains enforced.

---

## 3. Resource Limits

- **Signatures (`src/pdf/signatures/limits.js`)**: `maxDefinitions: 50`, `maxPlacementsPerPage: 50`, `maxPlacementsPerDocument: 500`, `maxStrokesPerSignature: 200`, `maxPointsPerStroke: 2000`, `maxTotalPointsPerSignature: 10000`, `maxTypedLength: 120`.
- **Forms (`src/pdf/forms/limits.js`)**: `maxFields: 500`, `maxWidgetsPerPage: 200`, `maxWidgetsPerDocument: 1000`, `maxFieldNameLength: 120`, `maxTextValueLength: 10000`, `maxOptionsPerField: 200`.

---

## 4. Changed and Created Files

### Created

- `src/pdf/signatures/limits.js`, `src/pdf/signatures/store.js`, `src/pdf/signatures/pdf-export.js`, `src/pdf/signatures/sign-fill-ui.js`
- `src/pdf/forms/limits.js`, `src/pdf/forms/detect.js`, `src/pdf/forms/store.js`, `src/pdf/forms/pdf-export.js`
- `tests/pdf-signatures.test.mjs` (`3` unit tests)
- `tests/pdf-forms.test.mjs` (`3` unit tests)
- `tests/e2e/phase04b.spec.mjs` (`7` Playwright test cases, not yet executed)
- `docs/PHASE-04B-REPORT.md`

### Modified

- `src/pdf/history.js`, `src/pdf/processor.js`, `src/pdf/workspace-session.js`, `src/app.js`, `src/styles.css`, `index.html`, `README.md`, `docs/DEVELOPMENT-ROADMAP.md`

---

## 5. Phase 04B.1 Stabilization — Form Placement & Widget Interaction

- **Latest Owner Browser Results (Pre-04B.1)**:
  - Unit tests: `59/59` passed; Chromium: `45/46` passed; Firefox: `44/46` passed; WebKit: `45/46` passed; Phase 04B browser executions: `17/21` passed; Combined total: `193/197` passed across `105` unique test cases.
- **Confirmed Root Causes & Fixes**:
  1. **Form Field Placement Interception (`tests/e2e/phase04b.spec.mjs:132–154`, Chromium/Firefox/WebKit)**:
     - _Confirmed Cause_: Failure artifact (`error-context.md`) confirmed `dropdown_5` succeeded (`Created dropdown field "dropdown_5"`), while the 6th placement (`listbox` at hardcoded `y = 420`) fell at the bottom edge of the `fit-page` rendered `#pdf-sign-layer` (~`336 × 435` CSS px), where `.editor-footer` intercepted pointer events.
     - _Fix_: Updated `tests/e2e/phase04b.spec.mjs` to compute non-overlapping placement coordinates relative to `layer.boundingBox()` across two columns, assert individual field creation (`#form-field-list .cust-item` count and `#editor-status`), and programmatically verify all 6 exported AcroForm fields via `PDFDocument.load()`.
  2. **Firefox Imported Checkbox Interaction (`tests/e2e/phase04b.spec.mjs:128`, Firefox)**:
     - _Confirmed Cause_: In `src/styles.css`, `.form-widget-box` had default `pointer-events: auto`, and at `fit-page` zoom an `18 × 18 pt` checkbox rendered at `~10 × 10` CSS px with `padding: 1px 3px` on `.form-widget-control` and Firefox's native checkbox margins, causing `.form-widget-box` to intercept pointer events.
     - _Fix (Production Code Modified)_: Set `pointer-events: none` on `.form-widget-box` and `pointer-events: auto; margin: 0; padding: 0;` on `.form-widget-control[type='checkbox']` / `[type='radio']` in `src/styles.css`, added `.form-widget-box.is-check` (`min-width: 14px; min-height: 14px`) in `src/pdf/signatures/sign-fill-ui.js`, and updated `tests/e2e/phase04b.spec.mjs` to verify exported `full_name` and `agree_terms` (`isChecked() === true`) programmatically.
- **Additional Regression Coverage (`tests/pdf-forms.test.mjs`)**:
  - Added `non-zero origin widget detection and checkbox toggle export roundtrip`.

---

## 6. Final Acceptance Verification Summary

The accepted `v0.4.1` verification baseline totals **198/198 successful test executions across 106 unique test cases (100% pass rate)**, comprising `60/60` Node.js unit tests and `138/138` full cross-browser Playwright executions. Repeated targeted Phase 04B.1 stabilization retests all passed and are excluded from the cumulative `198` baseline.

| Check                        | Scope / Command                                                      | Result                                                                           |
| ---------------------------- | -------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Full Node.js unit suite      | `npm test`                                                           | **60/60 passed** (`53` previous + `7` Phase 04B)                                 |
| Signature & form unit suites | `node --test tests/pdf-signatures.test.mjs tests/pdf-forms.test.mjs` | **7/7 passed** (`3` signature + `4` form)                                        |
| Chromium full regression     | Playwright Chromium                                                  | **46/46 passed** in `~1.2 minutes`                                               |
| Firefox full regression      | Playwright Firefox                                                   | **46/46 passed** in `~1.6 minutes`                                               |
| WebKit full regression       | Playwright WebKit                                                    | **46/46 passed** in `~1.4 minutes`                                               |
| Phase 04B browser executions | `tests/e2e/phase04b.spec.mjs`                                        | **21/21 passed** across Chromium, Firefox, and WebKit                            |
| Previous browser regression  | Phases 01–04A                                                        | **117/117 passed**                                                               |
| Targeted 04B.1 retests       | Chromium/Firefox/WebKit                                              | **All passed** (excluded from `198` baseline)                                    |
| Prettier formatting          | `npm run format:check`                                               | **Passed** (`All matched files use Prettier code style!`)                        |
| Production build             | `npm run build`                                                      | **Passed** in `444ms` (`223` modules; `1,120.70 kB` minified / `381.94 kB` gzip) |
| Dependency audit             | `npm audit`                                                          | **Passed** (`found 0 vulnerabilities`, Phase 03C.2; no dependency changes)       |

**Acceptance Decision**: Phase 04B and Phase 04B.1 are **COMPLETE / ACCEPTED** (`10 of 16` roadmap milestones complete — `62.5%`; next milestone: **Phase 05 — Image Editing Engine**).
