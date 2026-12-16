# REVIX v0.8.2 Release Notes — PDF Workspace Toolbar & Sidebar Refinement

**Version:** `v0.8.2`  
**Base Release:** `v0.8.1`

## Summary of Changes

- **Two-Row PDF Workspace Toolbar (`index.html`, `src/styles.css`, `src/app.js`):**
  - Reorganized the PDF toolbar into two compact rows:
    - **Row 1 (Viewing & Navigation):** `.toolbar-mode-badge` (`#editor-mode` with icon), `#pdf-page-nav` (`#pdf-prev`, `#pdf-page-input`, `#pdf-page-total`, `#pdf-next`), `#pdf-history-controls` (`#pdf-undo`, `#pdf-redo`, `#pdf-history-toggle`), and `.zoom-controls` (`#zoom-out`, `#zoom-value`, `#zoom-in`).
    - **Row 2 (Editing Tools):** `#pdf-fit-width`, `#pdf-fit-page`, visual divider, `#pdf-mode-organizer`, `#pdf-mode-edit`, `#pdf-mode-annotate`, `#pdf-mode-crop`, `#pdf-mode-customize`, and `#pdf-mode-sign`.
  - Added consistent lightweight `14×14` SVG icons, uniform `28px` desktop / `36px` mobile touch target heights, `white-space: nowrap` labels, accessible tooltips, gold `[aria-pressed="true"]` active highlights, and zero-overflow responsive wrapping.
- **Sidebar & Sign & Fill Icon Fix (`src/app.js`, `index.html`, `src/styles.css`):**
  - Restored the missing Sign & Fill sidebar icon (`signature` + `edit` alias in `ICONS`), standardized all `11` sidebar icons to `16×16` (`14×14` mobile) with `1.6` stroke width, and refined hover, focus, active, and disabled states.
- **Verification:**
  - `150/150` unit tests, `150/150` affected cross-browser E2E tests (Chromium, Firefox, WebKit), `9/9` responsive viewports (`375px`–`1920px` with 45-page PDF), and targeted Service Worker update tests passed.
