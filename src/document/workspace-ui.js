import { NodeSelection, TextSelection } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import {
  addTableColAfter,
  addTableColBefore,
  addTableRowAfter,
  addTableRowBefore,
  adjustBlockIndent,
  clearFormatting,
  clearParagraphFormatting,
  deleteCurrentTable,
  deleteSelectedImage,
  deleteTableCol,
  deleteTableRow,
  getActiveFormattingState,
  insertDocumentImage,
  insertHorizontalRule,
  insertPageBreak,
  insertTable,
  mergeTableCells,
  removeDocumentLink,
  selectAllDocument,
  setBlockAttrs,
  setDocumentBlockType,
  setDocumentLink,
  setMarkAttribute,
  setTableBorderColor,
  setTableCellAlign,
  setTableCellBackground,
  splitTableCell,
  toggleBlockquote,
  toggleDocumentList,
  toggleDocumentMark,
  toggleTableHeaderColumn,
  toggleTableHeaderRow,
  toggleTaskItemChecked,
  toggleTaskList,
  updateSelectedImageAttrs,
} from './commands.js';
import { fromPoints, toPoints } from './layout.js';
import { DOCUMENT_LIMITS, formatBytes } from './limits.js';
import { DOCUMENT_FONT_SIZES, DOCUMENT_FONTS } from './schema.js';
import { findMatchesInDoc, replaceAllInState, replaceMatchInState } from './search.js';
import {
  isSafeEmbeddedImageSrc,
  sanitizeHtmlAllowlist,
  sanitizeSafeUrl,
} from './security.js';
import { resolveDocumentExportFilename } from './session.js';

export class DocumentWorkspaceUI {
  constructor({
    viewerBody,
    toolbarEl,
    mountEl,
    canvasWrapEl,
    pageEl,
    sidebarEl,
    onStateChange,
    onStatus,
    onConfirmReset,
  }) {
    this.viewerBody = viewerBody;
    this.toolbarEl = toolbarEl;
    this.mountEl = mountEl;
    this.canvasWrapEl = canvasWrapEl;
    this.pageEl = pageEl;
    this.sidebarEl = sidebarEl;
    this.onStateChange = onStateChange || (() => {});
    this.onStatus = onStatus || (() => {});
    this.onConfirmReset = onConfirmReset || (() => Promise.resolve(true));

    this.session = null;
    this.view = null;
    this.zoomPercent = 100;
    this.searchMatches = [];
    this.searchIndex = -1;
    this.preparedExport = null;
    this.preparedUrl = null;
    this.previewMode = false;
    this.previewPageIdx = 0;
    this._previewTimer = null;
    this._exportInFlight = false;
    this._cleanups = [];
    this._bound = false;
  }

  mount(session) {
    this.unmount();
    this.session = session;
    if (!this.mountEl || !session?.state) return;

    this.mountEl.innerHTML = '';
    this.view = new EditorView(this.mountEl, {
      state: session.state,
      attributes: {
        class: 'revix-doc-prosemirror',
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-label': 'Document editor canvas',
      },
      nodeViews: {
        task_item: (node, view, getPos) => this._createTaskItemView(node, view, getPos),
        doc_image: (node, view, getPos) => this._createImageView(node, view, getPos),
      },
      transformPastedHTML: (html) => this._sanitizeAndIngestPastedHtml(html),
      handleDrop: (_view, event) => {
        const files = Array.from(event.dataTransfer?.files || []).filter((f) =>
          /^image\/(png|jpeg|webp)$/i.test(f.type),
        );
        if (files.length === 0) return false;
        event.preventDefault();
        this._insertLocalImageFiles(files);
        return true;
      },
      handlePaste: (_view, event) => {
        const files = Array.from(event.clipboardData?.files || []).filter((f) =>
          /^image\/(png|jpeg|webp)$/i.test(f.type),
        );
        if (files.length === 0) return false;
        event.preventDefault();
        this._insertLocalImageFiles(files);
        return true;
      },
      dispatchTransaction: (tr) => {
        if (!this.session || !this.view) return;
        const result = this.session.applyTransaction(tr);
        if (!result.ok) {
          this.onStatus(result.error || 'Edit exceeds document limits.');
          return;
        }
        this.view.updateState(this.session.state);
        if (result.docChanged) {
          this.invalidatePreparedExport();
          this.refreshSearchMatches(false);
        }
        this.syncUI();
        this.onStateChange();
      },
    });

    if (!this._bound) {
      this._bindControls();
      this._bound = true;
    }

    this.populateSelects();
    this.zoomPercent = 100;
    this.applyZoom();
    this.setRibbonTab('home');
    this.syncExportFilename();
    this.syncUI();
    this.viewerBody?.setAttribute('data-document-ready', 'true');
  }

  unmount() {
    this.viewerBody?.removeAttribute('data-document-ready');
    this.invalidatePreparedExport();
    const expDlg = document.getElementById('dialog-doc-export');
    if (expDlg?.open) expDlg.close();
    if (this.view) {
      this.view.destroy();
      this.view = null;
    }
    if (this.mountEl) {
      this.mountEl.innerHTML = '';
    }
    this.searchMatches = [];
    this.searchIndex = -1;
    this.session = null;
  }

  destroy() {
    this.unmount();
    for (const off of this._cleanups) off();
    this._cleanups = [];
    this._bound = false;
  }

  _on(el, event, handler) {
    if (!el) return;
    el.addEventListener(event, handler);
    this._cleanups.push(() => el.removeEventListener(event, handler));
  }

  _runCommand(cmd) {
    if (!this.view || !this.session) return false;
    const ok = cmd(this.view.state, this.view.dispatch, this.view);
    this.view.focus();
    return ok;
  }

  _bindToolbarButton(id, cmdFactory) {
    const btn = document.getElementById(id);
    if (!btn) return;
    this._on(btn, 'mousedown', (e) => {
      e.preventDefault();
    });
    this._on(btn, 'click', () => {
      this._runCommand(cmdFactory());
    });
  }

  populateSelects() {
    const fontSel = document.getElementById('doc-font-family');
    if (fontSel && fontSel.options.length === 0) {
      for (const f of DOCUMENT_FONTS) {
        const opt = document.createElement('option');
        opt.value = f.value;
        opt.textContent = f.label;
        fontSel.appendChild(opt);
      }
    }
    const sizeSel = document.getElementById('doc-font-size');
    if (sizeSel && sizeSel.options.length === 0) {
      for (const s of DOCUMENT_FONT_SIZES) {
        const opt = document.createElement('option');
        opt.value = s;
        opt.textContent = s;
        sizeSel.appendChild(opt);
      }
    }
  }

