# Changelog

All notable releases for **REVIX** (`https://revix-app.pages.dev/`) are documented here in reverse chronological order.

---

## v0.8.7 — UI Readability and Accessibility Improvements

- **Theme-Aware Disabled Controls (`src/styles.css`):** Replaced `button:disabled { opacity: 0.42; }` with explicit dark/light disabled foreground, background, and border tokens (`--disabled-text`, `--disabled-bg`, `--disabled-border`) at `opacity: 1` (`5.38:1` dark / `5.89:1` light measured contrast) with `:not(:disabled):hover` guards.
- **PDF Sidebar Hint (`index.html`, `src/app.js`, `src/styles.css`):** Added `#pdf-sidebar-hint` (`"Open a PDF to use these tools"`) when no PDF is loaded and hid it automatically in `syncWorkspaceChrome()` once a PDF opens.
- **Typography, Control Sizing & Mobile Header (`index.html`, `src/styles.css`):** Increased `.toolbar-btn` and `.toolbar-icon-btn` to `13px` and `min-height: 36px` (`40px` on mobile), `.side-tool` to `13px`, and `.sidebar-label`, `.sidebar-hint`, `.sidebar-note`, `.inspector dt`, `.toolbar-mode-badge`, `.zoom-controls output`, `.compact-btn`, `.machine-bottom .subtle`, and `.brand small` to `>= 12px`; removed `RX / SYSTEM 03` from `.machine-top`; and wrapped `.brand small` on narrow viewports so `320px` headers never collide.
- **Interactive Toolkit Cards, Production Copy & Workspace Chrome (`index.html`, `src/app.js`, `src/styles.css`):** Updated landing copy, made all four toolkit cards (`#tool-card-pdf`, `#tool-card-image`, `#tool-card-doc`, `#tool-card-ocr`) interactive with `Available` tags, improved light-theme navigation contrast (`6.83:1`), and hid unused workspace chrome in OCR mode.
- **UI & Accessibility E2E Regression (`tests/e2e/ui-polish.spec.mjs`):** Added cross-browser verification for typography scale, disabled contrast, light/dark nav contrast, PDF sidebar hint toggling, interactive toolkit cards, and zero horizontal overflow across `320px`–`1440px`.

---

## v0.8.6 — OCR Hotfix Release Synchronization

- Synchronized the `getOcrSourceSummary()` selected-pages hotfix (`this.getPages().filter((p) => this.#selectedIds.has(p.id)).map((p) => p.pageNumber)` replacing the undefined `this.getSelectedPages()` call in `src/pdf/workspace-session.js`) into a clean tagged release without altering the `v0.8.5` tag.
- Added unit regression coverage in `tests/ocr-pdf.test.mjs` (`PdfWorkspaceSession.getOcrSourceSummary returns selectedPageNumbers without ReferenceError/TypeError`) and cross-browser E2E coverage in `tests/e2e/phase07c.spec.mjs` (`PDF-to-OCR transfer supports current, selected, and all-page scopes without errors`).

---

## v0.8.5 — PDF Thumbnail Rendering and OCR Reliability Fixes

- **PDF Thumbnail Preservation Across Modes (`src/app.js`, `src/pdf/workspace-session.js`):** Extracted `togglePdfToolMode()` and `ensureThumbnailsReadyForViewer(wasOrganizer)` so switching between Viewer, Edit, Annotate, Crop & Resize, Customize, and Sign & Fill preserves already-rendered thumbnails instead of rebuilding blank `300×150` canvases. Added `IntersectionObserver` prioritization for scrolled-into-view thumbnails, `[aria-current="page"]` scroll synchronization, and cancellation of in-flight thumbnail renders on cleanup.
- **Thumbnail Loading Placeholder & Reduced Motion (`src/styles.css`):** Replaced blank white unrendered canvases with `data-thumb-state="loading"` shimmer placeholders (`92px × 118px`), respecting `@media (prefers-reduced-motion: reduce)`.
- **OCR Session Re-entry Fix (`src/app.js`):** Cleared `ocrSession = null` in `closeOcrMode()` and recreated `OcrSession` when `!ocrSession || ocrSession.closed` in `ensureOcrEngine()`, resolving a permanently hidden OCR workspace after transferring text to the Document Editor.
- **Regression Coverage:** Added pixel-verified 45-page PDF thumbnail E2E tests (`tests/e2e/pdf-thumbnails.spec.mjs`), OCR session re-entry E2E coverage (`tests/e2e/phase07c.spec.mjs`), multilingual English/Hindi/Kannada OCR fixture coverage (`tests/e2e/ocr-multilingual.spec.mjs`), and fixed async language-filter synchronization in `tests/e2e/phase07a.spec.mjs`.

