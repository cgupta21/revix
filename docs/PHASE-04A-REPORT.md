# PAPERFORGE Phase 04A Report — Watermarks, Headers, Footers and Page Numbers

**Status:** **COMPLETE / ACCEPTED (`v0.4.0`, Phases 04A and 04A.1)**

Phase 04A implements local PDF watermarks (text and image), headers, footers, page numbering, dynamic plain-text fields, page scopes, and a Customize management workspace on top of the accepted `v0.3.2` baseline.

---

## 1. Implemented Features

- **Text Watermarks (`src/pdf/customization/layout.js`, `pdf-export.js`)**:
  - Standard 14 fonts (`Helvetica`, `Times`, `Courier` with bold/italic), font size, WinAnsi encoding validation, color, opacity, rotation, scale, proportional page scaling, 9-point alignment + X/Y offsets, foreground/background stream placement, single or bounded tiled repetition, and live SVG preview.
- **Image Watermarks (`src/pdf/customization/store.js`, `customize-ui.js`)**:
  - Local PNG, JPEG, and WebP import (reusing `decodeAndNormalizeImage` from `src/pdf/editor/editor-ui.js` and `ContentObjectStore` image asset registry for cross-page and undo/redo binary deduplication), aspect-ratio preservation, opacity, rotation, 9-point alignment, foreground/background placement, and single/tiled repetition.
- **Headers & Footers**:
  - Independent header and footer rules with Left, Center, and Right slots, horizontal margins, top/bottom edge offsets, optional separator lines (color and thickness), and atomic overlap / insufficient-space validation (`layout_overlap`, `insufficient_space`).
- **Page Numbering & Dynamic Fields (`src/pdf/customization/dynamic-fields.js`)**:
  - Formats: `decimal` (`1, 2, 3`), `roman-upper` (`I, II, III`), `roman-lower` (`i, ii, iii`), `alpha-upper` (`A, B, C`), `alpha-lower` (`a, b, c`).
  - Custom starting number, prefix/suffix, `Page X of Y`, header/footer/custom 9-point placement, `position` vs `sequential` numbering modes, and plain-text placeholders (`{{page}}`, `{{total}}`, `{{filename}}`, `{{date}}` with session-consistent date).
- **Customize Workspace & Management (`src/pdf/customization/customize-ui.js`)**:
  - Dedicated Customize mode (`#pdf-customize-toggle`, `#pdf-mode-customize`) with `#pdf-customize-toolbar`, `#pdf-customize-sidebar`, `#pdf-customization-layer`, rule list (enable/disable, select/edit, duplicate, reorder up/down, remove), and `DocumentHistory` integration.

---

## 2. Page Scope, Numbering & Export Semantics

- **Page Scopes**: `all`, `current`, `selected`, `odd`, `even`, `range` (custom ranges), and `exclude` (all pages except specified ranges). `current` and `selected` bind to `trackedPageIds` (stable page IDs) so they follow pages across reordering and duplication; `all`, `odd`, `even`, `range`, and `exclude` evaluate against current document order.
- **Background vs. Foreground Layering**: Background watermarks are written into an isolated PDF content stream wrapped with `q ... Q` and prepended before existing page `/Contents` via `pdfPage.node.wrapContentStreams(...)`. Foreground customizations append after existing page content. Opaque original page backgrounds may visually obscure background watermarks.
- **Extract & Split**: By default (`preserveSourceNumbers = true`), extracted and split PDFs preserve the page numbers visible in the source document.

---

## 3. Resource & Security Limits (`src/pdf/customization/limits.js`)

| Limit                         | Value          | Purpose                                            |
| ----------------------------- | -------------- | -------------------------------------------------- |
| `maxCustomizations`           | `100`          | Bound active customization rule records            |
| `maxTextLength`               | `500`          | Bound template text length                         |
| `maxExpandedTextLength`       | `1000`         | Bound expanded dynamic placeholder output          |
| `minFontSize` / `maxFontSize` | `6` / `200 pt` | Valid PDF font size range                          |
| `minTileSpacingPt`            | `24 pt`        | Prevent tiny spacing from causing unbounded tiling |
| `maxTilesPerPage`             | `200`          | Cap generated tiled placements per page            |
| `maxPlacementsPerDocument`    | `5000`         | Cap aggregate placements per document              |

---

## 4. Changed and Created Files

### Created

- `src/pdf/customization/limits.js`
- `src/pdf/customization/dynamic-fields.js`
- `src/pdf/customization/store.js`
- `src/pdf/customization/layout.js`
- `src/pdf/customization/svg-preview.js`
- `src/pdf/customization/pdf-export.js`
- `src/pdf/customization/customize-ui.js`
- `tests/pdf-customization.test.mjs` (`6` unit tests)
- `tests/e2e/phase04a.spec.mjs` (`12` Playwright tests, not yet executed)
- `docs/PHASE-04A-REPORT.md`

### Modified

- `src/pdf/editor/editor-ui.js` (exported `decodeAndNormalizeImage`)
- `src/pdf/history.js` (snapshot, state-key, memory-estimate, and asset-retention integration)
- `src/pdf/processor.js` (integrated `CustomizationStore` into `exportBytes`, `extractPages`, `splitDocument`)
- `src/pdf/workspace-session.js` (integrated `CustomizationStore`, `#customizeMode`, atomic validation, undo/redo, page sync)
- `src/app.js` (wired `createCustomizationController`, `#pdf-customization-layer`, `#pdf-customize-toggle`, `#pdf-mode-customize`)
- `src/styles.css`
- `index.html`
- `README.md`
- `docs/DEVELOPMENT-ROADMAP.md`

---

## 5. Known Limitations