  _bindControls() {
    this._bindToolbarButton('doc-bold', () => toggleDocumentMark('strong'));
    this._bindToolbarButton('doc-italic', () => toggleDocumentMark('em'));
    this._bindToolbarButton('doc-underline', () => toggleDocumentMark('underline'));
    this._bindToolbarButton('doc-strike', () => toggleDocumentMark('strike'));
    this._bindToolbarButton('doc-sup', () => toggleDocumentMark('superscript'));
    this._bindToolbarButton('doc-sub', () => toggleDocumentMark('subscript'));
    this._bindToolbarButton('doc-clear-format', () => clearFormatting);

    this._bindToolbarButton('doc-align-left', () => setBlockAttrs({ align: 'left' }));
    this._bindToolbarButton('doc-align-center', () => setBlockAttrs({ align: 'center' }));
    this._bindToolbarButton('doc-align-right', () => setBlockAttrs({ align: 'right' }));
    this._bindToolbarButton('doc-align-justify', () =>
      setBlockAttrs({ align: 'justify' }),
    );

    this._bindToolbarButton('doc-bullet-list', () => toggleDocumentList('bullet_list'));
    this._bindToolbarButton('doc-ordered-list', () => toggleDocumentList('ordered_list'));
    this._bindToolbarButton('doc-indent-dec', () => adjustBlockIndent(-1));
    this._bindToolbarButton('doc-indent-inc', () => adjustBlockIndent(1));
    this._bindToolbarButton('doc-blockquote', () => toggleBlockquote);
    this._bindToolbarButton('doc-hr', () => insertHorizontalRule);
    this._bindToolbarButton('doc-page-break', () => insertPageBreak);
    this._bindToolbarButton('doc-select-all', () => selectAllDocument);

    const undoBtn = document.getElementById('doc-undo');
    if (undoBtn) {
      this._on(undoBtn, 'mousedown', (e) => e.preventDefault());
      this._on(undoBtn, 'click', () => {
        if (this.session?.undo()) {
          this.view?.updateState(this.session.state);
          this.invalidatePreparedExport();
          this.syncUI();
          this.onStateChange();
        }
        this.view?.focus();
      });
    }

    const redoBtn = document.getElementById('doc-redo');
    if (redoBtn) {
      this._on(redoBtn, 'mousedown', (e) => e.preventDefault());
      this._on(redoBtn, 'click', () => {
        if (this.session?.redo()) {
          this.view?.updateState(this.session.state);
          this.invalidatePreparedExport();
          this.syncUI();
          this.onStateChange();
        }
        this.view?.focus();
      });
    }

    const fontSel = document.getElementById('doc-font-family');
    this._on(fontSel, 'change', () => {
      const val = fontSel.value;
      this._runCommand(setMarkAttribute('font_family', val ? { family: val } : null));
    });

    const sizeSel = document.getElementById('doc-font-size');
    this._on(sizeSel, 'change', () => {
      const val = sizeSel.value;
      this._runCommand(setMarkAttribute('font_size', val ? { size: val } : null));
    });

    const textColor = document.getElementById('doc-text-color');
    this._on(textColor, 'input', () => {
      this._runCommand(setMarkAttribute('text_color', { color: textColor.value }));
    });

    const highlightColor = document.getElementById('doc-highlight-color');
    this._on(highlightColor, 'input', () => {
      this._runCommand(setMarkAttribute('highlight', { color: highlightColor.value }));
    });

    this._bindToolbarButton('doc-highlight-clear', () =>
      setMarkAttribute('highlight', null),
    );

    const blockSel = document.getElementById('doc-block-type');
    this._on(blockSel, 'change', () => {
      const val = blockSel.value;
      if (val === 'paragraph') {
        this._runCommand(setDocumentBlockType('paragraph'));
      } else if (val === 'code_block') {
        this._runCommand(setDocumentBlockType('code_block'));
      } else if (/^h([1-6])$/.test(val)) {
        const level = Number(val.slice(1));
        this._runCommand(setDocumentBlockType('heading', { level }));
      }
    });

    const lineHeightSel = document.getElementById('doc-line-height');
    this._on(lineHeightSel, 'change', () => {
      const lh = Number(lineHeightSel.value) || 1.5;
      this._runCommand(setBlockAttrs({ lineHeight: lh }));
    });

    const spaceAfterSel = document.getElementById('doc-space-after');
    this._on(spaceAfterSel, 'change', () => {
      const sa = Number(spaceAfterSel.value);
      this._runCommand(setBlockAttrs({ spaceAfter: Number.isFinite(sa) ? sa : 8 }));
    });

    const spaceBeforeSel = document.getElementById('doc-space-before');
    this._on(spaceBeforeSel, 'change', () => {
      const sb = Number(spaceBeforeSel.value);
      this._runCommand(setBlockAttrs({ spaceBefore: Number.isFinite(sb) ? sb : 0 }));
    });

    const paraShading = document.getElementById('doc-para-shading');
    this._on(paraShading, 'input', () => {
      this._runCommand(setBlockAttrs({ shading: paraShading.value }));
    });
    this._bindToolbarButton('doc-para-shading-clear', () =>
      setBlockAttrs({ shading: '' }),
    );

    const paraBorder = document.getElementById('doc-para-border');
    this._on(paraBorder, 'change', () => {
      this._runCommand(setBlockAttrs({ border: paraBorder.value }));
    });

    this._bindToolbarButton('doc-task-list', () => toggleTaskList);
    this._bindToolbarButton('doc-clear-para', () => clearParagraphFormatting);

    // Table insertion & editing
    this._on(document.getElementById('doc-table-insert'), 'click', () => {
      const rows = Number(document.getElementById('doc-table-rows')?.value) || 3;
      const cols = Number(document.getElementById('doc-table-cols')?.value) || 3;
      const ok = this._runCommand(insertTable(rows, cols, true));
      if (!ok) {
        this.onStatus('Table dimensions exceed document limits.');
      }
    });
    this._bindToolbarButton('doc-tbl-row-before', () => addTableRowBefore);
    this._bindToolbarButton('doc-tbl-row-after', () => addTableRowAfter);
    this._bindToolbarButton('doc-tbl-row-del', () => deleteTableRow);
    this._bindToolbarButton('doc-tbl-col-before', () => addTableColBefore);
    this._bindToolbarButton('doc-tbl-col-after', () => addTableColAfter);
    this._bindToolbarButton('doc-tbl-col-del', () => deleteTableCol);
    this._bindToolbarButton('doc-tbl-merge', () => mergeTableCells);
    this._bindToolbarButton('doc-tbl-split', () => splitTableCell);
    this._bindToolbarButton('doc-tbl-hdr-row', () => toggleTableHeaderRow);
    this._bindToolbarButton('doc-tbl-hdr-col', () => toggleTableHeaderColumn);
    this._bindToolbarButton('doc-tbl-delete', () => deleteCurrentTable);

    const tblBg = document.getElementById('doc-tbl-bg');
    this._on(tblBg, 'input', () => {
      this._runCommand(setTableCellBackground(tblBg.value));
    });
    const tblAlign = document.getElementById('doc-tbl-align');
    this._on(tblAlign, 'change', () => {
      this._runCommand(setTableCellAlign(tblAlign.value));
    });
    const tblBorder = document.getElementById('doc-tbl-border');
    this._on(tblBorder, 'input', () => {
      this._runCommand(setTableBorderColor(tblBorder.value));
    });

    // Image insertion & properties
    const imgInput = document.getElementById('doc-image-file-input');
    let replaceTargetMode = false;
    this._on(document.getElementById('doc-image-insert-btn'), 'click', () => {
      replaceTargetMode = false;
      imgInput?.click();
    });
    this._on(document.getElementById('doc-img-replace-btn'), 'click', () => {
      replaceTargetMode = true;
      imgInput?.click();
    });
    this._on(imgInput, 'change', async () => {
      const files = Array.from(imgInput.files || []);
      imgInput.value = '';
      if (!files.length) return;
      if (replaceTargetMode) {
        await this._replaceSelectedImageFile(files[0]);
      } else {
        await this._insertLocalImageFiles(files);
      }
    });

    const imgW = document.getElementById('doc-img-width');
    const imgH = document.getElementById('doc-img-height');
    const imgAspect = document.getElementById('doc-img-aspect');
    this._on(imgW, 'change', () => {
      const active = this.session?.state && getActiveFormattingState(this.session.state);
      const selImg = active?.selectedImage?.attrs;
      if (!selImg) return;
      const w = Math.max(24, Math.min(1600, Number(imgW.value) || selImg.width));
      const locked = imgAspect ? imgAspect.checked : selImg.aspectLocked;
      const h = locked
        ? Math.max(24, Math.round((w * selImg.naturalHeight) / selImg.naturalWidth))
        : selImg.height;
      this._runCommand(
        updateSelectedImageAttrs({ width: w, height: h, aspectLocked: locked }),
      );
    });
    this._on(imgH, 'change', () => {
      const active = this.session?.state && getActiveFormattingState(this.session.state);
      const selImg = active?.selectedImage?.attrs;
      if (!selImg) return;
      const h = Math.max(24, Math.min(1600, Number(imgH.value) || selImg.height));
      const locked = imgAspect ? imgAspect.checked : selImg.aspectLocked;
      const w = locked
        ? Math.max(24, Math.round((h * selImg.naturalWidth) / selImg.naturalHeight))
        : selImg.width;
      this._runCommand(
        updateSelectedImageAttrs({ width: w, height: h, aspectLocked: locked }),
      );
    });
    this._on(imgAspect, 'change', () => {
      this._runCommand(
        updateSelectedImageAttrs({ aspectLocked: Boolean(imgAspect.checked) }),
      );
    });
    const imgAlign = document.getElementById('doc-img-align');
    this._on(imgAlign, 'change', () => {
      this._runCommand(updateSelectedImageAttrs({ align: imgAlign.value }));
    });
    const imgAlt = document.getElementById('doc-img-alt');
    this._on(imgAlt, 'change', () => {
      this._runCommand(updateSelectedImageAttrs({ alt: imgAlt.value }));
    });
    const imgCap = document.getElementById('doc-img-caption');
    this._on(imgCap, 'change', () => {
      this._runCommand(updateSelectedImageAttrs({ caption: imgCap.value }));
    });
    this._bindToolbarButton('doc-img-delete', () => deleteSelectedImage);

    // Hyperlink controls
    this._on(document.getElementById('doc-link-apply'), 'click', () => {
      const href = document.getElementById('doc-link-href')?.value || '';
      const text = document.getElementById('doc-link-text')?.value || '';
      const ok = this._runCommand(setDocumentLink({ href, text }));
      if (!ok) {
        this.onStatus('Rejected unsafe or invalid hyperlink URL.');
      } else {
        this.onStatus('Hyperlink applied.');
      }
    });
    this._bindToolbarButton('doc-link-remove', () => removeDocumentLink);
    this._on(document.getElementById('doc-link-open'), 'click', () => {
      const href = document.getElementById('doc-link-href')?.value || '';
      const safe = sanitizeSafeUrl(href);
      if (!safe) {
        this.onStatus('Cannot open unsafe or invalid link URL.');
        return;
      }
      window.open(safe, '_blank', 'noopener,noreferrer');
    });

    this._on(document.getElementById('doc-zoom-in'), 'click', () => this.adjustZoom(25));
    this._on(document.getElementById('doc-zoom-out'), 'click', () =>
      this.adjustZoom(-25),
    );
    this._on(document.getElementById('doc-zoom-fit'), 'click', () => this.fitToWidth());

    // Find & replace
    const findInput = document.getElementById('doc-find-input');
    const findCase = document.getElementById('doc-find-case');
    const findWhole = document.getElementById('doc-find-whole');
    this._on(findInput, 'input', () => this.refreshSearchMatches(true));
    this._on(findCase, 'change', () => this.refreshSearchMatches(true));
    this._on(findWhole, 'change', () => this.refreshSearchMatches(true));
    this._on(document.getElementById('doc-find-prev'), 'click', () =>
      this.stepSearchMatch(-1),
    );
    this._on(document.getElementById('doc-find-next'), 'click', () =>
      this.stepSearchMatch(1),
    );
    this._on(document.getElementById('doc-replace-one'), 'click', () =>
      this.replaceCurrentMatch(),
    );
    this._on(document.getElementById('doc-replace-all'), 'click', () =>
      this.replaceAllMatches(),
    );

    // Reset & Export
    this._on(document.getElementById('doc-reset-btn'), 'click', async () => {
      if (!this.session) return;
      const ok = await this.onConfirmReset();
      if (!ok) return;
      if (this.session.resetToInitial()) {
        this.view?.updateState(this.session.state);
        this.invalidatePreparedExport();
        this.syncUI();
        this.onStateChange();
        this.onStatus('Document reset to initial state.');
      }
    });

    const formatSel = document.getElementById('doc-export-format');
    this._on(formatSel, 'change', () => {
      this.syncExportFilename();
      this.invalidatePreparedExport();
      this.syncExportFormatNote();
    });

    this._on(document.getElementById('doc-export-prepare'), 'click', () => {
      this.prepareExport();
    });

    // Page layout & Header/Footer controls
    this._on(document.getElementById('doc-page-apply'), 'click', () => {
      if (!this.session) return;
      const preset = document.getElementById('doc-page-preset')?.value || 'A4';
      const orientation = document.getElementById('doc-page-orient')?.value || 'portrait';
      const unit = document.getElementById('doc-page-unit')?.value || 'mm';
      const marginPreset =
        document.getElementById('doc-margin-preset')?.value || 'normal';
      const res = this.session.setPageSettings({
        preset,
        orientation,
        unit,
        marginPreset,
        marginTopPt: toPoints(document.getElementById('doc-margin-top')?.value, unit),
        marginBottomPt: toPoints(
          document.getElementById('doc-margin-bottom')?.value,
          unit,
        ),
        marginLeftPt: toPoints(document.getElementById('doc-margin-left')?.value, unit),
        marginRightPt: toPoints(document.getElementById('doc-margin-right')?.value, unit),
      });
      if (!res.ok) {
        this.onStatus(res.error || 'Invalid page settings.');
        return;
      }
      this.invalidatePreparedExport();
      this.syncUI();
      this.onStateChange();
      this.onStatus('Page layout updated.');
    });

    this._on(document.getElementById('doc-hf-apply'), 'click', () => {
      if (!this.session) return;
      this.session.setHeaderFooter({
        headerText: document.getElementById('doc-header-text')?.value || '',
        footerText: document.getElementById('doc-footer-text')?.value || '',
        showPageNumbers: Boolean(document.getElementById('doc-hf-numbers')?.checked),
        differentFirstPage: Boolean(
          document.getElementById('doc-hf-first-diff')?.checked,
        ),
      });
      this.invalidatePreparedExport();
      this.syncUI();
      this.onStateChange();
      this.onStatus('Header and footer updated.');
    });

    this._on(document.getElementById('doc-preview-toggle'), 'click', () => {
      this.previewMode = !this.previewMode;
      this.previewPageIdx = 0;
      this.syncPaginatedPreview();
    });
    this._on(document.getElementById('doc-page-prev'), 'click', () => {
      this.previewPageIdx = Math.max(0, this.previewPageIdx - 1);
      this.syncPaginatedPreview();
    });
    this._on(document.getElementById('doc-page-next'), 'click', () => {
      this.previewPageIdx++;
      this.syncPaginatedPreview();
    });

    for (const tabBtn of document.querySelectorAll('[data-doc-tab]')) {
      this._on(tabBtn, 'click', () => {
        this.setRibbonTab(tabBtn.dataset.docTab);
      });
    }
    const tabList = document.querySelector('.doc-ribbon-tabs');
    this._on(tabList, 'keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      const tabs = Array.from(document.querySelectorAll('[data-doc-tab]'));
      const idx = tabs.indexOf(document.activeElement);
      if (idx < 0) return;
      e.preventDefault();
      const next =
        tabs[(idx + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length];
      next?.focus();
      this.setRibbonTab(next?.dataset.docTab);
    });

    const panelToggle = document.getElementById('doc-panel-toggle');
    this._on(panelToggle, 'click', () => {
      if (!this.sidebarEl) return;
      const collapsed = this.sidebarEl.dataset.collapsed === 'true';
      this.sidebarEl.dataset.collapsed = collapsed ? 'false' : 'true';
      panelToggle.setAttribute('aria-expanded', collapsed ? 'true' : 'false');
    });

    const exportDlg = document.getElementById('dialog-doc-export');
    this._on(exportDlg, 'close', () => {
      const target = this._exportReturnFocus;
      this._exportReturnFocus = null;
      if (target && typeof target.focus === 'function' && target.isConnected) {
        target.focus();
        requestAnimationFrame(() => {
          if (document.activeElement !== target && target.isConnected) {
            target.focus();
          }
        });
      }
    });

    this._on(document.getElementById('doc-export-cancel'), 'click', () => {
      this.invalidatePreparedExport();
      const dlg = document.getElementById('dialog-doc-export');
      if (dlg?.open) dlg.close();
    });

    const dlLink = document.getElementById('doc-export-download-link');
    this._on(dlLink, 'click', () => {
      if (!this.preparedExport || !this.session) return;
      this.session.markExported();
      this.syncUI();
      this.onStateChange();
      this.onStatus(`Download started: ${this.preparedExport.fileName}`);
    });
  }