---

## v0.8.4 — Professional Document Workspace Redesign

- **Side-by-Side Desktop Document Workspace (`index.html`, `src/styles.css`, `src/app.js`):** Moved `#document-sidebar` inside `#editor-viewer-body` alongside `#document-canvas-wrap`, hid PDF/Image `.sidebar` and `.inspector` chrome in document mode, and bounded `.editor-body` height (`min(72vh, 720px); min-height: 480px`) so long documents scroll independently.
- **5-Tab Word-Processor Ribbon (`index.html`, `src/document/workspace-ui.js`):** Organized document tools into `Home`, `Insert`, `Layout`, `Review`, and `View` tabs with `ArrowLeft`/`ArrowRight` keyboard navigation, contextual sidebar filtering (`data-doc-contexts`), and `#doc-panel-toggle` collapse while preserving text selection and formatting across tab switches.
- **Unclipped Margin Inputs, Status Stats & Export Modal:** Fixed `.doc-grid-2` (`repeat(2, minmax(0, 1fr))`) and `.doc-input` (`min-width: 0; width: 100%`) clipping, moved document statistics to `#doc-status-stats`, and moved document export into `<dialog id="dialog-doc-export">` with `Escape` dismissal, deterministic focus restoration, and edit-triggered export invalidation.

---

## v0.8.3 — Document Editor and OCR Reliability Fixes

- Removed leftover `blocks`/`pad`/`serializeBlock`/`indentLevel` fragments inside `extractDocumentOutline(doc)` in `src/document/serialize.js`.
- Fixed `dispData` → `displayData` in `renderPreview()` in `src/ocr/workspace-ui.js`.
- Guarded `runOpenFile()`'s document error path against silent blank workspaces and updated `OfflineWorkspaceUI.openDialog()` to open `#dialog-offline` before `await this.refresh()`.
- Added AST-based undeclared-identifier static analysis (`scripts/check-undeclared.mjs`, `npm run check:static`).

---

## v0.8.2 — PDF Workspace Toolbar & Sidebar Refinement

- Reorganized the PDF workspace toolbar into two compact rows (Row 1: viewing, page navigation, history, zoom; Row 2: fit modes, Organize, Edit, Annotate, Crop & Resize, Customize, Sign & Fill) with uniform `14×14` SVG icons and responsive touch targets.
- Restored the missing Sign & Fill sidebar icon and standardized all `11` sidebar icons.

---

## v0.8.1 — Header & More Tools UI Refinement

- Redesigned `#more-tools` (`role="menu"` / `role="menuitem"`) with `FILE UTILITIES` cards for **GRAVIPRESS** and **PRISMEX**, rotating chevron, keyboard navigation (`ArrowDown`/`ArrowUp`/`Home`/`End`/`Escape`), theme compatibility, and mobile overflow protection.

---

## v0.8.0 — Offline Preparation, Security Hardening & Production Release

- Implemented release-isolated Service Worker caching (`src/sw.js`, `src/offline/`) with verified assets, waiting-worker update lifecycle, and staged preparation for editors and English OCR.
- Hardened DOCX ZIP validation, HTML import sanitization, OCR pinned SHA-256 model integrity verification, and PDF export action/media stripping.
- Added production security headers, static 404, third-party notice bundle, and privacy/security documentation.

---

## Earlier Milestones (v0.2.0 – v0.7.0)

- **v0.7.0 (Phase 07):** Local WASM OCR engine (`tesseract.js@7.0.0`, 21-language catalogue, IndexedDB model cache, preprocessing) and PDF OCR / native text extraction / searchable PDF generation.
- **v0.6.0 (Phase 06):** ProseMirror rich-text document engine (`src/document/`), tables, local images, hyperlinks, checklists, DOCX import/export, page layout, and Unicode PDF/Markdown export.
- **v0.5.0 (Phase 05):** Local Canvas 2D + SVG image editing engine (`src/image/`) with libwebp WASM fallback (`@jsquash/webp`).
- **v0.4.1 (Infrastructure Migration):** Rebranded to **REVIX**, migrated to `github.com/cgupta21/revix` and `https://revix-app.pages.dev/`.
- **v0.2.0 – v0.4.0 (Phases 02–04):** Core PDF.js viewer, Page Organizer, bounded `DocumentHistory`, vector/text/image content editor, annotations, cropping & page resizing, watermarks/headers/footers/page numbers, electronic signatures, and AcroForm editing.
