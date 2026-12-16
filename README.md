# REVIX

Privacy-first file editor and local PDF workspace, previously named PAPERFORGE (v0.7.0 — Phase 01 through Phase 07 verified).

## Run locally

Install Node.js 20 or newer, then install dependencies and start the Vite development server:

```sh
npm install
npm run dev
```

Open `http://127.0.0.1:4173`.

To build and preview the production bundle locally:

```sh
npm run build
npm run preview
```

## Verification commands

- `npm test` — Run all Node.js unit tests (`tests/*.test.mjs`).
- `npm run test:e2e` — Run Playwright E2E tests across Chromium, Firefox, and WebKit.
- `npm run format:check` — Verify Prettier code formatting.
- `npm run build` — Build static production bundle in `dist/`.
- `npm audit` — Verify dependency security.

## Implemented features

- **Branding & landing UI (Phase 01, migrated to REVIX)**: REVIX R Monogram logo (formerly Forge Monogram), `#2B2D21` / `#D9DADC` / `#FFC93C` palette, dark/light themes, More Tools navigation, Precision Laser V3 animation (report, invoice, resume, editorial cover), and local text/image editing.
- **Core PDF engine (Phase 02A)**: Local PDF.js canvas rendering, pagination, thumbnail sidebar, 25%–400% zoom, Fit width / Fit page, preview rotation, permanent page rotation, metadata & dimension inspection, and export.
- **PDF page organization (Phase 02B)**: Dedicated Page Organizer grid with stable internal page IDs, selection modes, drag-and-drop & keyboard reordering, reverse, multi-page rotation (90°/180°/270°), duplicate, delete, insert blank/external PDF, merge PDFs, extract selected pages, and split to individual PDFs or ZIP (`fflate`).
- **Undo, redo & document history (Phase 02C)**: In-memory `DocumentHistory` with 50-operation depth limit, 64 MiB history memory budget, redo-branch invalidation, no-op deduplication, History panel, scoped keyboard shortcuts, undoable Reset to Original, and export baseline tracking.
- **Interactive PDF content editing (Phase 03A, verified)**:
  - SVG object editing overlay (`src/pdf/editor/`) in zoom- and rotation-independent PDF coordinates.
  - Add & edit text boxes (Helvetica, Times, Courier, size, bold, italic, align, line spacing, color, opacity, WinAnsi validation).
  - Insert PNG, JPEG, and WebP images (WebP converted locally to PNG preserving transparency), resize with aspect lock, rotate, and share immutable binary assets across undo/redo.
  - Add vector shapes (Rectangle, Rounded Rectangle, Ellipse, Line, Arrow) with fill/transparent fill, stroke, width, opacity, and rotation.
  - Layers panel, alignment controls, numeric X/Y/W/H/Rot/Opacity properties, grouped gesture undo/redo, keyboard shortcuts (`Delete`/`Backspace`, `Ctrl/Cmd+D`, `Arrow` / `Shift+Arrow`, `Escape`), and permanent `pdf-lib` vector/font/image export across Export, Extract, and Split.
- **Drawing & annotations (Phase 03B, verified)**:
  - Freehand drawing (`Pen`, `Pencil`, `Freehand Highlight`) with Ramer-Douglas-Peucker simplification, pointer capture, and whole-stroke `Eraser`.
  - PDF.js `TextLayer` text markup (`Highlight`, `Underline`, `Strike`) with accurate PDF-coordinate quadrilaterals and scanned-page detection.
  - Local sticky notes & comments (optional author name, timestamps, collapse/expand) and filterable Annotations panel with cross-page navigation.
  - Explicit export mode: **Native PDF** annotations (`/Ink`, `/Highlight`, `/Underline`, `/StrikeOut`, `/Text` preserving existing `/Annots`) or **Flattened** annotations (rendering strokes, markups, and note callout text boxes directly onto page content).