  setRibbonTab(tabName = 'home') {
    const valid = ['home', 'insert', 'layout', 'review', 'view'];
    const activeTab = valid.includes(tabName) ? tabName : 'home';
    this.activeRibbonTab = activeTab;

    for (const btn of document.querySelectorAll('[data-doc-tab]')) {
      btn.setAttribute(
        'aria-selected',
        btn.dataset.docTab === activeTab ? 'true' : 'false',
      );
    }
    for (const panel of document.querySelectorAll('[data-doc-panel]')) {
      panel.hidden = panel.dataset.docPanel !== activeTab;
    }
    this._syncSidebarContext();
  }

  _syncSidebarContext() {
    if (!this.sidebarEl) return;
    const activeTab = this.activeRibbonTab || 'home';
    for (const sec of this.sidebarEl.querySelectorAll(
      '.doc-panel-section[data-doc-contexts]',
    )) {
      const contexts = (sec.dataset.docContexts || '').split(/\s+/).filter(Boolean);
      const matchesTab = contexts.includes(activeTab);
      if (sec.id === 'doc-table-context' || sec.id === 'doc-image-context') {
        sec.dataset.tabAllowed = matchesTab ? 'true' : 'false';
        if (!matchesTab) sec.hidden = true;
      } else {
        sec.hidden = !matchesTab;
      }
    }
  }

