# PAPERFORGE Phase 03C Report — Cropping and Page Resizing

**Verification status:** **COMPLETE / ACCEPTED (`v0.3.2`, Phases 03C and 03C.1–03C.6)**

Phase 03C implements non-destructive PDF cropping, bounded-resolution automatic whitespace detection, and page resizing with coordinated content, content-object, and annotation transformations on top of the accepted Phase 03B (`v0.3.1`) baseline. In accordance with the project verification policy, implementation and test creation are complete, Prettier formatting has been applied, and all test, build, and audit executions are left to the owner in PowerShell.

---

## 1. Implemented Functionality

- **Interactive Cropping (`src/pdf/geometry/crop-overlay.js`, `src/pdf/geometry/geometry-ui.js`)**:
  - Dedicated Crop & Resize mode (`#pdf-crop-toggle`, `#pdf-mode-crop`) with `#pdf-geometry-toolbar` and `#pdf-geometry-sidebar`.
  - Draggable SVG crop selection (`#pdf-crop-layer`) with darkened `evenodd` outer mask, optional rule-of-thirds guides, 8 corner/edge resize handles (`nw`, `n`, `ne`, `e`, `se`, `s`, `sw`, `w`), drag-to-move, optional aspect ratio lock, and live original/crop dimension readouts.
  - Numeric top, right, bottom, and left margin inputs synchronized with the interactive overlay, plus Apply, Cancel (`Escape`), and Reset controls.
- **Automatic Whitespace Detection (`src/pdf/geometry/auto-crop.js`)**:
  - Local bounded-resolution rendering (`maxAutoCropDimensionPx = 600`) that samples corner background pixels, detects non-background content bounds with configurable tolerance and padding, handles blank pages gracefully, and expands detected bounds to protect visible PaperForge content objects and annotations.
- **Page Resizing & Content Scaling (`src/pdf/geometry/limits.js`, `src/pdf/geometry/transforms.js`)**:
  - Presets: `Original size`, `A3`, `A4`, `A5`, `US Letter`, `US Legal`, `Tabloid`, and `Custom`.
  - Units: `pt`, `mm`, `cm`, and `in` with full internal precision in PDF points (`72 pt/in`).
  - Orientation (`portrait` / `landscape`), optional resize aspect lock, content scaling modes (`fit` default, `actual`, `fill`, `stretch` with explicit warning), and 9-point alignment (`top-left` through `bottom-right`).
- **Batch Operations, History & Export (`src/pdf/processor.js`, `src/pdf/workspace-session.js`, `src/pdf/history.js`)**:
  - Scope selector: `Current page`, `Selected pages`, `All pages`, and `Custom range`, with optional proportional batch cropping for mixed-size pages.
  - Atomic batch validation before mutating state or committing a single `DocumentHistory` entry.
  - Undoable geometry reset, export baseline tracking, and independent geometry state when duplicating, extracting, or splitting pages.

---

## 2. Geometry Architecture & Coordinate Mapping

- **PDF-Point Coordinate Space**: All page boxes (`MediaBox`, `CropBox`, `BleedBox`, `TrimBox`, `ArtBox`) and transformation matrices (`{ sx, sy, tx, ty }`) are stored in PDF points, independent of browser zoom (`25%`–`400%`), `Fit width`/`Fit page`, and device pixel ratio.
- **Non-Zero Origins & Rotation**: `boxes.js` (`computeCropBoxFromMargins`, `computeMarginsFromCropBox`, `constrainCropBox`) preserves non-zero `MediaBox`/`CropBox` origins. `SvgCropOverlay` maps between PDF page boxes and rendered viewport CSS coordinates using the current page dimensions and rotation.
- **Derived Preview Rendering**: When a page has pending/applied geometry modifications (`hasGeometryChanges`), `PdfWorkspaceSession.#resolveRenderDescriptor()` builds a lightweight single-page derived PDF via `buildSinglePageGeometryPdf()` so PDF.js renders the exact `MediaBox`, `CropBox`, transformed vector/text content, and `TextLayer` without coordinate drift.

---

## 3. Crop & Resize Semantics

- **Non-Destructive Cropping**: Cropping adjusts `CropBox` (constrained within `MediaBox`) without scaling page content. The UI and documentation explicitly note that cropped-out content remains in the PDF stream and may be recoverable; cropping is not a redaction tool.
- **Page Resizing vs. Rotation**: Resizing updates `MediaBox` (and `CropBox` / `BleedBox` / `TrimBox` / `ArtBox` when present) and applies a non-rasterizing affine content transformation (`scaleContent` + `translateContent`) rather than rotating page orientation metadata.

