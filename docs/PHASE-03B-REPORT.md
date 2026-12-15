# PAPERFORGE Phase 03B & 03B.1 Completion Report

**Acceptance status: COMPLETE / ACCEPTED** (Phase 03B and Phase 03B.1 verified via owner-executed PowerShell verification).

## 0. Owner-Executed Verification Results

| Check                                                    |           Result           | Details                                                                                                               |
| :------------------------------------------------------- | :------------------------: | :-------------------------------------------------------------------------------------------------------------------- |
| Annotation unit tests (`tests/pdf-annotations.test.mjs`) |       **7/7 passed**       | `0` failed, `0` skipped                                                                                               |
| Full Node.js unit suite (`npm test`)                     |      **37/37 passed**      | `0` failed, `0` skipped                                                                                               |
| Playwright Chromium regression                           |      **16/16 passed**      | `0` failed, `0` skipped                                                                                               |
| Playwright Firefox regression                            |      **16/16 passed**      | `0` failed, `0` skipped                                                                                               |
| Playwright WebKit regression                             |      **16/16 passed**      | `0` failed, `0` skipped                                                                                               |
| Cumulative verified baseline                             |       **85 passed**        | Across **53** unique test cases (`48/48` complete browser regression in ~1.7 min; repeated targeted retests excluded) |
| Targeted Phase 03B cross-browser verification            |      **15/15 passed**      | `36.2 s` (excluded from cumulative baseline)                                                                          |
| Firefox annotation export stability retest               | **3/3 consecutive passes** | `19.8 s` (excluded from cumulative baseline)                                                                          |
| Prettier formatting (`npm run format:check`)             |         **Passed**         | All matched files pass Prettier                                                                                       |
| Dependency security (previous `npm audit`)               |         **Passed**         | `0` vulnerabilities                                                                                                   |

### Phase 03B.1 Stabilization Summary

1. **Flattened export assertion (`tests/pdf-annotations.test.mjs:336`)**:
   - _Confirmed root cause_: `pdf-lib` normalizes page `/Annots` to an empty `PDFArray` (`[]`) during page copying/content drawing, so `reloaded.getPage(0).node.Annots()` returned a `PDFArray` of size `0` rather than `undefined`.
   - _Fix_: Updated the assertion to `assert.equal(annots?.size() ?? 0, 0)`, added checks for original page text (`Flat P1`), flattened author header (`[Note - Editor]`), flattened comment text, exported byte-size growth, and a regression check verifying pre-existing native annotations (`/Text`: `'Pre-existing PDF note'`) are preserved during flattened export without adding PaperForge `/Annots`.
2. **Intermittent Firefox toolbar visibility (`tests/e2e/phase03b.spec.mjs:182`)**:
   - _Artifact limitation_: The original intermittent Firefox failure's root cause was not conclusively identified because its failure artifacts were overwritten by the subsequent `48/48` full browser regression pass.
   - _Fix & retest_: Added explicit readiness assertions (`#pdf-canvas` visible before `#pdf-mode-annotate`, `#pdf-annotate-toolbar` visible before tool selection) across `tests/e2e/phase03b.spec.mjs`; the subsequent targeted stability retest achieved `3/3` consecutive passes in `19.8 s`.

## 1. Architecture & Modules (`src/pdf/annotations/`)