  openExportDialog() {
    const active = document.activeElement;
    this._exportReturnFocus =
      active instanceof HTMLElement && active !== document.body
        ? active
        : document.getElementById('export');
    this.syncExportFilename();
    this.syncExportFormatNote();
    const dlg = document.getElementById('dialog-doc-export');
    if (dlg && !dlg.open) {
      dlg.showModal?.();
      const focusTarget = document.getElementById('doc-export-filename');
      focusTarget?.focus?.();
    }
  }

  adjustZoom(delta) {
    const next = Math.max(
      DOCUMENT_LIMITS.minZoomPercent,
      Math.min(DOCUMENT_LIMITS.maxZoomPercent, this.zoomPercent + delta),
    );
    this.zoomPercent = next;
    this.applyZoom();
  }

  fitToWidth() {
    if (!this.canvasWrapEl) {
      this.zoomPercent = 100;
      this.applyZoom();
      return;
    }
    const available = Math.max(320, this.canvasWrapEl.clientWidth - 48);
    const pct = Math.round((available / 760) * 100);
    this.zoomPercent = Math.max(
      DOCUMENT_LIMITS.minZoomPercent,
      Math.min(DOCUMENT_LIMITS.maxZoomPercent, pct),
    );
    this.applyZoom();
  }

  applyZoom() {
    if (this.pageEl) {
      const scale = this.zoomPercent / 100;
      this.pageEl.style.transform = scale === 1 ? '' : `scale(${scale})`;
      this.pageEl.style.transformOrigin = 'top center';
    }
    const label = document.getElementById('doc-zoom-label');
    if (label) {
      label.textContent = `${this.zoomPercent}%`;
    }
  }