---

## 4. Transformation Strategy & Existing PDF Structure Compatibility

- **Original PDF Content**: `applyGeometryToPdfPage()` wraps existing page content streams with `pdf-lib`'s `scaleContent(sx, sy)` and `translateContent(tx, ty)` (`x' = sx * x + tx`, `y' = sy * y + ty`), keeping text selectable/searchable and vector graphics sharp.
- **PaperForge Objects & Annotations**: `ContentObjectStore.transformPageObjects()` and `AnnotationStore.transformPageAnnotations()` apply the exact same `{ sx, sy, tx, ty }` matrix to text boxes, images, shapes, ink strokes, text markup quadrilaterals, and sticky-note anchors—transforming each object once per resize.
- **Native PDF Annotations & Unsupported Structures**:
  - Supported native `/Annots` (`Rect`, `QuadPoints`, `InkList`) are transformed alongside page content.
  - `inspectPdfPageBoxes()` detects interactive `/Widget` (AcroForm) and `/Link` annotations (`hasUnsupportedInteractiveStructures`). Pages containing `/Widget` or `/Link` structures block content-scaling resizes with an explicit `GeometryError` instead of silently misaligning interactive fields or link targets.
  - Modifying a signed PDF invalidates any existing digital signature; PAPERFORGE does not claim signature preservation after geometry edits.

---

## 5. Export Behavior

- **Permanent Export, Extract & Split**: `PdfDocumentProcessor.buildAndValidatePdf()` applies page geometry before rendering PaperForge content objects and native/flattened annotations, then validates the resulting PDF with `PDFDocument.load()`. Extracted pages and split outputs inherit each page's intended `MediaBox`, `CropBox`, and content transformations.
- **Original Bytes**: Original loaded PDF bytes remain unmodified in the source registry for history, reset, and export baseline comparison.

---

## 6. Resource & Security Limits (`src/pdf/geometry/limits.js`)

| Limit                    | Value                 | Purpose                                                 |
| ------------------------ | --------------------- | ------------------------------------------------------- |
| `minPageDimensionPt`     | `36 pt` (`0.5 in`)    | Reject degenerate/zero-sized crop or resize dimensions  |
| `maxPageDimensionPt`     | `14400 pt` (`200 in`) | Enforce PDF specification-safe upper page size          |
| `minTransformScale`      | `0.05`                | Prevent near-zero singular scaling                      |
| `maxTransformScale`      | `20`                  | Prevent extreme coordinate overflow                     |
| `maxAutoCropDimensionPx` | `600 px`              | Bound raster preview memory during whitespace detection |

All numeric inputs reject `NaN`, `Infinity`, and negative dimensions. All processing remains 100% client-side with zero network uploads or telemetry.

---

## 7. Changed and Created Files

### Created

- `src/pdf/geometry/limits.js`
- `src/pdf/geometry/boxes.js`
- `src/pdf/geometry/transforms.js`
- `src/pdf/geometry/auto-crop.js`
- `src/pdf/geometry/crop-overlay.js`
- `src/pdf/geometry/pdf-geometry-export.js`
- `src/pdf/geometry/geometry-ui.js`
- `tests/pdf-geometry.test.mjs`
- `tests/e2e/phase03c.spec.mjs`
- `docs/PHASE-03C-REPORT.md`

### Modified

- `src/pdf/editor/objects.js`
- `src/pdf/annotations/store.js`
- `src/pdf/history.js`
- `src/pdf/processor.js`
- `src/pdf/workspace-session.js`
- `src/app.js`
- `src/styles.css`
- `index.html`
- `README.md`
- `docs/DEVELOPMENT-ROADMAP.md`

### Dependencies

- No new npm dependencies were introduced.

---

## 8. Tests Created (Not Yet Executed)