- `limits.js`: Configurable limits (`maxAnnotationsPerPage: 250`, `maxAnnotationsPerDocument: 2000`, `maxPointsPerStroke: 4000`, `maxAggregatePoints: 100_000`, `maxCommentLength: 4000`, `maxAuthorLength: 120`, `maxAnnotationMemoryBytes: 32 MiB`), tool defaults, hex color validation, and width/opacity clamping.
- `strokes.js`: Ramer-Douglas-Peucker stroke simplification (`simplifyStrokePoints`), bounded point sampling, smooth quadratic Bézier SVG path generation (`buildSmoothScreenPath`), and segment-distance whole-stroke hit testing (`hitTestStroke`).
- `text-markup.js`: Line-merging (`mergeLineRects`) and DOM `Range.getClientRects()` conversion (`clientRectsToPdfQuads`) using `screenPointToPdf` for accurate PDF-coordinate quadrilaterals.
- `store.js`: `AnnotationStore` managing stable `ann-*` IDs, `pageId` association, `ink` / `highlight` / `underline` / `strikethrough` / `note` records, memory accounting, page-duplication cloning, and history snapshots.
- `svg-layer.js`: `SvgAnnotationLayer` with `setPointerCapture` / `releasePointerCapture`, `pointercancel` / `lostpointercapture` cleanup, touch-friendly `touch-action: none` drawing, and safe `textContent` note rendering.
- `pdf-export.js`: Native PDF annotation dictionary serialization (`appendNativeAnnotationsToPage`) and flattened vector/callout export (`flattenAnnotationsToPage`).
- `panel-ui.js`: `createAnnotationController` managing tools, styles, PDF.js `TextLayer` selection markup, scanned-page detection, sticky-note editor, and filterable Annotations panel.

## 2. Annotation Formats & Coordinate Mapping

All annotations store geometry in unrotated PDF points relative to the page `MediaBox` origin `(originX, originY)` with bottom-left `(0, 0)`, reusing `pdfPointToScreen`, `pdfRectToScreen`, and `screenPointToPdf` from `src/pdf/editor/coordinates.js`. This keeps strokes, text markups, and sticky notes aligned across 25%–400% zoom, fit modes, DPI clamping, preview rotation, and permanent page rotation.

## 3. Export Behavior & Imported Annotation Support

- **Native PDF export (`native`)**: Appends standards-compatible `PDFDict` annotations (`/Subtype /Ink`, `/Highlight`, `/Underline`, `/StrikeOut`, `/Text`) to `page.node.Annots()` while preserving pre-existing `/Annots` entries.
- **Flattened export (`flatten`)**: Renders ink strokes as rounded-cap vector lines, highlights as semi-transparent rectangles, underline/strikethrough as vector lines, and sticky notes as a vector marker plus bordered comment callout box (with author header and wrapped comment text) so comment text is never silently discarded.
- **Imported annotations**: Pre-existing `/Annots` dictionaries are preserved through `copyPages` during export, extract, and split. Editing arbitrary pre-existing third-party PDF annotation dictionaries (such as `/Widget` or complex `/Popup` appearances) is not claimed or enabled.

## 4. Changed & Created Files

- **Created**: `src/pdf/annotations/limits.js`, `src/pdf/annotations/strokes.js`, `src/pdf/annotations/text-markup.js`, `src/pdf/annotations/store.js`, `src/pdf/annotations/svg-layer.js`, `src/pdf/annotations/pdf-export.js`, `src/pdf/annotations/panel-ui.js`, `tests/pdf-annotations.test.mjs`, `tests/e2e/phase03b.spec.mjs`, `docs/PHASE-03B-REPORT.md`.
- **Modified**: `src/pdf/history.js`, `src/pdf/processor.js`, `src/pdf/engine.js`, `src/pdf/workspace-session.js`, `index.html`, `src/styles.css`, `src/app.js`, `README.md`, `docs/DEVELOPMENT-ROADMAP.md`.
- **New dependencies**: None.

## 5. Test Cases Created (Not Executed)

- `tests/pdf-annotations.test.mjs`: Annotation validation, stroke simplification & point budget, whole-stroke eraser, quad geometry, sticky notes, resource limits, history & page duplication, native `/Annots` serialization + pre-existing annotation preservation, flattened callout text extraction via `pdfjs-dist/legacy/build/pdf.mjs`, and extract/split retention.
- `tests/e2e/phase03b.spec.mjs`: Pen/pencil/freehand-highlighter/eraser, text selection markup & scanned-page notice, sticky notes & panel navigation, native & flattened export + cleanup, and zoom/rotation/mobile responsive layout.

## 6. Exact Terminal Verification Commands

```powershell
npm run format:check
npm test
npm run build
npm audit
npx playwright test --project=chromium --workers=1 --reporter=list
npx playwright test --project=firefox --workers=1 --reporter=list
npx playwright test --project=webkit --workers=1 --reporter=list
```