  refreshSearchMatches(selectFirst = true) {
    if (!this.session?.state) return;
    const query = document.getElementById('doc-find-input')?.value || '';
    const caseSensitive = Boolean(document.getElementById('doc-find-case')?.checked);
    const wholeWord = Boolean(document.getElementById('doc-find-whole')?.checked);
    const { matches, truncated } = findMatchesInDoc(this.session.state.doc, query, {
      caseSensitive,
      wholeWord,
    });
    this.searchMatches = matches;
    this.searchIndex = matches.length > 0 ? 0 : -1;

    const countEl = document.getElementById('doc-find-count');
    if (countEl) {
      if (!query) {
        countEl.textContent = '0 matches';
      } else if (matches.length === 0) {
        countEl.textContent = '0 matches';
      } else {
        const suffix = truncated ? '+' : '';
        countEl.textContent = `${this.searchIndex + 1} of ${matches.length}${suffix}`;
      }
    }

    if (selectFirst && this.searchIndex >= 0) {
      this.selectSearchMatch(this.searchIndex);
    }
  }

  selectSearchMatch(index) {
    if (!this.view || index < 0 || index >= this.searchMatches.length) return;
    const m = this.searchMatches[index];
    const tr = this.view.state.tr
      .setSelection(TextSelection.create(this.view.state.doc, m.from, m.to))
      .scrollIntoView();
    this.view.dispatch(tr);
    const countEl = document.getElementById('doc-find-count');
    if (countEl) {
      countEl.textContent = `${index + 1} of ${this.searchMatches.length}`;
    }
  }

  stepSearchMatch(delta) {
    if (this.searchMatches.length === 0) {
      this.refreshSearchMatches(true);
      return;
    }
    this.searchIndex =
      (this.searchIndex + delta + this.searchMatches.length) % this.searchMatches.length;
    this.selectSearchMatch(this.searchIndex);
  }

  replaceCurrentMatch() {
    if (!this.view || !this.session) return;
    if (this.searchMatches.length === 0 || this.searchIndex < 0) {
      this.refreshSearchMatches(true);
      if (this.searchIndex < 0) return;
    }
    const match = this.searchMatches[this.searchIndex];
    const replacement = document.getElementById('doc-replace-input')?.value || '';
    const tr = replaceMatchInState(this.view.state, match, replacement);
    if (tr) {
      this.view.dispatch(tr);
      this.refreshSearchMatches(true);
      this.onStatus('Replaced 1 match.');
    }
  }

  replaceAllMatches() {
    if (!this.view || !this.session) return;
    const query = document.getElementById('doc-find-input')?.value || '';
    const replacement = document.getElementById('doc-replace-input')?.value || '';
    const caseSensitive = Boolean(document.getElementById('doc-find-case')?.checked);
    const wholeWord = Boolean(document.getElementById('doc-find-whole')?.checked);
    const { tr, count } = replaceAllInState(this.view.state, query, replacement, {
      caseSensitive,
      wholeWord,
    });
    if (tr && count > 0) {
      this.view.dispatch(tr);
      this.refreshSearchMatches(false);
      this.onStatus(`Replaced ${count} match${count === 1 ? '' : 'es'}.`);
    } else {
      this.onStatus('No matches found to replace.');
    }
  }

  syncExportFilename() {
    if (!this.session) return;
    const nameInput = document.getElementById('doc-export-filename');
    const formatSel = document.getElementById('doc-export-format');
    if (!nameInput || !formatSel) return;
    const currentVal = nameInput.value.trim() || this.session.fileName;
    nameInput.value = resolveDocumentExportFilename(currentVal, formatSel.value);
  }

  syncExportFormatNote() {
    const formatSel = document.getElementById('doc-export-format');
    const noteEl = document.getElementById('doc-export-note');
    if (!formatSel || !noteEl) return;
    const notes = {
      docx: 'Word (.docx) exports editable paragraphs, tables, lists, images, and page layout.',
      pdf: 'Paginated PDF (.pdf) exports searchable text with page headers, footers, and margins.',
      html: 'Standalone HTML (.html) preserves supported formatting and embeds images locally.',
      md: 'Markdown (.md / .zip) exports plain Markdown (bundles images as ZIP when present).',
      txt: 'Plain text (.txt) export strips rich formatting and styles.',
    };
    noteEl.textContent = notes[formatSel.value] || notes.html;
    noteEl.hidden = false;
  }

  invalidatePreparedExport() {
    if (this.preparedUrl) {
      URL.revokeObjectURL(this.preparedUrl);
      this.preparedUrl = null;
    }
    this.preparedExport = null;
    const panel = document.getElementById('doc-export-ready-panel');
    if (panel) panel.hidden = true;
    const dlLink = document.getElementById('doc-export-download-link');
    if (dlLink) {
      dlLink.removeAttribute('href');
      dlLink.removeAttribute('download');
    }
  }

  async prepareExport() {
    if (!this.session || this._exportInFlight) return null;
    this._exportInFlight = true;
    this.invalidatePreparedExport();
    const prepareBtn = document.getElementById('doc-export-prepare');
    if (prepareBtn) prepareBtn.disabled = true;

    try {
      const format = document.getElementById('doc-export-format')?.value || 'html';
      const rawName =
        document.getElementById('doc-export-filename')?.value || this.session.fileName;
      this.onStatus(`Preparing ${format.toUpperCase()} export…`);

      let result;
      if (format === 'txt') result = this.session.exportTxt({ fileName: rawName });
      else if (format === 'md')
        result = this.session.exportMarkdown({ fileName: rawName });
      else if (format === 'docx')
        result = await this.session.exportDocx({ fileName: rawName });
      else if (format === 'pdf')
        result = await this.session.exportPdf({ fileName: rawName });
      else result = this.session.exportHtml({ fileName: rawName });

      if (!result || !result.ok) {
        this.onStatus(result?.error || 'Document export failed.');
        return null;
      }

      this.preparedExport = result;
      this.preparedUrl = URL.createObjectURL(result.blob);

      const panel = document.getElementById('doc-export-ready-panel');
      const dlLink = document.getElementById('doc-export-download-link');
      const metaEl = document.getElementById('doc-export-meta');
      if (dlLink) {
        dlLink.href = this.preparedUrl;
        dlLink.download = result.fileName;
      }
      if (metaEl) {
        const warnCount = result.warnings?.length || 0;
        const warnNote = warnCount ? ` · ${warnCount} compatibility note(s)` : '';
        metaEl.textContent = `${result.fileName} (${formatBytes(result.bytes.length)})${warnNote}`;
      }
      if (panel) {
        panel.hidden = false;
      }
      this.onStatus(`Document ready to download: ${result.fileName}`);
      return result;
    } finally {
      this._exportInFlight = false;
      if (prepareBtn) prepareBtn.disabled = false;
    }
  }

