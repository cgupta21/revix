# REVIX v0.8.0 release notes

REVIX v0.8.0 introduces offline preparation and hardens how the app handles files, OCR models and release updates.

- Offline preparation now uses release-specific caches with verified assets. A waiting update activates after the previous release's tabs and installed app windows close. Older prepared files remain available to their release.
- REVIX continues to load PDF, image, document and OCR tools on demand. Offline preparation can include the editors, English OCR or both.
- Hardened DOCX ZIP validation and HTML import, including checks for corrupted archives, excessive expansion and embedded external images.
- The OCR worker now runs on verified model bytes. All 21 supported languages have pinned compressed and raw hashes. Batch memory and model download time are bounded.
- PDF export removes automatic actions and active multimedia while preserving the existing editing, standard forms, annotation and visual signature workflows.
- Release packaging adds production security headers, a static 404, a third-party notice bundle and documented privacy and release operations.

When an update is ready, export any work you want to keep, close all REVIX tabs and installed app windows, and reopen REVIX.