- **Unit tests (`tests/pdf-geometry.test.mjs`)**:
  - Standard page presets, portrait/landscape orientation, and `pt`/`mm`/`cm`/`in` unit conversion.
  - Page box validation, crop margin math, aspect ratio locking, and non-zero `MediaBox` origins.
  - Bounded whitespace detection (`detectWhitespaceBounds`) on tinted backgrounds and blank pages.
  - `Actual`, `Fit`, `Fill`, and `Stretch` resize transforms, 9-point alignment, and repeated transform precision.
  - `ContentObjectStore` and `AnnotationStore` synchronized transformation.
  - Non-destructive cropping, resizing, rotated pages, existing native `/Annot` preservation, PDF.js `TextLayer`/text extraction (`pdfjs-dist/legacy/build/pdf.mjs`, `standardFontDataUrl` ending in `/`, `loadingTask.destroy()`), extract, split, and geometry reset.
  - `/Widget` unsupported-structure detection and atomic rejection.
  - Mixed-size proportional batch crop, atomic batch failure rollback, page duplication independence, `DocumentHistory`, and export baseline tracking.
- **Browser tests (`tests/e2e/phase03c.spec.mjs`)**:
  - 11 focused Playwright test cases covering interactive crop handles & numeric margins, auto-crop preview/apply, presets/units/custom dimensions, scaling & 9-point alignment, batch crop & resize, undo/redo/reset, content/annotation preservation, zoom/rotation consistency, export & reopen verification, page duplication/organizer integration, and responsive layout/document switching.

---

## 9. Known Limitations

- Pages containing native interactive AcroForm `/Widget` or `/Link` annotations block content-scaling resize operations to avoid corrupting interactive hitboxes.
- Non-destructive `CropBox` cropping hides outer regions visually without redacting underlying PDF content streams.
- Modifying any page geometry invalidates existing cryptographic digital signatures.
- Phase 08 bundle optimization (`976.63 KB` minified / `344.72 KB` gzip baseline from Phase 03A) remains deferred to Phase 08.

---

## 10. Phase 03C.1 Stabilization — Targeted Syntax Correction

- **Confirmed Issue**: Prettier reported `SyntaxError: Duplicate private name #resolveRenderDescriptor. (1162:9)` in `src/pdf/workspace-session.js` caused by an accidentally duplicated `Geometry Operations (Phase 03C)` method block (covering `getTargetPageIdsForScope`, `applyCrop`, `applyResize`, `resetGeometry`, `detectAutoCrop`, and `#resolveRenderDescriptor`).
- **Resolution**: Inspected both blocks and all four `#resolveRenderDescriptor` call sites (`detectAutoCrop`, `renderCurrentPage`, `renderThumbnail`, `renderTextLayer`), verified all other Phase 03C classes for duplicate private declarations (none found), and removed the duplicate block while preserving geometry caching, asynchronous rendering, stale-session protection, and resource cleanup.

---

## 11. Phase 03C.2 Stabilization — Geometry Engine & Test Fixes

### Root Causes & Fixes (8 Geometry Failures)

1. **`tests/pdf-geometry.test.mjs:117` (`convertToPoints` & `GEOMETRY_LIMITS` names)**:
   - _Cause_: `limits.js` silently fell back to factor `1` for unknown units (`'px'`) and returned `NaN` rather than throwing `GeometryError`; the test also referenced `minPageDimensionPt`/`maxPageDimensionPt` instead of `minPageSizePt`/`maxPageSizePt`.
   - _Fix_: Updated `convertToPoints()` in `src/pdf/geometry/limits.js` to return `Number.NaN` for unknown units instead of silently treating them as `pt`, and updated `tests/pdf-geometry.test.mjs` to assert `Number.isNaN` for invalid unit/value conversions and `GeometryError` on `validateBox()`.
2. **`tests/pdf-geometry.test.mjs:165` (`constrainCropBox` aspect lock)**:
   - _Cause_: Test passed `{ aspectRatio: 1 }` instead of `{ lockAspect: true, targetRatio: 1 }`; additionally, `constrainCropBox()` in `src/pdf/geometry/boxes.js` could break `targetRatio` if clamping hit `minSize`.
   - _Fix_: Updated `constrainCropBox()` to preserve `targetRatio` when a dimension hits `minSize`, and updated the test options to `{ lockAspect: true, targetRatio: 1 }`.
3. **`tests/pdf-geometry.test.mjs:176` (`detectWhitespaceBounds` contract)**:
   - _Cause_: `detectWhitespaceBounds(rgbaData, { width, height, ... })` expects an options object and returns `{ isBlank, pxRect }`, whereas the test passed positional arguments; `detectWhitespaceBounds` also did not guard against `undefined` `width`/`height` via `Number.isFinite`.
   - _Fix_: Added `Number.isFinite(width)` / `Number.isFinite(height)` guards in `src/pdf/geometry/auto-crop.js` and aligned the test call/assertions to `{ width, height }` and `pxRect`.