  syncUI() {
    if (!this.session?.state) return;
    const active = getActiveFormattingState(this.session.state);

    const toggleMap = {
      'doc-bold': active.bold,
      'doc-italic': active.italic,
      'doc-underline': active.underline,
      'doc-strike': active.strike,
      'doc-sup': active.superscript,
      'doc-sub': active.subscript,
      'doc-align-left': active.align === 'left',
      'doc-align-center': active.align === 'center',
      'doc-align-right': active.align === 'right',
      'doc-align-justify': active.align === 'justify',
      'doc-bullet-list': active.inBulletList,
      'doc-ordered-list': active.inOrderedList,
      'doc-task-list': active.inTaskList,
      'doc-blockquote': active.inBlockquote,
    };

    for (const [id, isActive] of Object.entries(toggleMap)) {
      const el = document.getElementById(id);
      if (el) {
        el.classList.toggle('is-active', Boolean(isActive));
        el.setAttribute('aria-pressed', isActive ? 'true' : 'false');
      }
    }

    const blockSel = document.getElementById('doc-block-type');
    if (blockSel) {
      if (active.blockType === 'heading' && active.headingLevel >= 1) {
        blockSel.value = `h${active.headingLevel}`;
      } else if (active.blockType === 'code_block') {
        blockSel.value = 'code_block';
      } else {
        blockSel.value = 'paragraph';
      }
    }

    const fontSel = document.getElementById('doc-font-family');
    if (fontSel) fontSel.value = active.fontFamily || '';

    const sizeSel = document.getElementById('doc-font-size');
    if (sizeSel) sizeSel.value = active.fontSize || '';

    const lineSel = document.getElementById('doc-line-height');
    if (lineSel) lineSel.value = String(active.lineHeight || 1.5);

    const spaceSel = document.getElementById('doc-space-after');
    if (spaceSel) spaceSel.value = String(active.spaceAfter ?? 8);

    const spaceBeforeSel = document.getElementById('doc-space-before');
    if (spaceBeforeSel) spaceBeforeSel.value = String(active.spaceBefore ?? 0);

    const paraBorder = document.getElementById('doc-para-border');
    if (paraBorder) paraBorder.value = active.border || '';

    const tableCtx = document.getElementById('doc-table-context');
    if (tableCtx) {
      const allow = tableCtx.dataset.tabAllowed !== 'false';
      tableCtx.hidden = !allow || !active.inTable;
    }
    const mergeBtn = document.getElementById('doc-tbl-merge');
    if (mergeBtn) mergeBtn.disabled = !active.canMergeCells;
    const splitBtn = document.getElementById('doc-tbl-split');
    if (splitBtn) splitBtn.disabled = !active.canSplitCell;

    const imgCtx = document.getElementById('doc-image-context');
    if (imgCtx) {
      const allowImg = imgCtx.dataset.tabAllowed !== 'false';
      imgCtx.hidden = !allowImg || !active.selectedImage;
      if (active.selectedImage) {
        const a = active.selectedImage.attrs;
        const wEl = document.getElementById('doc-img-width');
        const hEl = document.getElementById('doc-img-height');
        const aspEl = document.getElementById('doc-img-aspect');
        const alEl = document.getElementById('doc-img-align');
        const altEl = document.getElementById('doc-img-alt');
        const capEl = document.getElementById('doc-img-caption');
        if (wEl && document.activeElement !== wEl) wEl.value = String(a.width);
        if (hEl && document.activeElement !== hEl) hEl.value = String(a.height);
        if (aspEl) aspEl.checked = Boolean(a.aspectLocked);
        if (alEl) alEl.value = a.align || 'center';
        if (altEl && document.activeElement !== altEl) altEl.value = a.alt || '';
        if (capEl && document.activeElement !== capEl) capEl.value = a.caption || '';
      }
    }

    const linkHrefEl = document.getElementById('doc-link-href');
    if (linkHrefEl && document.activeElement !== linkHrefEl) {
      linkHrefEl.value = active.linkHref || '';
    }
    const linkOpenBtn = document.getElementById('doc-link-open');
    if (linkOpenBtn) linkOpenBtn.disabled = !active.linkHref;
    const linkRemBtn = document.getElementById('doc-link-remove');
    if (linkRemBtn) linkRemBtn.disabled = !active.linkHref;

    const undoBtn = document.getElementById('doc-undo');
    if (undoBtn) undoBtn.disabled = !this.session.canUndo();
    const redoBtn = document.getElementById('doc-redo');
    if (redoBtn) redoBtn.disabled = !this.session.canRedo();

    const stats = this.session.getStats();
    const wEl = document.getElementById('doc-stat-words');
    const cEl = document.getElementById('doc-stat-chars');
    const pEl = document.getElementById('doc-stat-paras');
    if (wEl) wEl.textContent = String(stats.words);
    if (cEl) cEl.textContent = String(stats.characters);
    if (pEl) pEl.textContent = String(stats.paragraphs);

    const metaName = document.getElementById('doc-meta-name');
    if (metaName) metaName.textContent = this.session.fileName;
    const unsavedBadge = document.getElementById('doc-unsaved-badge');
    if (unsavedBadge) unsavedBadge.hidden = !this.session.hasUnsavedChanges;

    this.syncOutline();
    this.syncExportFormatNote();
    this.syncPageSettingsUI();
    this.syncWarningsUI();
    clearTimeout(this._previewTimer);
    this._previewTimer = setTimeout(() => this.syncPaginatedPreview(), 80);
  }