- **Cropping & page resizing (Phase 03C, verified)**:
  - Interactive SVG crop overlay (`src/pdf/geometry/`) with 8 resize handles, rule-of-thirds guides, aspect lock, numeric margins, and non-destructive `CropBox` semantics.
  - Bounded-resolution local automatic whitespace detection (`600px` max preview dimension) with configurable tolerance, padding, blank-page detection, and content-object/annotation inclusion.
  - Page resizing with `A3`, `A4`, `A5`, `US Letter`, `US Legal`, `Tabloid`, `Original`, and `Custom` presets, `pt` / `mm` / `cm` / `in` units, portrait/landscape orientation, `Fit` / `Actual` / `Fill` / `Stretch` scaling, and 9-point alignment.
  - Batch scope (`Current`, `Selected`, `All`, `Custom range`) with proportional vs absolute margins, atomic validation, history/export-baseline integration, and coordinated transformation of PDF content, content objects, annotations, and supported native `/Annots`.
- **Watermarks, headers, footers & page numbers (Phase 04A, verified)**:
  - Modular `src/pdf/customization/` engine with text watermarks (Standard 14 fonts, 9-point alignment, offsets, rotation, opacity, proportional scaling, bounded tiling, foreground/background PDF stream ordering) and image watermarks (PNG/JPG/WebP with shared asset deduplication).
  - Independent headers and footers with left/center/right slots, overlap/space validation, and configurable separator lines.
  - Page numbering (`1, 2, 3`, `I, II, III`, `i, ii, iii`, `A, B, C`, `a, b, c`), custom start number, `Page X of Y`, position vs sequential modes, dynamic fields (`{{page}}`, `{{total}}`, `{{filename}}`, `{{date}}`), page scopes/exclusions, and Customize management panel integrated with undo/redo, export, extract, and split.
- **Signatures & PDF forms (Phase 04B, verified)**:
  - Visual electronic signatures (`src/pdf/signatures/`) supporting drawn freehand strokes (pointer capture, undo, clear, bounding box), typed Standard 14 font signatures/initials, and uploaded PNG/JPG/WebP signatures (shared image asset deduplication, optional transparent margin trimming), separated into reusable definitions and placed instances.
  - Native AcroForm detection & editing (`src/pdf/forms/`) for single-line text, multiline text, checkboxes, radio groups, dropdowns, and list boxes (multi-widget synchronization, required/read-only flags, maxLength, email/number validation, reset, XFA & cryptographic signature detection/warnings).
  - Explicit **Interactive** AcroForm export (with `updateFieldAppearances`) and **Flattened** export (blocked on XFA/signed/unsupported forms), integrated with undo/redo, geometry, and page organization.
- **Image editing engine (Phase 05, COMPLETE — OWNER ACCEPTED)**:
  - Modular `src/image/` engine with Canvas 2D compositing and SVG interactive overlays (`limits`, `geometry`, `adjustments`, `drawing`, `objects`, `layers`, `selection`, `history`, `renderer`, `export`, `document`, `workspace-ui`).
  - Supports PNG, JPEG, and WebP (plus GIF/BMP decoding) with magic-byte validation, header dimension checks before decode, EXIF orientation normalization, alpha preservation, and immutable original source protection.
  - Geometry (8-handle crop with aspect presets, pixel/percent resize vs canvas resize, 90°/arbitrary rotate, horizontal/vertical flip), non-destructive adjustments (brightness, contrast, saturation, exposure, temperature, gamma, highlights, shadows), filter stack (grayscale, sepia, invert, bounded blur, sharpen), transparent-layer drawing (brush, pencil, highlighter, eraser), editable objects (text, shapes, image overlays), layer management, rectangular/freeform selection, bounded undo/redo history, 25%–400% zoom/pan/comparison, and flattened PNG/JPEG/WebP export with signature verification.

## Scope & security

- All processing runs locally in the browser; history and assets are kept in memory only (no backend, database, accounts, telemetry, or external runtime CDNs).
- **Verification status**: REVIX Phase 01–05 **COMPLETE — OWNER ACCEPTED** (`v0.5.0`: `72/72` unit tests including `12/12` in `tests/image-editor.test.mjs`; `51/51` Chromium; `51/51` Firefox; `51/51` WebKit; `225/225` combined successful test executions across `123` unique test cases at `100%` pass rate; Prettier check passed; `npm audit` `0` vulnerabilities; Vite production build passed in `496ms` across `244` modules, `1,197.79 kB` minified / `404.39 kB` gzip plus lazy-loaded `libwebp` WASM WebP fallback). See `docs/PHASE-05-REPORT.md`.

## Deployment

For Cloudflare Pages, choose no framework preset, `npm run build` as the build command, and `dist` as the output directory.