- Exported watermarks, headers, footers, and page numbers become permanent PDF content and are not independently editable as PaperForge customization records after reopening.
- PaperForge does not claim to detect or remove arbitrary pre-existing watermarks, headers, or footers from imported PDFs.
- Watermarks are visual overlays and do not constitute copy protection, secure redaction, or DRM.
- Standard 14 fonts validate against WinAnsi (CP1252); characters outside WinAnsi are rejected explicitly.

---

## 6. Phase 04A.1 Stabilization — Customization Visibility & Workspace Lifecycle

- **Latest Owner Browser Results (Pre-04A.1)**:
  - Unit tests: `52/52` passed; Chromium: `38/39` passed; Firefox: `37/39` passed; WebKit: `38/39` passed; Browser total: `113/117` passed; Combined total: `165/169` passed across `91` unique test cases.
- **Confirmed Root Causes & Fixes**:
  1. **Customization Toggle Visibility (`tests/e2e/phase04a.spec.mjs:197`, Chromium/Firefox/WebKit)**:
     - _Confirmed Cause_: `customize-ui.js` (`renderPreview()`) always synthesized a `'preview-draft'` candidate when `selectedCustomizationId` was `null` (such as after removing a duplicated rule) and `readSpecFromForm()` hardcoded `enabled: true`. Unchecking the remaining rule's checkbox disabled the committed rule, yet `renderPreview()` still rendered the uncommitted `'preview-draft'` `<text>` element.
     - _Fix_: Added `hasDraftPreview` tracking in `src/pdf/customization/customize-ui.js` (enabled only while actively editing form controls; cleared on Apply, Remove, Reset, and checkbox toggle), preserved `existing.enabled` in `readSpecFromForm()`, and marked draft preview elements explicitly with `data-cust-draft="true"` in `src/pdf/customization/svg-preview.js`. Added a unit test in `tests/pdf-customization.test.mjs` verifying disabled rules are excluded from layout and PDF export until re-enabled, and updated `tests/e2e/phase04a.spec.mjs` to verify both uncheck (`0`) and re-check (`1`).
  2. **Firefox Responsive Mode Activation (`tests/e2e/phase03b.spec.mjs:234`, Firefox)**:
     - _Confirmed Cause / Contributing Factors_: `src/app.js` did not expose an authoritative `#editor-viewer-body[data-pdf-ready="true"]` state or guard mode toggles against `isOpeningPdf` / stale `sessionGen` & `statusGeneration`; additionally, at `390x844` mobile viewport, `:root { scroll-behavior: smooth; }` causes Firefox to animate `scrollIntoView` during Playwright's `.click()` on below-the-fold `#pdf-mode-annotate`.
     - _Fix_: Added `data-pdf-ready="true"` on `#editor-viewer-body`, `isOpeningPdf` + `sessionGen` + `statusGeneration` guards in all four mode toggles in `src/app.js`, removed a duplicate `custExists` declaration in `src/pdf/workspace-session.js` caught by Vite/Rolldown, and updated `tests/e2e/phase03b.spec.mjs` & `tests/e2e/phase04a.spec.mjs` to wait for `#editor-viewer-body[data-pdf-ready="true"]` (and scroll `#pdf-mode-annotate` into view cleanly with `behavior: 'instant'` at `390x844`).

---

## 7. Final Acceptance Verification Summary

The accepted `v0.4.0` verification baseline totals **170/170 successful test executions across 92 unique test cases** (`53` unit tests + `117` full cross-browser executions). Eight targeted stabilization runs (`3` cross-browser customization management runs and `5` Firefox annotation workspace stability runs in `24.1s`) passed prior to or alongside the full regression and are excluded from the `170` cumulative baseline. While the full `117/117` cross-browser regression passed after the Phase 04A.1 readiness and scroll-stability fixes, intermittent timing-sensitive browser failures remain possible under extreme system load.

| Check                              | Scope / Command                                | Result                                                                           |
| ---------------------------------- | ---------------------------------------------- | -------------------------------------------------------------------------------- |
| Full Node.js unit suite            | `npm test`                                     | **53/53 passed** (`46` previous + `7` customization)                             |
| Customization unit tests           | `node --test tests/pdf-customization.test.mjs` | **7/7 passed**                                                                   |
| Chromium full regression           | Playwright Chromium                            | **39/39 passed** in `~1.1 minutes`                                               |
| Firefox full regression            | Playwright Firefox                             | **39/39 passed** in `~1.3 minutes`                                               |
| WebKit full regression             | Playwright WebKit                              | **39/39 passed** in `~1.2 minutes`                                               |
| Full browser regression total      | `npm run test:e2e`                             | **117/117 passed** (`81/81` previous + `36/36` Phase 04A)                        |
| Targeted customization (excluded)  | Chromium, Firefox, WebKit                      | **1/1 each** (`3/3` total, excluded from `170` baseline)                         |
| Targeted Firefox stability (excl.) | Firefox annotation workspace                   | **5/5 passed** in `24.1s` (excluded from `170` baseline)                         |
| Prettier formatting                | `npm run format:check`                         | **Passed** (`All matched files use Prettier code style!`)                        |
| Production build                   | `npm run build`                                | **Passed** in `380ms` (`215` modules; `1,072.89 kB` minified / `370.28 kB` gzip) |
| Dependency audit                   | `npm audit`                                    | **Passed** (`found 0 vulnerabilities`, Phase 03C.2; no dependency changes)       |

**Acceptance Decision**: Phase 04A and Phase 04A.1 are **COMPLETE / ACCEPTED** (`9 of 16` roadmap milestones complete — `56.25%`; next milestone: **Phase 04B — Signatures and PDF Forms**).