  syncPageSettingsUI() {
    if (!this.session) return;
    const ps = this.session.pageSettings;
    const hf = this.session.headerFooter;
    const unit = ps.unit || 'mm';
    const setVal = (id, v) => {
      const el = document.getElementById(id);
      if (el && document.activeElement !== el) el.value = String(v);
    };
    setVal('doc-page-preset', ps.preset);
    setVal('doc-page-orient', ps.orientation);
    setVal('doc-page-unit', unit);
    setVal('doc-margin-preset', ps.marginPreset);
    setVal('doc-margin-top', Number(fromPoints(ps.marginTopPt, unit).toFixed(1)));
    setVal('doc-margin-bottom', Number(fromPoints(ps.marginBottomPt, unit).toFixed(1)));
    setVal('doc-margin-left', Number(fromPoints(ps.marginLeftPt, unit).toFixed(1)));
    setVal('doc-margin-right', Number(fromPoints(ps.marginRightPt, unit).toFixed(1)));
    setVal('doc-header-text', hf.headerText || '');
    setVal('doc-footer-text', hf.footerText || '');
    const numChk = document.getElementById('doc-hf-numbers');
    if (numChk) numChk.checked = Boolean(hf.showPageNumbers);
    const firstChk = document.getElementById('doc-hf-first-diff');
    if (firstChk) firstChk.checked = Boolean(hf.differentFirstPage);
  }

  syncWarningsUI() {
    const box = document.getElementById('doc-import-warnings');
    if (!box || !this.session) return;
    const list = this.session.importWarnings || [];
    if (list.length === 0) {
      box.hidden = true;
      box.innerHTML = '';
      return;
    }
    box.hidden = false;
    box.innerHTML = '';
    const title = document.createElement('strong');
    title.textContent = `Import compatibility (${list.length}):`;
    box.appendChild(title);
    const ul = document.createElement('ul');
    for (const msg of list) {
      const li = document.createElement('li');
      li.textContent = msg;
      ul.appendChild(li);
    }
    box.appendChild(ul);
  }

  syncPaginatedPreview() {
    if (!this.session?.state) return;
    const pagination = this.session.getPagination();
    if (!pagination) return;
    const total = pagination.pageCount;
    this.previewPageIdx = Math.max(0, Math.min(total - 1, this.previewPageIdx));

    const indEl = document.getElementById('doc-page-indicator');
    if (indEl) {
      indEl.textContent = `Page ${this.previewPageIdx + 1} of ${total}`;
    }
    const prevBtn = document.getElementById('doc-page-prev');
    if (prevBtn) prevBtn.disabled = this.previewPageIdx <= 0;
    const nextBtn = document.getElementById('doc-page-next');
    if (nextBtn) nextBtn.disabled = this.previewPageIdx >= total - 1;

    const previewToggle = document.getElementById('doc-preview-toggle');
    if (previewToggle) {
      previewToggle.setAttribute('aria-pressed', this.previewMode ? 'true' : 'false');
      previewToggle.classList.toggle('is-active', this.previewMode);
    }

    const previewPane = document.getElementById('doc-paginated-preview');
    if (!previewPane) return;
    previewPane.hidden = !this.previewMode;
    if (this.pageEl) this.pageEl.hidden = this.previewMode;
    if (!this.previewMode) return;

    const pageData = pagination.pages[this.previewPageIdx];
    previewPane.innerHTML = '';
    const sheet = document.createElement('div');
    sheet.className = 'doc-preview-sheet';
    const pxW = Math.round((pagination.widthPt * 96) / 72);
    const pxH = Math.round((pagination.heightPt * 96) / 72);
    sheet.style.width = `${pxW}px`;
    sheet.style.minHeight = `${pxH}px`;
    const ps = this.session.pageSettings;
    sheet.style.padding = `${Math.round((ps.marginTopPt * 96) / 72)}px ${Math.round((ps.marginRightPt * 96) / 72)}px ${Math.round((ps.marginBottomPt * 96) / 72)}px ${Math.round((ps.marginLeftPt * 96) / 72)}px`;

    if (pageData.headerText) {
      const hdr = document.createElement('div');
      hdr.className = 'doc-preview-hf doc-preview-header';
      hdr.textContent = pageData.headerText;
      sheet.appendChild(hdr);
    }

    const body = document.createElement('div');
    body.className = 'doc-preview-body';
    for (const item of pageData.items) {
      if (item.kind === 'node') {
        const el = document.createElement('div');
        el.className = `doc-preview-block doc-preview-${item.node.type.name}`;
        el.textContent =
          item.node.type.name === 'doc_image'
            ? `[Image: ${item.node.attrs.caption || item.node.attrs.alt || 'Embedded image'}]`
            : item.node.textContent || '\u00A0';
        body.appendChild(el);
      } else if (item.kind === 'table-row') {
        const rowEl = document.createElement('div');
        rowEl.className = item.isRepeatedHeader
          ? 'doc-preview-table-row is-header'
          : 'doc-preview-table-row';
        const cells = [];
        item.row.forEach((c) => cells.push(c.textContent.trim() || '\u00A0'));
        rowEl.textContent = cells.join(' | ');
        body.appendChild(rowEl);
      }
    }
    sheet.appendChild(body);

    if (pageData.footerText) {
      const ftr = document.createElement('div');
      ftr.className = 'doc-preview-hf doc-preview-footer';
      ftr.textContent = pageData.footerText;
      sheet.appendChild(ftr);
    }
    previewPane.appendChild(sheet);
  }