Infrastructure is migrated to REVIX: local folder `C:\CG_PROJECT\REVIX`, GitHub repository `https://github.com/cgupta21/revix`, Cloudflare Pages project `revix-app`, and website `https://revix-app.pages.dev/`.

## Phase 06A — Core Document Editing Engine (Targeted Verification Accepted)

- **Rich Text Engine**: Lazy-loaded ProseMirror schema-based document editor under `src/document/` (`prosemirror-model`, `prosemirror-state`, `prosemirror-view`, `prosemirror-transform`, `prosemirror-commands`, `prosemirror-history`, `prosemirror-schema-list`, `prosemirror-keymap`, `prosemirror-inputrules`; MIT).
- **Import & Sanitization**: Blank document creation (`New doc`), UTF-8 `.txt`, `.md`/`.markdown`, and sanitized `.html`/`.htm` import with XSS/event-handler/executable-URL/remote-resource stripping while preserving structured `.csv` and `.json` editing in text mode.
- **Editing & Formatting**: Bold, italic, underline, strikethrough, superscript, subscript, font family/size, text color, highlight, clear formatting, headings H1–H6, alignment, indent, line/paragraph spacing, bullet/numbered/nested lists, blockquotes, code blocks, and horizontal rules.
- **Utilities & Export**: Literal bounded find/replace (case-sensitive & whole-word), live heading outline, word/character/block counts, zoom/fit, bounded undo/redo, export baseline tracking, and UTF-8 `.txt` (with formatting-strip notice) or standalone `.html` export.

## Phase 06B — Advanced Document Elements (Targeted Verification Accepted)

- **Tables (`prosemirror-tables`, MIT)**: Configurable row/column insertion, add/delete rows & columns, merge/split cells, column resizing, header rows/columns, cell background/alignment/borders, `Tab`/`Shift+Tab` navigation, multi-cell selection, and table deletion.
- **Embedded Local Images**: Local PNG/JPEG/WebP insertion (file picker, drag-and-drop, clipboard paste) with signature/dimension/memory validation, stable asset IDs (`DocumentAssetStore`), interactive & numeric resizing with aspect-ratio lock, alignment, alt text, captions, replacement/deletion, and self-contained base64 embedding in standalone HTML exports.
- **Hyperlinks, Checklists & Advanced Formatting**: Protocol-allowlisted hyperlinks (`http:`, `https:`, `mailto:`, `tel:`, relative), interactive checklists (`task_list`/`task_item`), paragraph shading, borders, space before/after, and paragraph formatting reset.
- **Allowlist Clipboard Sanitization (`dompurify`, Apache-2.0 / MPL-2.0)**: Structured copy/paste sanitization preventing scripts, event handlers, unsafe CSS, executable URLs, and external image fetching.

## Phase 06C — DOCX Interoperability, Page Layout & Multi-Format Export (Targeted Verification Accepted)

- **DOCX Import & Security (`fflate` + bounded XML parser)**: Validates ZIP magic, entry counts, compression ratios, path traversal, XXE (`<!DOCTYPE`/`<!ENTITY`), macro-enabled `.docm`, and legacy `.doc` before importing paragraphs, headings, inline marks, alignment/spacing/indent, lists, tables, PNG/JPEG/WebP images, hyperlinks, page size/margins/orientation, headers/footers, and page breaks with an import compatibility summary.
- **DOCX Export (`docx`, MIT)**: Lazy-loaded genuine WordprocessingML `.docx` export preserving formatting, tables, embedded images, hyperlinks, page layout, headers/footers, and page numbers.
- **Page Layout, Pagination & Multi-Format Export**: Physical `pt`/`mm`/`cm`/`in` layout model (`A3`/`A4`/`A5`/`Letter`/`Legal`/`Custom`, Portrait/Landscape, margin presets), deterministic paginated preview, searchable paginated PDF export (`pdf-lib` + `@pdf-lib/fontkit` + `LiberationSans` TTF), Markdown export (`.md` or `.zip` with `assets/`), HTML, and TXT via the unified prepared-export interface.

## Phase 06D — Document Engine Integration, Security & Final Verification (Complete — Owner-Verified Acceptance)

