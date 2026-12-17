# REVIX v0.8.5 Release Notes — PDF Thumbnail Rendering and OCR Reliability Fixes

**Version:** `v0.8.5`  
**Base Release:** `v0.8.4`

## Summary of Changes

- **PDF Thumbnail Preservation Across Modes (`src/app.js`, `src/pdf/workspace-session.js`):**
  - Extracted `togglePdfToolMode()` and `ensureThumbnailsReadyForViewer(wasOrganizer)` so switching between Viewer, Edit, Annotate, Crop & Resize, Customize, and Sign & Fill preserves already-rendered thumbnails instead of calling `buildViewerThumbnails()` unconditionally and leaving blank `300×150` canvases.
  - Added `IntersectionObserver` (`root: #pdf-thumbnails`, `rootMargin: '180px 0px'`) and `prioritizeThumbnails(pageIds)` so scrolled-into-view pages render immediately on large PDFs.
  - Synchronized `[aria-current="page"]` with `scrollIntoView({ block: 'nearest', inline: 'nearest' })` and ensured `clearThumbnailCanvases()` cancels all active thumbnail render tasks via `#engine.cancelAllThumbnailRenders()`.
- **Thumbnail Loading Placeholder & Reduced Motion (`src/styles.css`, `src/pdf/workspace-session.js`):**
  - Replaced misleading blank white unrendered canvases with `data-thumb-state="loading"` / `aria-busy="true"` shimmer placeholders (`92px × 118px`) that transition to `data-thumb-state="rendered"` once rendered.
  - Disabled shimmer animation under `@media (prefers-reduced-motion: reduce)`.
- **OCR Session Re-entry Fix (`src/app.js`):**
  - Cleared `ocrSession = null` in `closeOcrMode()` and updated `ensureOcrEngine()` to recreate `OcrSession` when `!ocrSession || ocrSession.closed`, preventing a permanently hidden OCR workspace after leaving OCR (such as via **Open in Doc Editor**).
- **Regression Coverage (`tests/e2e/pdf-thumbnails.spec.mjs`, `tests/e2e/phase07a.spec.mjs`, `tests/e2e/phase07c.spec.mjs`, `tests/e2e/ocr-multilingual.spec.mjs`):**
  - Added pixel-verified 45-page PDF thumbnail E2E tests (`nonWhite > 500`, distinct FNV-1a pixel hashes across pages, mode switching, distant scrolling, rotation hash update, and document replacement cleanup).
  - Added OCR session re-entry E2E coverage, fixed async language-filter synchronization in `phase07a.spec.mjs`, and added English/Hindi/Kannada OCR fixture coverage (`REVIX_ONLINE_OCR=1` guard for external CDN models).

## Verification Baseline

- **Unit tests (`npm test`):** `152/152` passed
- **Full cross-browser E2E baseline:** `89/89` Chromium, `89/89` Firefox, `89/89` WebKit (`419/419` combined)
- **Static analysis (`npm run check:static`):** `104` files, `0` issues
- **Security & hygiene:** `npm audit` `0` vulnerabilities; Prettier formatting and `git diff --check` passed
- **Roadmap:** `16/16` milestones completed
