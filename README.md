# REVIX

REVIX is a privacy-first browser workspace for PDF, image, rich document and local OCR tools.

- **Current Release:** `v0.8.7` (`16/16` roadmap milestones complete)
- **Live Website:** https://revix-app.pages.dev/
- **Repository:** https://github.com/cgupta21/revix

## Run locally

Use the Node.js version pinned in `.nvmrc`, then install dependencies and start Vite:

```sh
npm ci
npm run dev
```

Open [REVIX on localhost](http://127.0.0.1:4173). Use the production preview to verify offline behavior and production headers:

```sh
npm run build
npm run preview
```

## Verification commands

- `npm test` — Run the `153` Node.js unit and integration tests.
- `npm run check:static` — Run AST-based undeclared-identifier verification across `src/**/*.js`.
- `npm run test:e2e` — Run Chromium, Firefox and WebKit Playwright suites against the built production bundle (`npx playwright install` to install browsers).
- `npm run format:check` — Verify Prettier code formatting.
- `npm run build` — Build static production bundle in `dist/`.
- `npm audit` — Check the locked dependency tree against the npm advisory registry.
- `node scripts/verify-preview.mjs` — Check production-preview HTTP headers, MIME types, missing routes and release integrity.
- `node scripts/measure-perf.mjs` — Measure startup bundle sizes and offline cache groups.

## Implemented features

- **Branding & Landing UI**: REVIX R Monogram branding, `#2B2D21` / `#D9DADC` / `#FFC93C` palette, dark/light themes, accessible More Tools menu (`GRAVIPRESS`, `PRISMEX`), Precision Laser V3 animation, and local text/image previews.
- **Core PDF Engine (`src/pdf/`)**: Local PDF.js canvas rendering, pagination, pixel-verified thumbnail sidebar with loading placeholders and mode preservation, 25%–400% zoom, Fit width/page, preview and permanent rotation, metadata inspection, and two-row workspace toolbar.
- **Page Organization & History**: Organizer grid with stable page IDs, drag-and-drop/keyboard reordering, reverse, multi-page rotation, duplicate, delete, insert blank/external PDF, merge, extract, split to PDF/ZIP (`fflate`), and bounded 50-op / 64 MiB `DocumentHistory` undo/redo.
- **Interactive PDF Content, Annotations, Geometry, Customization & Forms**:
  - SVG content overlay (text boxes, PNG/JPEG/WebP images, vector shapes, layers, numeric inspector) and `pdf-lib` export.
  - Freehand drawing (`Pen`, `Pencil`, `Freehand Highlight`, whole-stroke `Eraser`), `TextLayer` markups, sticky notes, and Native vs Flattened annotation export.
  - Non-destructive `CropBox` cropping, bounded automatic whitespace detection, page presets (`A3`–`Tabloid`, `Custom`), batch scaling/alignment.
  - Text/image watermarks, headers/footers, dynamic page numbering, visual electronic signatures (drawn/typed/image), and native AcroForm editing with Interactive vs Flattened export.
- **Image Editing Engine (`src/image/`)**: Canvas 2D + SVG workspace for PNG, JPEG, and WebP with magic-byte/header validation, EXIF normalization, crop/resize/rotate/flip, adjustments, filters, drawing, shapes/text objects, layers, selection masks, and libwebp WASM fallback (`@jsquash/webp`).
- **Rich Document Workspace (`src/document/`)**: Lazy-loaded ProseMirror word-processor UI with a 5-tab ribbon (`Home`, `Insert`, `Layout`, `Review`, `View`), contextual sidebar, side-by-side layout, find/replace, outline navigation, tables (`prosemirror-tables`), local images, allowlisted hyperlinks, checklists, DOCX import/export (`docx`), paginated PDF export (`@pdf-lib/fontkit` + `LiberationSans`), Markdown/HTML/TXT export, and `DOMPurify` sanitization.
- **OCR & Searchable PDF (`src/ocr/`)**: Lazy-loaded local WASM OCR (`tesseract.js@7.0.0`) with bundled offline English (`eng`) + 20 on-demand SHA-256-verified languages in IndexedDB, preprocessing (grayscale, contrast, brightness, threshold, deskew, upscale, invert), PDF native text extraction vs OCR, bounded coordinate mapping, searchable PDF generation, and PDF-to-OCR scope transfer (`current`, `selected`, `all`).
- **Offline PWA & Release Isolation (`src/offline/`, `src/sw.js`)**: Versioned Service Worker asset caching, content integrity verification, waiting-update lifecycle, and staged offline preparation.

## Privacy, security & deployment

Files and edits stay in browser memory; downloads use the browser's local export flow. See:

- [Privacy Policy](docs/PRIVACY.md)
- [Security Architecture](docs/SECURITY.md)
- [Verification & Acceptance Record](docs/VERIFICATION.md)
- [Deployment Procedure](docs/DEPLOYMENT.md)
- [Changelog](CHANGELOG.md)

## Licensing

See the [REVIX rights notice](LICENSE) and [third-party notices](docs/THIRD-PARTY-NOTICES.md).
