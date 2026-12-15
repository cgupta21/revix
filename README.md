# REVIX

Privacy-first file editor and local PDF workspace, previously named PAPERFORGE (v0.4.1 — Phase 01 through Phase 04B verified).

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

## Scope & security

- All processing runs locally in the browser; history and assets are kept in memory only (no backend, database, accounts, telemetry, or external runtime CDNs).
- **Verification status**: REVIX rebranding completed and owner-executed verification accepted for `v0.4.1` (`60/60` Node.js unit tests; `46/46` Chromium; `46/46` Firefox; `46/46` WebKit; `198/198` combined successful test executions across `106` unique test cases at `100%` pass rate, excluding repeated targeted stabilization runs; Prettier formatting passed; production build passed in `375ms` across `223` modules, `1,120.68 kB` minified / `381.93 kB` gzip; no dependency changes). Next milestone: **Phase 05 — Image Editing Engine**. See `docs/REBRANDING-REPORT.md`.

## Deployment

For Cloudflare Pages, choose no framework preset, `npm run build` as the build command, and `dist` as the output directory.

Infrastructure is unchanged by the REVIX rebranding: local folder `C:\CG_PROJECT\paperforge`, GitHub repository `https://github.com/cgupta21/paperforge`, Cloudflare Pages project `paperforge-2em`, and website `https://paperforge-2em.pages.dev/`.
