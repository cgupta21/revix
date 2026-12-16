# REVIX v0.8.4 Release Notes — Professional Document Workspace Redesign

**Version:** `v0.8.4`  
**Base Release:** `v0.8.3`

## Summary of Changes

- **Side-by-Side Desktop Document Workspace (`index.html`, `src/styles.css`, `src/app.js`):**
  - Moved `#document-sidebar` inside `#editor-viewer-body` immediately after `#document-canvas-wrap` so document settings sit alongside the editing canvas on desktop rather than stacking below it.
  - Added `[data-workspace-mode='document']` layout rules to hide PDF/Image `.sidebar` and `.inspector` chrome, maximize editor width, and bound `.editor-body` height (`min(72vh, 720px); min-height: 480px`) so long documents scroll independently.
- **Word-Processor Ribbon & Contextual Controls (`index.html`, `src/document/workspace-ui.js`):**
  - Reorganized `#document-toolbar` into five tabs (`Home`, `Insert`, `Layout`, `Review`, `View`) with `ArrowLeft`/`ArrowRight` keyboard navigation and `#doc-panel-toggle` sidebar collapse.
  - Added `data-doc-contexts` filtering to `#document-sidebar` sections so only controls relevant to the active ribbon tab are displayed.
  - Preserved editor text selection and formatting across ribbon tab transitions.
- **Unclipped Margin Inputs & Responsive Stacking (`src/styles.css`):**
  - Updated `.doc-grid-2` to `grid-template-columns: repeat(2, minmax(0, 1fr))` and `.doc-input` to `min-width: 0; width: 100%; box-sizing: border-box`, eliminating right-edge clipping of `Bottom` and `Right` margin inputs.
  - Stacked `.editor-body` vertically at `@media (max-width: 960px)` for tablet and mobile viewports without horizontal overflow.
- **Status Bar Stats & Modal Export Dialog (`index.html`, `src/document/workspace-ui.js`, `src/app.js`):**
  - Moved `#doc-stat-words`, `#doc-stat-chars`, and `#doc-stat-paras` into `#doc-status-stats` inside `.editor-footer`.
  - Moved document export controls into `<dialog class="pf-dialog" id="dialog-doc-export">` with keyboard Escape support, deterministic focus restoration to `#export`, and automatic export invalidation on document edits.
- **Regression Coverage (`tests/e2e/phase06d.spec.mjs`, `tests/e2e/phase06a.spec.mjs`–`phase06c.spec.mjs`, `tests/e2e/phase08c.spec.mjs`):**
  - Updated document E2E workflows for ribbon tab navigation and `#dialog-doc-export`.
  - Added desktop side-by-side layout, unclipped margin input, bounded 500-paragraph DOCX height, ribbon selection preservation, Escape focus restoration, and edit invalidation assertions.

## Verification Baseline

- **Unit tests (`npm test`):** `152/152` passed
- **Cross-browser E2E (`playwright test`):** `87/87` Chromium, `87/87` Firefox, `87/87` WebKit (`261/261` browser executions; `413/413` combined)
- **Static analysis (`npm run check:static`):** `104` files, `0` issues
- **Security & hygiene:** `npm audit` `0` vulnerabilities; Prettier formatting and `git diff --check` passed
- **Roadmap:** `16/16` milestones completed