- **Unicode PDF & Script Protection**: Lazy-loaded `@pdf-lib/fontkit` (**MIT**) + local `LiberationSans-Regular.ttf` / `LiberationSans-Bold.ttf` (**SIL OFL 1.1**) supporting English, Extended Latin, Cyrillic, Greek, and NFC combining characters; explicitly blocks lossy PDF export for unsupported/complex scripts (Devanagari/Hindi, Kannada, CJK, Arabic/RTL, Emoji) with `.html`/`.docx` recommendations instead of silent `?` replacement.
- **Lifecycle, Accessibility & Integration**: `gcAssets` asset retention across undo/redo, stale export rejection, `#dialog-confirm` focus restoration, and responsive mobile table overflow.
- **Release Baseline (`v0.6.0`)**: `99/99` unit tests, `63/63` Chromium, `63/63` Firefox, `63/63` WebKit (`288/288` total executions across `162` unique test cases; `0` failures; `npm audit`: `0` vulnerabilities). See `docs/PHASE-06-REPORT.md`.

## Phase 07A — Core OCR Engine & Image Recognition (Complete — Owner-Verified Acceptance, v0.7.0)

- **Local WASM OCR (`tesseract.js@7.0.0`, Apache-2.0)**: Lazy-loaded OCR engine under `src/ocr/` with locally bundled worker (`worker.min.js`), WASM cores (`tesseract-core*.wasm*`), and English model (`@tesseract.js-data/eng`, `~2.82 MiB` gzipped).
- **21-Language Catalogue & Model Cache**: Selectable multilingual catalogue (`eng`, `hin`, `kan`, `tam`, `tel`, `mal`, `ben`, `mar`, `guj`, `pan`, `urd`, `ara`, `fra`, `deu`, `spa`, `por`, `rus`, `chi_sim`, `chi_tra`, `jpn`, `kor`) with versioned IndexedDB caching (`revix-ocr-models`), gzip integrity validation, download progress/cancellation, and quota tracking.

## Phase 07B — PDF OCR, Native Text Extraction & Searchable PDF Generation (Complete — Owner-Verified Acceptance, v0.7.0)

- **PDF Source & Strategy Modes**: Direct OCR access from the PDF workspace (`#pdf-ocr-toggle`) or OCR workspace (`Load PDF`), supporting current page, selected pages, all pages, and custom ranges (`<= 50` pages per job), with explicit choice between original and edited PDF state.
- **Native Text Extraction & Classification**: Uses `pdfjs-dist` `getTextContent()` to extract Unicode text, positions, and line/paragraph breaks on searchable pages without running OCR or fabricating confidence scores; detects empty and page-number-only layers.
- **Bounded PDF OCR & Coordinate Mapping**: Sequential page rendering at `150` / `200` / `300` DPI (bounded at `24M` pixels and `128 MiB` cumulative memory), affine matrix + inverse mapping across non-zero `CropBox`/`MediaBox`, `0°`/`90°`/`180°`/`270°` rotation, region offsets, and preprocessing transforms.
- **Searchable PDF Generation**: Uses `pdf-lib` + `@pdf-lib/fontkit` + `LiberationSans-Regular.ttf` to preserve original vector content, dimensions, rotations, annotations, forms, and existing native text while adding genuine invisible PDF text (`3 Tr`) strictly on OCR-recognized pages, with Phase 06 complex-script loss-prevention blocking and digital signature invalidation warnings.

## Phase 07C — OCR Integration, Optimization & Final Verification (Complete — Owner-Verified Acceptance, v0.7.0)

- **Model Integrity & Offline Reuse**: Pinned `eng` SHA-256 verification, gzip decompression stream & size-limit validation (`120 MiB` max decompressed), `redirect: 'error'`, concurrent download deduplication, and explicit offline handling for uncached models.
- **Deskew, Memory & Duplicate Prevention**: Bilinear `-15°..15°` deskew with inverse coordinate mapping, upscale-aware PDF render pixel caps, and duplicate-text prevention on native pages and repeated searchable PDF exports.
- **Preprocessing, Review & Exports**: Non-destructive grayscale, brightness/contrast, global/adaptive thresholding, denoise, invert, 1×–3× upscale, rotation, region selection, bounding-box overlays, low-confidence navigation, editable text review with undo/redo, sequential batch queue, transfer to Document Editor, and prepared TXT/JSON/HTML/DOCX/ZIP exports.