4. **`tests/pdf-geometry.test.mjs:210` (`computeResizeTransform` contract)**:
   - _Cause_: Test passed positional arguments and asserted `.sx`/`.sy`/`.tx`/`.ty`, whereas `computeResizeTransform` takes `{ sourceBox, targetWidth, targetHeight, scalingMode, alignment }` and returns `{ scaleX, scaleY, translateX, translateY, ... }`.
   - _Fix_: Aligned test call and assertions to the actual production contract.
5. **`tests/pdf-geometry.test.mjs:306` (`AnnotationStore.transformPageAnnotations` & `getObject`/`getAnnotation`)**:
   - _Cause_: Test passed `{ sx, sy, tx, ty }` instead of `{ scaleX, scaleY, translateX, translateY }` (producing `NaN` coordinates), and called `getObject(id)` / `getAnnotation(id)` without `pageId`.
   - _Fix_: Updated test matrix keys to `{ scaleX, scaleY, translateX, translateY }` and passed `pageId` to `getObject(pageId, id)` / `getAnnotation(pageId, id)`.
6. **`tests/pdf-geometry.test.mjs:342` (page rotation field & non-zero origin crop window)**:
   - _Cause_: `#formatPageInfo` exposes `totalRotation`/`baseRotation` rather than `rotation`, and the test's `cropBox` (`height: 500` from `y: 110`) cropped out the `Origin P1` text drawn at `y: 620`.
   - _Fix_: Asserted `pages[1].totalRotation` and adjusted the test `cropBox` height to `540` (`y: 110..650`) so the `Origin P1` text remains inside the cropped region.
7. **`tests/pdf-geometry.test.mjs:422` (`/Widget` unsupported structure blocking)**:
   - _Cause_: `inspectPdfPageBoxes` and `#formatPageInfo` expose `unsupportedStructures` (`['/Widget']`) rather than a boolean `hasUnsupportedInteractiveStructures`, and `PdfDocumentProcessor.resizePages()` did not block pages with `unsupportedStructures.length > 0`.
   - _Fix_: Added an explicit `GeometryError('unsupported_structures', ...)` guard in `PdfDocumentProcessor.resizePages()` (`src/pdf/processor.js`) and updated test assertions to check `unsupportedStructures.includes('/Widget')`.
8. **`tests/pdf-geometry.test.mjs:455` (`cropPages`, `resizePages`, `extractPages`, `splitDocument`, `DocumentHistory`)**:
   - _Cause_: Test used outdated method signatures (`cropPages(ids, opts)`, `splitByRanges`, `history.isModified()`, `history.undo().snapshot`, `history.destroy()`).
   - _Fix_: Updated test calls to `cropPages([{ pageId, cropBox }])`, `resizePages([{ pageId, ... }])`, `extracted.bytes`, `splitDocument({ mode: 'ranges', rangesText: '1,2' })`, `history.isModifiedFromExportBaseline()`, `history.undo()`, and `history.clear()`.

### Static Browser Test Review (`tests/e2e/phase03c.spec.mjs`)

- Updated object selector from `#pdf-editor-overlay .editor-obj` to `#pdf-editor-overlay [data-object-id]` (matching `phase03a.spec.mjs`) and organizer card selection to `.org-card.first().locator('.org-checkbox').click()` (matching `phase02bc.spec.mjs`).

---

## 12. Phase 03C.3 Stabilization — Crop Overlay & Browser Test Contracts

- **Confirmed Root Cause (`tests/e2e/phase03c.spec.mjs:44`)**: Failure artifacts (`test-results/**/error-context.md`) confirmed that `#pdf-geometry-toolbar` and `#pdf-geometry-sidebar` were visible in `CROP & RESIZE` mode, while `locator('#pdf-crop-layer .crop-rect')` timed out because `SvgCropOverlay.render()` in `src/pdf/geometry/crop-overlay.js` created the crop `<rect>` with `data-crop-move="true"` without `class="crop-rect"` (and `<path>` without `class="crop-mask"`).
- **Production Corrections**:
  - Extracted pure, non-browser `computeCropOverlayLayout()` in `src/pdf/geometry/crop-overlay.js` and added `class: 'crop-rect'` and `class: 'crop-mask'` to the rendered SVG elements.