  syncOutline() {
    const list = document.getElementById('doc-outline-list');
    if (!list || !this.session) return;
    const outline = this.session.getOutline();
    list.innerHTML = '';

    if (outline.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'muted doc-outline-empty';
      empty.textContent = 'Add headings (H1-H6) to build an outline.';
      list.appendChild(empty);
      return;
    }

    for (const item of outline) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `doc-outline-item doc-outline-h${item.level}`;
      btn.textContent = item.text;
      btn.addEventListener('click', () => {
        if (!this.view) return;
        const pos = Math.min(this.view.state.doc.content.size, item.pos + 1);
        const tr = this.view.state.tr
          .setSelection(TextSelection.near(this.view.state.doc.resolve(pos)))
          .scrollIntoView();
        this.view.dispatch(tr);
        this.view.focus();
      });
      list.appendChild(btn);
    }
  }

  _sanitizeAndIngestPastedHtml(rawHtml) {
    let safe = '';
    try {
      safe = sanitizeHtmlAllowlist(rawHtml);
    } catch (err) {
      this.onStatus(err?.message || 'Clipboard payload rejected.');
      return '';
    }
    if (!this.session?.assetStore) {
      return safe;
    }
    const template = document.createElement('template');
    template.innerHTML = safe;
    const doc = template.content;
    for (const img of doc.querySelectorAll('img')) {
      const existingId = img.closest('figure')?.getAttribute('data-asset-id') || '';
      if (existingId && this.session.assetStore.get(existingId)) {
        continue;
      }
      const src = img.getAttribute('src') || '';
      if (isSafeEmbeddedImageSrc(src)) {
        const res = this.session.assetStore.addDataUrl(
          src,
          img.getAttribute('alt') || 'pasted-image',
        );
        if (res.ok) {
          const fig = doc.ownerDocument.createElement('figure');
          fig.setAttribute('data-revix-image', 'true');
          fig.setAttribute('data-asset-id', res.assetId);
          fig.setAttribute('data-align', 'center');
          const cloned = img.cloneNode(false);
          cloned.removeAttribute('src');
          cloned.setAttribute(
            'width',
            String(img.getAttribute('width') || Math.min(480, res.width)),
          );
          cloned.setAttribute(
            'height',
            String(img.getAttribute('height') || Math.min(360, res.height)),
          );
          fig.appendChild(cloned);
          img.replaceWith(fig);
          continue;
        }
      }
      img.remove();
    }
    return template.innerHTML;
  }

  async _insertLocalImageFiles(files) {
    if (!this.session || !this.view) return;
    for (const file of files) {
      const res = await this.session.addImageFile(file);
      if (res.stale) return;
      if (!res.ok) {
        this.onStatus(res.error || 'Unable to insert image.');
        return;
      }
      const w = Math.min(480, res.width);
      const h = Math.max(24, Math.round((w * res.height) / res.width));
      this._runCommand(
        insertDocumentImage({
          assetId: res.assetId,
          width: w,
          height: h,
          naturalWidth: res.width,
          naturalHeight: res.height,
          alt: file.name.replace(/\.[^.]+$/, ''),
        }),
      );
      this.onStatus(`Inserted image: ${file.name}`);
    }
  }

  async _replaceSelectedImageFile(file) {
    if (!this.session || !this.view) return;
    const res = await this.session.addImageFile(file);
    if (res.stale) return;
    if (!res.ok) {
      this.onStatus(res.error || 'Unable to replace image.');
      return;
    }
    const w = Math.min(480, res.width);
    const h = Math.max(24, Math.round((w * res.height) / res.width));
    this._runCommand(
      updateSelectedImageAttrs({
        assetId: res.assetId,
        width: w,
        height: h,
        naturalWidth: res.width,
        naturalHeight: res.height,
      }),
    );
    this.onStatus(`Replaced image with ${file.name}`);
  }

  _createTaskItemView(node, _view, getPos) {
    const dom = document.createElement('li');
    dom.setAttribute('data-type', 'task-item');
    dom.setAttribute('data-checked', node.attrs.checked ? 'true' : 'false');
    dom.className = node.attrs.checked ? 'revix-task-item is-checked' : 'revix-task-item';

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.className = 'revix-task-checkbox';
    checkbox.checked = Boolean(node.attrs.checked);
    checkbox.setAttribute('aria-label', 'Checklist item');
    checkbox.addEventListener('mousedown', (e) => e.preventDefault());
    checkbox.addEventListener('change', () => {
      const pos = typeof getPos === 'function' ? getPos() : null;
      if (typeof pos === 'number') {
        this._runCommand(toggleTaskItemChecked(pos));
      }
    });

    const contentDOM = document.createElement('div');
    contentDOM.className = 'revix-task-content';
    dom.append(checkbox, contentDOM);

    return {
      dom,
      contentDOM,
      update(updated) {
        if (updated.type.name !== 'task_item') return false;
        checkbox.checked = Boolean(updated.attrs.checked);
        dom.setAttribute('data-checked', updated.attrs.checked ? 'true' : 'false');
        dom.className = updated.attrs.checked
          ? 'revix-task-item is-checked'
          : 'revix-task-item';
        return true;
      },
    };
  }

  _createImageView(node, _view, getPos) {
    const dom = document.createElement('figure');
    dom.setAttribute('data-revix-image', 'true');
    dom.setAttribute('data-asset-id', node.attrs.assetId || '');
    dom.setAttribute('data-align', node.attrs.align || 'center');
    dom.className = `revix-doc-figure align-${node.attrs.align || 'center'}`;

    const frame = document.createElement('span');
    frame.className = 'revix-doc-img-frame';

    const img = document.createElement('img');
    const url = this.session?.assetStore?.getObjectUrl(node.attrs.assetId);
    if (url) img.src = url;
    img.width = node.attrs.width;
    img.height = node.attrs.height;
    img.alt = node.attrs.alt || '';
    img.style.width = `${node.attrs.width}px`;
    img.style.height = `${node.attrs.height}px`;

    const handle = document.createElement('button');
    handle.type = 'button';
    handle.className = 'revix-doc-img-resize';
    handle.setAttribute('aria-label', 'Resize image');
    handle.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const startX = e.clientX;
      const startW = Number(img.width) || node.attrs.width;
      const startH = Number(img.height) || node.attrs.height;
      const aspect = startW / Math.max(1, startH);
      let finalW = startW;
      let finalH = startH;

      const onMove = (ev) => {
        const dx = ev.clientX - startX;
        finalW = Math.max(40, Math.min(1600, Math.round(startW + dx)));
        finalH = node.attrs.aspectLocked
          ? Math.max(24, Math.round(finalW / aspect))
          : startH;
        img.style.width = `${finalW}px`;
        img.style.height = `${finalH}px`;
      };
      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        const pos = typeof getPos === 'function' ? getPos() : null;
        if (typeof pos === 'number' && this.view) {
          const selTr = this.view.state.tr.setSelection(
            NodeSelection.create(this.view.state.doc, pos),
          );
          this.view.dispatch(selTr);
          this._runCommand(updateSelectedImageAttrs({ width: finalW, height: finalH }));
        }
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    });

    frame.append(img, handle);
    dom.append(frame);

    let capEl = null;
    if (node.attrs.caption) {
      capEl = document.createElement('figcaption');
      capEl.textContent = node.attrs.caption;
      dom.append(capEl);
    }

    return {
      dom,
      selectNode: () => dom.classList.add('ProseMirror-selectednode'),
      deselectNode: () => dom.classList.remove('ProseMirror-selectednode'),
      update: (updated) => {
        if (updated.type.name !== 'doc_image') return false;
        const a = updated.attrs;
        dom.setAttribute('data-asset-id', a.assetId || '');
        dom.setAttribute('data-align', a.align || 'center');
        dom.className = `revix-doc-figure align-${a.align || 'center'}`;
        const nextUrl = this.session?.assetStore?.getObjectUrl(a.assetId);
        if (nextUrl && img.src !== nextUrl) img.src = nextUrl;
        img.width = a.width;
        img.height = a.height;
        img.alt = a.alt || '';
        img.style.width = `${a.width}px`;
        img.style.height = `${a.height}px`;
        if (a.caption) {
          if (!capEl) {
            capEl = document.createElement('figcaption');
            dom.append(capEl);
          }
          capEl.textContent = a.caption;
        } else if (capEl) {
          capEl.remove();
          capEl = null;
        }
        return true;
      },
    };
  }
}
