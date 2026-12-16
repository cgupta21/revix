# REVIX v0.8.1 Release Notes — Header & More Tools UI Refinement

**Version:** `v0.8.1`  
**Base Release:** `v0.8.0`

## Summary of Changes

- **Header & More Tools Dropdown Redesign (`index.html`, `src/styles.css`, `src/app.js`):**
  - Replaced `<details class="more">` with an accessible `#more-tools` menu (`#more-tools-btn` + `#more-tools-menu`, `role="menu"` / `role="menuitem"`, `aria-expanded`, rotating SVG chevron).
  - Added `FILE UTILITIES` section label and individual icon cards for **GRAVIPRESS** (`Compress your files.`, `https://gravipress.pages.dev/`) and **PRISMEX** (`Convert file formats.`, `https://prismex.pages.dev/`) with external-link arrows; hid VaultForge until available.
  - Added opaque surface styling, hover/focus-visible states, subtle open/close transitions (`prefers-reduced-motion` compliant), light/dark theme support, mobile viewport overflow protection (`max-width: calc(100vw - 24px)`), outside-click close, `Escape` focus restoration, and `ArrowDown`/`ArrowUp`/`Home`/`End`/`Tab` keyboard navigation.
- **Regression Coverage (`tests/e2e/revix.spec.mjs`):**
  - Added cross-browser Playwright test `More Tools dropdown UI, keyboard navigation, themes, and mobile bounds` covering Chromium, Firefox, and WebKit.