- **Browser Test Contract Corrections (`tests/e2e/phase03c.spec.mjs`)**:
  - Updated status assertions (`'Applied non-destructive crop'`, `'Cropped 3 pages'`, `'Resized 2 pages'`), A4 preset input expectations (`'841.89'`, `'595.28'`), live `#geom-crop-dims` assertions (instead of `#geom-orig-dims`, which intentionally shows the original unresized dimensions), and explicit `#confirm-ok` visibility check on unsaved-document reopen.
  - Added assertions for `.crop-mask` and all 8 `[data-crop-handle]` handles.
- **Additional Regression Test (`tests/pdf-geometry.test.mjs`)**:
  - Added `crop overlay layout computes rect, mask path, and 8 resize handles` testing `computeCropOverlayLayout()` with non-zero origin and 150% zoom.

---

## 13. Phase 03C.4 Stabilization — Browser Integration & Workspace Lifecycle

- **Latest Owner Browser Results (Pre-03C.4)**:
  - Chromium: `22/27` passed; Firefox: `20/27` passed; WebKit: `16` passed, `1` failed, `10` did not run (300s global timeout); combined total: `104/127` passed.
- **Confirmed Root Causes & Evidence**:
  1. **Status Element Selector (`tests/e2e/phase03c.spec.mjs:74,88,160,233`)**: `src/app.js:64` (`setStatus`) writes to `#editor-status` (`index.html:1104`), not `#status`. Updated all `#status` selectors in `tests/e2e/phase03c.spec.mjs` to `#editor-status`.
  2. **Export & Reopen Confirmation (`tests/e2e/phase03c.spec.mjs:269`)**: Successful export calls `pdfSession.markExported()` (`src/app.js:782`), clearing `isModifiedFromExportBaseline()`. Reopening a freshly exported PDF intentionally requires no unsaved-changes confirmation. Updated Test 9 to assert `#confirm-ok` remains hidden and verified reopened `#file-name`, `#property-pages`, `#property-dimensions`, `#pdf-canvas[data-rendered="true"]`, and `#pdf-text-layer` text. Updated Test 11 to apply an unsaved crop before switching documents and verify `#confirm-ok` appears and completes document replacement.
  3. **Firefox Workspace Mode Initialization (`tests/e2e/phase03a.spec.mjs:42`, `tests/e2e/phase03b.spec.mjs:186`)**: Firefox `error-context.md` artifacts showed `#editor-status` at `Opened locally · 1 page` and `TextLayer` rendered, while mode remained `PDF VIEWER` with `#pdf-edit-toolbar` / `#pdf-annotate-toolbar` hidden. In `src/app.js`, `openPdfFile()` previously set `frame.hidden = false` and enabled mode buttons via `syncWorkspaceChrome()` **before** `await renderPdfPage()` finished, allowing Playwright to click mode buttons mid-initialization. Added `isOpeningPdf` gating in `src/app.js` (keeping mode buttons disabled until `renderPdfPage()` completes), stale-generation guarding after `renderTextLayer()`, and `data-rendered="true"` on `#pdf-canvas` once overlay viewports are synchronized. Updated `phase03a.spec.mjs`, `phase03b.spec.mjs`, and `phase03c.spec.mjs` to wait for `#pdf-canvas[data-rendered="true"]` and enabled mode buttons.

---

## 14. Phase 03C.5 Stabilization — Export & Geometry Status Synchronization

- **Latest Owner Browser Results (Pre-03C.5)**:
  - Unit tests: `46/46` passed; Chromium: `26/27` passed; Firefox: `27/27` passed; WebKit: `27/27` passed; Combined total: `126/127` passed across `73` unique test cases.
- **Confirmed Root Cause (`tests/e2e/phase03c.spec.mjs:270`)**:
  - `src/app.js` (`applyRestoredHistoryState`) awaited `renderPdfPage()` before calling `setStatus('Applied non-destructive crop')`. In Chromium, clicking `#export` before the crop's `renderPdfPage()` completed allowed `#export` to finish and set `'Export initiated: ...'`, after which the earlier `applyRestoredHistoryState()` resumed and overwrote `#editor-status` with `'Applied non-destructive crop'`.
- **Production Fix (`src/app.js`)**:
  - Added `statusGeneration` tracking in `setStatus()` and `applyRestoredHistoryState()` so a slower background `renderPdfPage()` from an earlier mutation cannot overwrite a newer operation's status message (production code was modified, so full cross-browser regression is recommended).
- **Test Update (`tests/e2e/phase03c.spec.mjs`)**:
  - Added explicit completion assertions after `#geom-apply-resize` (`#geom-crop-dims` -> `'612 × 792'`) and `#geom-apply-crop` (`#editor-status` -> `'Applied non-destructive crop'`, `#pdf-canvas[data-rendered="true"]`) before initiating export.

---

## 15. Phase 03C.6 Stabilization — Firefox Workspace Readiness in Phase 03A/03B/03C E2E Tests

- **Latest Owner Browser Results (Pre-03C.6)**:
  - Unit tests: `46/46` passed; Chromium: `27/27` passed (`46.6s`); WebKit: `27/27` passed; Firefox: `26/27` passed; All Phase 03C browser executions: `33/33` passed; Combined total: `126/127` passed across `73` unique test cases.
- **Confirmed Root Cause (`tests/e2e/phase03a.spec.mjs:182`)**:
  - `zoom, rotation coordinate consistency, and page organization with objects` called `await uploadPdf(page, 'coords.pdf', pdf)` followed immediately by `await page.locator('#pdf-mode-edit').click()` and `await page.locator('[data-editor-tool="ellipse"]').click()` without waiting for `#pdf-canvas[data-rendered="true"]`, `#pdf-mode-edit` enablement, `#pdf-edit-toolbar` visibility, or `#pdf-editor-sidebar` visibility.
- **Test Corrections (No Production Source Code Modified)**:
  - Updated `tests/e2e/phase03a.spec.mjs` (`coords.pdf` and `reopened-edited.pdf`), `tests/e2e/phase03b.spec.mjs` (`draw.pdf`, `markup.pdf`, `notes.pdf`, `mobile-ann.pdf`), and `tests/e2e/phase03c.spec.mjs` (`preserve.pdf`) to consistently wait for `#pdf-canvas[data-rendered="true"]`, enabled mode buttons, and visible mode toolbars before selecting tools.

---

## 16. Final Acceptance Verification Summary

The accepted `v0.3.2` verification baseline totals **127 successful test executions across 73 unique test cases**. This baseline combines full regression results and targeted owner-executed retests rather than a single fresh `127/127` run; repeated targeted retests are excluded from the cumulative `127` count.

| Check                              | Scope / Command                           | Result                                                                            |
| ---------------------------------- | ----------------------------------------- | --------------------------------------------------------------------------------- |
| Full Node.js unit suite            | `npm test`                                | **46 passed, 0 failed, 0 skipped** (`37` baseline + `9` geometry)                 |
| Geometry unit tests                | `node --test tests/pdf-geometry.test.mjs` | **9 passed, 0 failed, 0 skipped**                                                 |
| Chromium regression                | Playwright Chromium                       | **27/27 passed** in `46.6s`                                                       |
| Firefox regression & stabilization | Playwright Firefox                        | **27/27 accepted** (full regression + `5/5` targeted readiness retest in `26.3s`) |
| WebKit regression                  | Playwright WebKit                         | **27/27 passed** in `~1.1m`                                                       |
| Phase 03C browser tests            | `tests/e2e/phase03c.spec.mjs`             | **33/33 passed** across Chromium, Firefox, and WebKit                             |
| Targeted export retest (excluded)  | Chromium export stability                 | **3/3 passed** in `9.3s` (excluded from `127` baseline)                           |
| Targeted readiness retest (excl.)  | Firefox workspace readiness               | **5/5 passed** in `26.3s` (excluded from `127` baseline)                          |
| Prettier formatting                | `npm run format:check`                    | **Passed** (`All matched files use Prettier code style!`)                         |
| Production build                   | `npm run build`                           | **Passed** in `345ms` (`208` modules; `1,035.71 kB` minified / `360.47 kB` gzip)  |
| Dependency audit                   | `npm audit`                               | **Passed** (`found 0 vulnerabilities`, Phase 03C.2; no dependency changes)        |

**Phase 03C.6 Scope Note**: Only browser test readiness assertions (`tests/e2e/phase03a.spec.mjs`, `tests/e2e/phase03b.spec.mjs`, `tests/e2e/phase03c.spec.mjs`) and documentation (`docs/PHASE-03C-REPORT.md`) were modified in Phase 03C.6; no production application code or dependencies changed.

**Acceptance Decision**: Phase 03C and stabilization subphases `03C.1–03C.6` are **COMPLETE / ACCEPTED** (`8 of 16` roadmap milestones complete; next milestone: **Phase 04A**).
