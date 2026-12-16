import {
  exportBatchTxt,
  exportBatchZip,
  exportOcrDocx,
  exportOcrHtml,
  exportOcrJson,
  exportOcrTxt,
  exportPdfOcrJson,
  exportPdfOcrZip,
  resolveOcrExportFilename,
} from './export.js';
import { getLanguageByCode, searchLanguages } from './languages.js';
import { OCR_LIMITS, formatBytes, validateOcrImageInput } from './limits.js';
import { renderPdfPageToRgba } from './pdf-recognition.js';
import {
  DEFAULT_PREPROCESSING_OPTIONS,
  cropRgbaRegion,
  preprocessRgbaImage,
} from './preprocessing.js';
import { generateSearchablePdf, resolveSearchablePdfFilename } from './searchable-pdf.js';

export async function decodeImageBytesInBrowser(bytes, mime) {
  const input = validateOcrImageInput({ bytes, declaredMime: mime });
  if (!input.valid) throw new Error(input.error);
  const blob = new Blob([bytes], { type: mime });
  function readPixels(image, width, height) {
    if (
      width < 1 ||
      height < 1 ||
      width > OCR_LIMITS.maxImageDimension ||
      height > OCR_LIMITS.maxImageDimension ||
      width * height > OCR_LIMITS.maxImagePixels
    ) {
      throw new Error('Decoded OCR image exceeds the pixel limit.');
    }
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    try {
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image, 0, 0);
      return { width, height, rgba: ctx.getImageData(0, 0, width, height).data };
    } finally {
      canvas.width = canvas.height = 0;
    }
  }
  if (typeof createImageBitmap === 'function') {
    const bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' });
    try {
      return readPixels(bmp, bmp.width, bmp.height);
    } finally {
      bmp.close();
    }
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Unable to decode image.'));
      el.src = url;
    });
    return readPixels(img, img.naturalWidth, img.naturalHeight);
  } finally {
    URL.revokeObjectURL(url);
  }
}

export class OcrWorkspaceUI {
  constructor({
    viewerBody,
    toolbarEl,
    workspaceEl,
    sidebarEl,
    onStateChange,
    onStatus,
    onTransferToDocument,
  }) {
    this.viewerBody = viewerBody;
    this.toolbarEl = toolbarEl;
    this.workspaceEl = workspaceEl;
    this.sidebarEl = sidebarEl;
    this.onStateChange = onStateChange || (() => {});
    this.onStatus = onStatus || (() => {});
    this.onTransferToDocument = onTransferToDocument || (() => {});
    this.onSwitchPdfSource = null;

    this.session = null;
    this.zoomPercent = 100;
    this._previewWidth = 0;
    this._previewHeight = 0;
    this._pdfRenderToken = 0;
    this.showBboxes = true;
    this.showPreprocessed = false;
    this.regionSelectMode = false;
    this.lowConfIndex = -1;
    this.preparedExport = null;
    this.preparedUrl = null;
    this._exportInFlight = false;
    this._lastAutoFilename = '';
    this._downloadControllers = new Map();
    this._cleanups = [];
    this._bound = false;
  }

  mount(session) {
    this.unmount();
    this.session = session;
    if (!this._bound) {
      this._bindControls();
      this._bound = true;
    }
    this.zoomPercent = 100;
    this.lowConfIndex = -1;
    this.syncExportFilename();
    this.renderPreview();
    this.renderLanguageList();
    this.syncUI();
    this.viewerBody?.setAttribute('data-ocr-ready', 'true');
    this.viewerBody?.setAttribute('data-ocr-processing', 'false');
  }

  unmount() {
    this.viewerBody?.removeAttribute('data-ocr-ready');
    this.viewerBody?.removeAttribute('data-ocr-processing');
    this.viewerBody?.removeAttribute('data-ocr-error');
    this.viewerBody?.removeAttribute('data-ocr-pdf-file');
    this.invalidatePreparedExport();
    for (const ctrl of this._downloadControllers.values()) {
      ctrl.abort();
    }
    this._downloadControllers.clear();
    const canvas = document.getElementById('ocr-preview-canvas');
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
    this.session = null;
  }

  _on(el, event, handler) {
    if (!el) return;
    el.addEventListener(event, handler);
    this._cleanups.push(() => el.removeEventListener(event, handler));
  }

  _bindControls() {
    const fileInput = document.getElementById('ocr-image-input');
    this._on(document.getElementById('ocr-open-image'), 'click', () =>
      fileInput?.click(),
    );
    this._on(fileInput, 'change', async () => {
      const file = fileInput.files?.[0];
      fileInput.value = '';
      if (!file || !this.session) return;
      const res = await this.session.openFromFile(file, decodeImageBytesInBrowser);
      if (res.stale) return;
      if (!res.ok) {
        this.onStatus(res.error || 'Unable to load image for OCR.');
        return;
      }
      this.invalidatePreparedExport();
      this.syncExportFilename();
      this.renderPreview();
      this.syncUI();
      this.onStateChange();
      this.onStatus(`OCR image ready · ${res.width}×${res.height} px`);
    });

    const pdfInput = document.getElementById('ocr-pdf-input');
    this._on(document.getElementById('ocr-open-pdf'), 'click', () => pdfInput?.click());
    this._on(pdfInput, 'change', async () => {
      const file = pdfInput.files?.[0];
      pdfInput.value = '';
      if (!file || !this.session) return;
      const bytes = new Uint8Array(await file.arrayBuffer());
      const res = await this.session.openPdfBytes(bytes, { fileName: file.name });
      if (res.stale) return;
      if (!res.ok) {
        this.onStatus(res.error || 'Unable to load PDF for OCR.');
        return;
      }
      this.invalidatePreparedExport();
      this.syncExportFilename();
      await this.renderPreview();
      this.syncUI();
      this.viewerBody?.setAttribute('data-ocr-pdf-file', file.name);
      this.onStateChange();
      this.onStatus(`OCR PDF ready · ${res.pageCount} page(s)`);
    });

    this._on(document.getElementById('ocr-pdf-prev-page'), 'click', async () => {
      if (!this.session || this.session.mode !== 'pdf') return;
      if (this.session.pdfCurrentPage > 1) {
        this.session.pdfCurrentPage--;
        this.lowConfIndex = -1;
        await this.renderPreview();
        this.syncUI();
      }
    });
    this._on(document.getElementById('ocr-pdf-next-page'), 'click', async () => {
      if (!this.session || this.session.mode !== 'pdf') return;
      if (this.session.pdfCurrentPage < this.session.pdfPageCount) {
        this.session.pdfCurrentPage++;
        this.lowConfIndex = -1;
        await this.renderPreview();
        this.syncUI();
      }
    });
    this._on(document.getElementById('ocr-pdf-mode'), 'change', (e) => {
      if (!this.session) return;
      this.session.pdfStrategyMode = e.target.value || 'auto';
    });
    this._on(document.getElementById('ocr-pdf-dpi'), 'change', (e) => {
      if (!this.session) return;
      this.session.pdfDpi = Number(e.target.value) || OCR_LIMITS.defaultPdfDpi;
    });
    this._on(document.getElementById('ocr-pdf-scope'), 'change', (e) => {
      if (!this.session) return;
      this.session.pdfScope = e.target.value || 'current';
      this.syncUI();
    });
    this._on(document.getElementById('ocr-pdf-range'), 'input', (e) => {
      if (!this.session) return;
      this.session.pdfCustomRange = e.target.value || '';
    });
    this._on(document.getElementById('ocr-pdf-source-choice'), 'change', async (e) => {
      if (!this.session || typeof this.onSwitchPdfSource !== 'function') return;
      await this.onSwitchPdfSource(e.target.value);
    });
    this._on(document.getElementById('ocr-pdf-cancel-page'), 'click', async () => {
      if (!this.session || this.session.mode !== 'pdf') return;
      await this.session.pdfQueue.cancelCurrentPage(this.session.workerManager);
      this.syncUI();
      this.onStatus('Skipping current PDF page…');
    });
    this._on(document.getElementById('ocr-pdf-retry-failed'), 'click', async () => {
      if (!this.session || this.session.mode !== 'pdf') return;
      this.viewerBody?.setAttribute('data-ocr-processing', 'true');
      this.syncUI();
      try {
        const res = await this.session.retryFailedPdfPages({
          renderPageFn: renderPdfPageToRgba,
          onUpdate: (summary) => this._updatePdfProgress(summary),
        });
        if (!res.ok && !res.stale) {
          this.onStatus(res.error || 'Retry failed.');
        } else if (res.ok) {
          this.invalidatePreparedExport();
          this.onStatus('Retried failed PDF pages.');
        }
      } finally {
        this.viewerBody?.setAttribute('data-ocr-processing', 'false');
        await this.renderOverlay();
        this.syncUI();
      }
    });

    this._on(document.getElementById('ocr-run-btn'), 'click', () =>
      this.runRecognition(),
    );
    this._on(document.getElementById('ocr-cancel-btn'), 'click', async () => {
      if (!this.session) return;
      if (this.session.mode === 'pdf') {
        await this.session.pdfQueue.cancelAll(this.session.workerManager);
        this.viewerBody?.setAttribute('data-ocr-processing', 'false');
        this.syncUI();
        this.onStatus('PDF OCR job cancelled; completed pages retained.');
        return;
      }
      await this.session.cancelRecognition();
      this.viewerBody?.setAttribute('data-ocr-processing', 'false');
      this.syncUI();
      this.onStatus('OCR recognition cancelled.');
    });

    this._on(document.getElementById('ocr-source-mode'), 'change', (e) => {
      if (!this.session) return;
      this.session.sourceMode = e.target.value === 'original' ? 'original' : 'current';
      this.renderPreview();
      this.syncUI();
    });

    this._on(document.getElementById('ocr-psm'), 'change', (e) => {
      this.session?.setPsm(e.target.value);
    });

    this._on(document.getElementById('ocr-bbox-toggle'), 'click', () => {
      this.showBboxes = !this.showBboxes;
      this.renderOverlay();
      this.syncUI();
    });

    this._on(document.getElementById('ocr-compare-preprocessed'), 'click', () => {
      this.showPreprocessed = !this.showPreprocessed;
      this.renderPreview();
      this.syncUI();
    });

    this._on(document.getElementById('ocr-region-toggle'), 'click', () => {
      this.regionSelectMode = !this.regionSelectMode;
      this.syncUI();
    });

    this._on(document.getElementById('ocr-region-clear'), 'click', () => {
      this.session?.setRegion(null);
      this.renderOverlay();
      this.syncUI();
    });

    // Region drag selection on SVG overlay
    const overlay = document.getElementById('ocr-overlay-svg');
    this._on(overlay, 'pointerdown', (e) => {
      const targetW =
        this.session?.mode === 'pdf' ? this._previewWidth : this.session?.width;
      const targetH =
        this.session?.mode === 'pdf' ? this._previewHeight : this.session?.height;
      if (!this.regionSelectMode || !targetW || !targetH || e.button !== 0) return;
      const rect = overlay.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const scaleX = targetW / rect.width;
      const scaleY = targetH / rect.height;
      const startX = Math.max(0, Math.min(targetW, (e.clientX - rect.left) * scaleX));
      const startY = Math.max(0, Math.min(targetH, (e.clientY - rect.top) * scaleY));

      const onMove = (ev) => {
        const curX = Math.max(0, Math.min(targetW, (ev.clientX - rect.left) * scaleX));
        const curY = Math.max(0, Math.min(targetH, (ev.clientY - rect.top) * scaleY));
        this.session.setRegion({
          x: Math.min(startX, curX),
          y: Math.min(startY, curY),
          width: Math.max(4, Math.abs(curX - startX)),
          height: Math.max(4, Math.abs(curY - startY)),
        });
        this.renderOverlay();
        this.syncUI();
      };
      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        this.regionSelectMode = false;
        this.syncUI();
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    });

    // Zoom
    this._on(document.getElementById('ocr-zoom-in'), 'click', () => this.adjustZoom(25));
    this._on(document.getElementById('ocr-zoom-out'), 'click', () =>
      this.adjustZoom(-25),
    );
    this._on(document.getElementById('ocr-zoom-fit'), 'click', () => {
      this.zoomPercent = 100;
      this.renderPreview();
    });

    // Preprocessing controls
    const bindPre = (id, fn) => {
      const el = document.getElementById(id);
      this._on(el, 'change', () => {
        if (!this.session) return;
        this.session.setPreprocessing(fn(el));
        this.renderPreview();
      });
    };
    bindPre('ocr-pre-gray', (el) => ({ grayscale: Boolean(el.checked) }));
    bindPre('ocr-pre-bright', (el) => ({ brightness: Number(el.value) || 0 }));
    bindPre('ocr-pre-contrast', (el) => ({ contrast: Number(el.value) || 0 }));
    bindPre('ocr-pre-thresh', (el) => ({ threshold: el.value }));
    bindPre('ocr-pre-denoise', (el) => ({ denoise: Boolean(el.checked) }));
    bindPre('ocr-pre-invert', (el) => ({ invert: Boolean(el.checked) }));
    bindPre('ocr-pre-upscale', (el) => ({ upscale: Number(el.value) || 1 }));
    bindPre('ocr-pre-rotate', (el) => ({ rotateDeg: Number(el.value) || 0 }));
    bindPre('ocr-pre-deskew', (el) => ({
      deskewDeg: Math.max(-15, Math.min(15, Number(el.value) || 0)),
    }));

    this._on(document.getElementById('ocr-pre-reset'), 'click', () => {
      if (!this.session) return;
      this.session.setPreprocessing({ ...DEFAULT_PREPROCESSING_OPTIONS });
      this.syncPreprocessingUI();
      this.renderPreview();
    });

    // Language search & cache
    this._on(document.getElementById('ocr-lang-search'), 'input', () =>
      this.renderLanguageList(),
    );
    this._on(document.getElementById('ocr-cache-clear'), 'click', async () => {
      if (!this.session) return;
      await this.session.modelCache.clearCache();
      await this.renderLanguageList();
      this.onStatus('Cleared cached OCR language models.');
    });

    // Text review & correction
    const textArea = document.getElementById('ocr-text-editor');
    this._on(textArea, 'input', () => {
      if (!this.session) return;
      if (this.session.mode === 'pdf') {
        this.session.pdfQueue.updatePageText(this.session.pdfCurrentPage, textArea.value);
      } else {
        this.session.updateCorrectedText(textArea.value);
      }
      this.invalidatePreparedExport();
      this.syncUI();
      this.onStateChange();
    });
    this._on(document.getElementById('ocr-text-undo'), 'click', () => {
      const ok =
        this.session?.mode === 'pdf'
          ? this.session.pdfQueue.undoPageText(this.session.pdfCurrentPage)
          : this.session?.undoText();
      if (ok) {
        this.invalidatePreparedExport();
        this.syncUI();
        this.onStateChange();
      }
    });
    this._on(document.getElementById('ocr-text-redo'), 'click', () => {
      const ok =
        this.session?.mode === 'pdf'
          ? this.session.pdfQueue.redoPageText(this.session.pdfCurrentPage)
          : this.session?.redoText();
      if (ok) {
        this.invalidatePreparedExport();
        this.syncUI();
        this.onStateChange();
      }
    });
    this._on(document.getElementById('ocr-text-reset'), 'click', () => {
      const ok =
        this.session?.mode === 'pdf'
          ? this.session.pdfQueue.resetPageText(this.session.pdfCurrentPage)
          : this.session?.resetCorrections();
      if (ok) {
        this.invalidatePreparedExport();
        this.syncUI();
        this.onStateChange();
        this.onStatus('OCR corrections reset to original output.');
      }
    });
    this._on(document.getElementById('ocr-copy-page'), 'click', async () => {
      if (!this.session || this.session.mode !== 'pdf') return;
      const item = this.session.pdfQueue.getItem(this.session.pdfCurrentPage);
      try {
        await navigator.clipboard?.writeText(item?.correctedText || '');
        this.onStatus(`Copied page ${this.session.pdfCurrentPage} text to clipboard.`);
      } catch {
        this.onStatus('Clipboard permission unavailable.');
      }
    });
    this._on(document.getElementById('ocr-copy-all'), 'click', async () => {
      if (!this.session) return;
      const text =
        this.session.mode === 'pdf'
          ? this.session.pdfQueue.getCombinedText()
          : this.session.correctedText;
      try {
        await navigator.clipboard?.writeText(text);
        this.onStatus('Copied recognized text to clipboard.');
      } catch {
        this.onStatus('Clipboard permission unavailable.');
      }
    });
    this._on(document.getElementById('ocr-replace-all'), 'click', () => {
      if (!this.session) return;
      const findVal = document.getElementById('ocr-find-input')?.value || '';
      const repVal = document.getElementById('ocr-replace-input')?.value || '';
      let count = 0;
      if (this.session.mode === 'pdf') {
        const item = this.session.pdfQueue.getItem(this.session.pdfCurrentPage);
        if (item && findVal) {
          const escaped = findVal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const re = new RegExp(escaped, 'g');
          const matches = item.correctedText.match(re);
          count = matches ? matches.length : 0;
          if (count > 0) {
            this.session.pdfQueue.updatePageText(
              this.session.pdfCurrentPage,
              item.correctedText.replace(re, repVal),
            );
          }
        }
      } else {
        count = this.session.findAndReplaceText(findVal, repVal);
      }
      if (count > 0) {
        this.invalidatePreparedExport();
        this.syncUI();
        this.onStateChange();
      }
      this.onStatus(`Replaced ${count} match${count === 1 ? '' : 'es'}.`);
    });
    this._on(document.getElementById('ocr-lowconf-next'), 'click', () => {
      const resObj =
        this.session?.mode === 'pdf'
          ? this.session.pdfQueue.getItem(this.session.pdfCurrentPage)?.result
          : this.session?.result;
      const words = resObj?.words?.filter((w) => w.lowConfidence) || [];
      if (words.length === 0) return;
      this.lowConfIndex = (this.lowConfIndex + 1) % words.length;
      const info = document.getElementById('ocr-lowconf-info');
      const w = words[this.lowConfIndex];
      if (info) {
        info.textContent = `${this.lowConfIndex + 1}/${words.length}: "${w.text}" (${w.confidence}%)`;
      }
      this.renderOverlay();
    });
    this._on(document.getElementById('ocr-send-to-doc'), 'click', () => {
      if (!this.session) return;
      const text =
        this.session.mode === 'pdf'
          ? this.session.pdfQueue.getCombinedText()
          : this.session.correctedText;
      this.onTransferToDocument(text, this.session.fileName);
    });

    // Batch Queue
    const batchInput = document.getElementById('ocr-batch-input');
    this._on(document.getElementById('ocr-batch-add-btn'), 'click', () =>
      batchInput?.click(),
    );
    this._on(batchInput, 'change', async () => {
      const files = Array.from(batchInput.files || []);
      batchInput.value = '';
      if (!this.session || !files.length) return;
      const session = this.session;
      for (const f of files) {
        if (session.queue.length >= OCR_LIMITS.maxQueueSize) {
          this.onStatus(`Batch queue is limited to ${OCR_LIMITS.maxQueueSize} images.`);
          break;
        }
        try {
          if (f.size > OCR_LIMITS.maxImageFileBytes) throw new Error('Oversized image.');
          const bytes = new Uint8Array(await f.arrayBuffer());
          const input = validateOcrImageInput({ bytes, declaredMime: f.type });
          if (!input.valid) throw new Error(input.error);
          const decoded = await decodeImageBytesInBrowser(bytes, input.mime);
          if (session !== this.session || session.closed) return;
          const added = session.addBatchItem({
            fileName: f.name,
            mime: input.mime,
            rgba: decoded.rgba,
            width: decoded.width,
            height: decoded.height,
          });
          if (!added.ok) {
            this.onStatus(added.error);
            break;
          }
        } catch {
          this.onStatus(`Skipped invalid batch image: ${f.name}`);
        }
      }
      this.renderBatchList();
    });
    this._on(document.getElementById('ocr-batch-run'), 'click', async () => {
      if (!this.session) return;
      this.viewerBody?.setAttribute('data-ocr-processing', 'true');
      await this.session.runBatchQueue({ onUpdate: () => this.renderBatchList() });
      this.viewerBody?.setAttribute('data-ocr-processing', 'false');
      this.renderBatchList();
      this.onStatus('Batch OCR queue finished.');
    });
    this._on(document.getElementById('ocr-batch-cancel'), 'click', async () => {
      await this.session?.cancelAllQueue();
      this.viewerBody?.setAttribute('data-ocr-processing', 'false');
      this.renderBatchList();
      this.onStatus('Batch OCR queue cancelled.');
    });
    this._on(document.getElementById('ocr-batch-export-txt'), 'click', () => {
      if (!this.session) return;
      const res = exportBatchTxt(this.session.queue, { fileName: 'ocr-batch' });
      this._presentPreparedExport(res);
    });
    this._on(document.getElementById('ocr-batch-export-zip'), 'click', () => {
      if (!this.session) return;
      const res = exportBatchZip(this.session.queue, { fileName: 'ocr-batch' });
      this._presentPreparedExport(res);
    });

    // Export
    this._on(document.getElementById('ocr-export-format'), 'change', () => {
      this.syncExportFilename();
      this.invalidatePreparedExport();
    });
    this._on(document.getElementById('ocr-export-prepare'), 'click', () =>
      this.prepareExport(),
    );
    this._on(document.getElementById('ocr-export-cancel'), 'click', () =>
      this.invalidatePreparedExport(),
    );
    this._on(document.getElementById('ocr-export-download-link'), 'click', () => {
      if (!this.preparedExport || !this.session) return;
      this.session.markExported();
      this.syncUI();
      this.onStateChange();
      this.onStatus(`Download started: ${this.preparedExport.fileName}`);
    });
  }

  adjustZoom(delta) {
    this.zoomPercent = Math.max(25, Math.min(400, this.zoomPercent + delta));
    this.renderPreview();
  }

  _updatePdfProgress(summary) {
    if (!summary) return;
    const bar = document.getElementById('ocr-progress-bar');
    const lbl = document.getElementById('ocr-progress-label');
    if (bar) bar.value = summary.overallProgress || 0;
    if (lbl) {
      lbl.textContent = summary.isRunning
        ? `Page ${summary.activePageNumber || '-'} (${summary.completed}/${summary.total})`
        : `Done (${summary.completed}/${summary.total})`;
    }
    this._renderPdfQueueList();
  }

  _renderPdfQueueList() {
    const list = document.getElementById('ocr-pdf-queue-list');
    const summaryEl = document.getElementById('ocr-pdf-queue-summary');
    if (!list || !this.session) return;
    const summary = this.session.pdfQueue.getSummary();
    if (summaryEl) {
      summaryEl.textContent = summary.total
        ? `${summary.completed}/${summary.total} done · ${summary.failed} failed · ${summary.cancelled} cancelled`
        : 'No pages queued';
    }
    list.innerHTML = '';
    for (const item of this.session.pdfQueue.items) {
      const li = document.createElement('li');
      li.className = 'ocr-batch-item';
      const methodLabel =
        item.selectedMethod === 'native'
          ? 'Native'
          : item.selectedMethod === 'ocr'
            ? 'OCR'
            : item.mode;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'subtle compact-btn';
      btn.textContent = `P.${item.pageNumber} [${methodLabel}] · ${item.status}`;
      btn.addEventListener('click', async () => {
        this.session.pdfCurrentPage = item.pageNumber;
        this.lowConfIndex = -1;
        await this.renderPreview();
        this.syncUI();
      });
      li.appendChild(btn);
      list.appendChild(li);
    }
  }

  async runRecognition() {
    if (!this.session) return;
    if (this.session.mode === 'pdf') {
      if (!this.session.pdfDoc) {
        this.onStatus('Load a PDF document first.');
        return;
      }
      this.viewerBody?.setAttribute('data-ocr-processing', 'true');
      this.syncUI();
      try {
        const res = await this.session.runPdfJob({
          renderPageFn: renderPdfPageToRgba,
          onUpdate: (summary) => this._updatePdfProgress(summary),
        });
        if (res.stale) return;
        if (!res.ok) {
          this.onStatus(res.error || 'PDF OCR failed.');
          return;
        }
        this.lowConfIndex = -1;
        this.invalidatePreparedExport();
        this.renderOverlay();
        this.syncUI();
        this.onStateChange();
        this.onStatus(
          `PDF extraction complete · ${res.summary.completed}/${res.summary.total} page(s)`,
        );
      } finally {
        this.viewerBody?.setAttribute('data-ocr-processing', 'false');
        this.syncUI();
      }
      return;
    }

    if (!this.session.isLoaded) {
      this.onStatus('Load a PNG, JPEG, or WebP image first.');
      return;
    }
    this.viewerBody?.setAttribute('data-ocr-processing', 'true');
    this.viewerBody?.removeAttribute('data-ocr-error');
    this.viewerBody?.removeAttribute('data-ocr-stage');
    this.syncUI();
    try {
      const res = await this.session.recognizeCurrent({
        onProgress: ({ progress, status }) => {
          const bar = document.getElementById('ocr-progress-bar');
          const lbl = document.getElementById('ocr-progress-label');
          if (bar) bar.value = Math.round(progress * 100);
          if (lbl) lbl.textContent = `${status} (${Math.round(progress * 100)}%)`;
        },
      });
      if (res.stale || res.cancelled) return;
      if (!res.ok) {
        const errMsg = res.error || 'OCR recognition failed.';
        if (res.stage) {
          this.viewerBody?.setAttribute('data-ocr-stage', res.stage);
        }
        this.viewerBody?.setAttribute('data-ocr-error', errMsg);
        const lbl = document.getElementById('ocr-progress-label');
        if (lbl) lbl.textContent = errMsg;
        this.onStatus(errMsg);
        return;
      }
      this.lowConfIndex = -1;
      this.invalidatePreparedExport();
      this.renderOverlay();
      this.syncUI();
      this.onStateChange();
      this.onStatus(
        `OCR complete · ${res.result.words.length} words (${res.result.durationMs} ms)`,
      );
    } finally {
      this.viewerBody?.setAttribute('data-ocr-processing', 'false');
      this.syncUI();
    }
  }

  async renderPreview() {
    const canvas = document.getElementById('ocr-preview-canvas');
    const stageWrap = document.getElementById('ocr-stage-wrap');
    if (!canvas || !stageWrap) return;

    if (this.session?.mode === 'pdf' && this.session.pdfDoc) {
      const token = ++this._pdfRenderToken;
      stageWrap.hidden = false;
      try {
        const pageProxy = await this.session.pdfDoc.getPage(this.session.pdfCurrentPage);
        if (token !== this._pdfRenderToken || !this.session?.pdfDoc) return;
        const rendered = await renderPdfPageToRgba(pageProxy, { dpi: 150 });
        if (token !== this._pdfRenderToken || !this.session?.pdfDoc) return;
        let displayData = rendered.rgba;
        let dispW = rendered.width;
        let dispH = rendered.height;
        this._previewWidth = dispW;
        this._previewHeight = dispH;
        if (this.showPreprocessed) {
          try {
            const cropped = cropRgbaRegion(
              displayData,
              dispW,
              dispH,
              this.session.region,
            );
            const pre = preprocessRgbaImage(
              cropped.data,
              cropped.width,
              cropped.height,
              this.session.preprocessing,
            );
            displayData = pre.data;
            dispW = pre.width;
            dispH = pre.height;
          } catch {
            // Fallback to un-preprocessed page render
          }
        }
        canvas.width = dispW;
        canvas.height = dispH;
        const ctx = canvas.getContext('2d');
        ctx.putImageData(
          new ImageData(new Uint8ClampedArray(displayData), dispW, dispH),
          0,
          0,
        );
        const scale = this.zoomPercent / 100;
        canvas.style.width = `${Math.round(dispW * scale)}px`;
        canvas.style.height = `${Math.round(dispH * scale)}px`;
        const zoomLbl = document.getElementById('ocr-zoom-label');
        if (zoomLbl) zoomLbl.textContent = `${this.zoomPercent}%`;
        this.renderOverlay();
      } catch (err) {
        this.onStatus(err?.message || 'Unable to render PDF page preview.');
      }
      return;
    }

    if (!this.session?.isLoaded) {
      canvas.width = 0;
      canvas.height = 0;
      stageWrap.hidden = true;
      return;
    }
    stageWrap.hidden = false;
    this._previewWidth = this.session.width;
    this._previewHeight = this.session.height;

    let displayData = this.session.activeRgba;
    let dispW = this.session.width;
    let dispH = this.session.height;

    if (this.showPreprocessed) {
      try {
        const cropped = cropRgbaRegion(displayData, dispW, dispH, this.session.region);
        const pre = preprocessRgbaImage(
          cropped.data,
          cropped.width,
          cropped.height,
          this.session.preprocessing,
        );
        displayData = pre.data;
        dispW = pre.width;
        dispH = pre.height;
      } catch {
        // Fallback to raw image if preprocessed exceeds bounds
      }
    }

    canvas.width = dispW;
    canvas.height = dispH;
    const ctx = canvas.getContext('2d');
    ctx.putImageData(
      new ImageData(new Uint8ClampedArray(displayData), dispW, dispH),
      0,
      0,
    );

    const scale = this.zoomPercent / 100;
    const cssW = Math.round(dispW * scale);
    const cssH = Math.round(dispH * scale);
    canvas.style.width = `${cssW}px`;
    canvas.style.height = `${cssH}px`;
    const zoomLbl = document.getElementById('ocr-zoom-label');
    if (zoomLbl) zoomLbl.textContent = `${this.zoomPercent}%`;

    this.renderOverlay();
  }

  renderOverlay() {
    const svg = document.getElementById('ocr-overlay-svg');
    const targetW =
      this.session?.mode === 'pdf' ? this._previewWidth : this.session?.width;
    const targetH =
      this.session?.mode === 'pdf' ? this._previewHeight : this.session?.height;
    if (!svg || !this.session || !targetW || !targetH) return;
    svg.setAttribute('viewBox', `0 0 ${targetW} ${targetH}`);
    svg.innerHTML = '';

    if (this.session.region && !this.showPreprocessed) {
      const r = this.session.region;
      const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      rect.setAttribute('x', String(r.x));
      rect.setAttribute('y', String(r.y));
      rect.setAttribute('width', String(r.width));
      rect.setAttribute('height', String(r.height));
      rect.setAttribute('class', 'ocr-region-rect');
      svg.appendChild(rect);
    }

    const activeResult =
      this.session.mode === 'pdf'
        ? this.session.pdfQueue.getItem(this.session.pdfCurrentPage)?.result
        : this.session.result;

    if (this.showBboxes && activeResult && !this.showPreprocessed) {
      const srcW = activeResult.sourceDimensions?.width || targetW;
      const srcH = activeResult.sourceDimensions?.height || targetH;
      const sx = targetW / Math.max(1, srcW);
      const sy = targetH / Math.max(1, srcH);
      const boxes =
        activeResult.words && activeResult.words.length > 0
          ? activeResult.words
          : activeResult.lines || [];
      let lowIdx = 0;
      for (const w of boxes) {
        const box = w.bbox;
        if (!box) continue;
        const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
        rect.setAttribute('x', String(Math.round(box.x0 * sx)));
        rect.setAttribute('y', String(Math.round(box.y0 * sy)));
        rect.setAttribute(
          'width',
          String(Math.max(1, Math.round((box.x1 - box.x0) * sx))),
        );
        rect.setAttribute(
          'height',
          String(Math.max(1, Math.round((box.y1 - box.y0) * sy))),
        );
        let cls = w.lowConfidence ? 'ocr-bbox-rect is-low' : 'ocr-bbox-rect';
        if (w.lowConfidence && lowIdx === this.lowConfIndex) {
          cls += ' is-focused';
        }
        if (w.lowConfidence) lowIdx++;
        rect.setAttribute('class', cls);
        svg.appendChild(rect);
      }
    }
  }

  async renderLanguageList() {
    const listEl = document.getElementById('ocr-lang-list');
    if (!listEl || !this.session) return;
    const query = document.getElementById('ocr-lang-search')?.value || '';
    const langs = searchLanguages(query);
    const installed = await this.session.modelCache.getInstalledModels();
    const installedSet = new Set(installed.map((m) => m.code));
    const usage = await this.session.modelCache.getStorageUsage();

    const usageEl = document.getElementById('ocr-storage-info');
    if (usageEl) {
      usageEl.textContent = `Cached: ${usage.count} model(s) · ${formatBytes(usage.totalBytes)} / ${formatBytes(usage.limitBytes)}`;
    }

    listEl.innerHTML = '';
    for (const lang of langs) {
      const row = document.createElement('div');
      row.className = 'ocr-lang-row';

      const label = document.createElement('label');
      label.className = 'ocr-lang-check';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = this.session.languages.includes(lang.code);
      cb.addEventListener('change', () => {
        const next = cb.checked
          ? [...this.session.languages, lang.code]
          : this.session.languages.filter((c) => c !== lang.code);
        this.session.setLanguages(next);
        this.syncUI();
      });
      const text = document.createElement('span');
      text.textContent = `${lang.name} (${lang.code}) · ~${formatBytes(lang.approxBytes)}`;
      label.append(cb, text);
      row.appendChild(label);

      const isCached = installedSet.has(lang.code) || lang.bundled;
      const actionBtn = document.createElement('button');
      actionBtn.type = 'button';
      actionBtn.className = 'subtle compact-btn';

      if (this._downloadControllers.has(lang.code)) {
        actionBtn.textContent = 'Cancel';
        actionBtn.addEventListener('click', () => {
          this._downloadControllers.get(lang.code)?.abort();
          this._downloadControllers.delete(lang.code);
          this.renderLanguageList();
        });
      } else if (isCached && !lang.bundled) {
        actionBtn.textContent = 'Remove';
        actionBtn.addEventListener('click', async () => {
          await this.session.modelCache.removeModel(lang.code);
          this.renderLanguageList();
        });
      } else if (!isCached) {
        actionBtn.textContent = 'Download';
        actionBtn.addEventListener('click', async () => {
          const ctrl = new AbortController();
          this._downloadControllers.set(lang.code, ctrl);
          this.renderLanguageList();
          const res = await this.session.modelCache.ensureModel(lang.code, {
            signal: ctrl.signal,
            onProgress: (p) => {
              const pct = p.total ? Math.round((p.loaded / p.total) * 100) : 0;
              this.onStatus(`Downloading ${lang.name} model (${pct}%)…`);
            },
          });
          this._downloadControllers.delete(lang.code);
          this.renderLanguageList();
          this.onStatus(
            res.ok ? `Cached ${lang.name} model.` : res.error || 'Model download failed.',
          );
        });
      } else {
        actionBtn.textContent = 'Local';
        actionBtn.disabled = true;
      }
      row.appendChild(actionBtn);
      listEl.appendChild(row);
    }
  }

  renderBatchList() {
    const listEl = document.getElementById('ocr-batch-list');
    if (!listEl || !this.session) return;
    listEl.innerHTML = '';
    const summary = this.session.getQueueSummary();
    const sumEl = document.getElementById('ocr-batch-summary');
    if (sumEl) {
      sumEl.textContent = `${summary.completed}/${summary.total} done (${Math.round(summary.overallProgress * 100)}%)`;
    }
    for (const item of this.session.queue) {
      const li = document.createElement('li');
      li.className = 'ocr-batch-item';
      const title = document.createElement('span');
      title.textContent = `${item.fileName} · ${item.status} (${Math.round((item.progress || 0) * 100)}%)`;
      li.appendChild(title);

      if (item.status === 'failed' || item.status === 'cancelled') {
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.className = 'subtle compact-btn';
        retry.textContent = 'Retry';
        retry.addEventListener('click', () => {
          this.session.retryFailedJob(item.id);
          this.renderBatchList();
        });
        li.appendChild(retry);
      }
      const rem = document.createElement('button');
      rem.type = 'button';
      rem.className = 'subtle compact-btn';
      rem.textContent = '×';
      rem.addEventListener('click', () => {
        this.session.removeQueueItem(item.id);
        this.renderBatchList();
      });
      li.appendChild(rem);
      listEl.appendChild(li);
    }
  }

  syncPreprocessingUI() {
    if (!this.session) return;
    const p = this.session.preprocessing;
    const setChk = (id, v) => {
      const el = document.getElementById(id);
      if (el) el.checked = Boolean(v);
    };
    const setVal = (id, v) => {
      const el = document.getElementById(id);
      if (el) el.value = String(v);
    };
    setChk('ocr-pre-gray', p.grayscale);
    setVal('ocr-pre-bright', p.brightness);
    setVal('ocr-pre-contrast', p.contrast);
    setVal('ocr-pre-thresh', p.threshold);
    setChk('ocr-pre-denoise', p.denoise);
    setChk('ocr-pre-invert', p.invert);
    setVal('ocr-pre-upscale', p.upscale);
    setVal('ocr-pre-rotate', p.rotateDeg);
    setVal('ocr-pre-deskew', p.deskewDeg ?? 0);
  }

  syncExportFilename() {
    if (!this.session) return;
    const input = document.getElementById('ocr-export-filename');
    const fmt = document.getElementById('ocr-export-format')?.value || 'txt';
    if (input) {
      const currentVal = input.value.trim();
      const isCustom = Boolean(currentVal && currentVal !== this._lastAutoFilename);
      if (isCustom) {
        input.value =
          fmt === 'pdf'
            ? resolveSearchablePdfFilename(currentVal, { customFileName: true })
            : resolveOcrExportFilename(currentVal, fmt, { addSuffix: false });
      } else {
        const nextAuto =
          fmt === 'pdf'
            ? resolveSearchablePdfFilename(this.session.fileName)
            : resolveOcrExportFilename(this.session.fileName, fmt);
        input.value = nextAuto;
        this._lastAutoFilename = nextAuto;
      }
    }
  }

  invalidatePreparedExport() {
    if (this.preparedUrl) {
      URL.revokeObjectURL(this.preparedUrl);
      this.preparedUrl = null;
    }
    this.preparedExport = null;
    const panel = document.getElementById('ocr-export-ready-panel');
    if (panel) panel.hidden = true;
    const link = document.getElementById('ocr-export-download-link');
    if (link) {
      link.removeAttribute('href');
      link.removeAttribute('download');
    }
  }

  _presentPreparedExport(result) {
    this.invalidatePreparedExport();
    if (!result?.ok) {
      this.onStatus(result?.error || 'OCR export failed.');
      return null;
    }
    this.preparedExport = result;
    this.preparedUrl = URL.createObjectURL(result.blob);
    const panel = document.getElementById('ocr-export-ready-panel');
    const link = document.getElementById('ocr-export-download-link');
    const meta = document.getElementById('ocr-export-meta');
    if (link) {
      link.href = this.preparedUrl;
      link.download = result.fileName;
    }
    if (meta) {
      meta.textContent = `${result.fileName} (${formatBytes(result.bytes.length)})`;
    }
    if (panel) panel.hidden = false;
    this.onStatus(`OCR export ready: ${result.fileName}`);
    return result;
  }

  async prepareExport() {
    if (!this.session || this._exportInFlight) return null;
    this._exportInFlight = true;
    const btn = document.getElementById('ocr-export-prepare');
    if (btn) btn.disabled = true;
    try {
      const fmt = document.getElementById('ocr-export-format')?.value || 'txt';
      const srcMode = document.getElementById('ocr-export-source')?.value || 'corrected';
      const rawInput =
        document.getElementById('ocr-export-filename')?.value?.trim() || '';
      const isCustom = Boolean(rawInput && rawInput !== this._lastAutoFilename);
      const name = isCustom ? rawInput : this.session.fileName;
      const isPdf = this.session.mode === 'pdf';
      const pdfResults = isPdf ? this.session.pdfQueue.getCompletedResults() : [];
      const text = isPdf
        ? this.session.pdfQueue.getCombinedText({
            useCorrected: srcMode !== 'original',
          })
        : srcMode === 'original' && this.session.result
          ? this.session.result.text
          : this.session.correctedText;

      let res;
      if (fmt === 'pdf') {
        if (!isPdf || !this.session.pdfBytes) {
          res = { ok: false, error: 'Searchable PDF export requires a loaded PDF.' };
        } else {
          const allowSubset = Boolean(
            document.getElementById('ocr-export-subset')?.checked,
          );
          res = await generateSearchablePdf({
            pdfBytes: this.session.pdfBytes,
            pageResults: pdfResults,
            fileName: name,
            customFileName: isCustom,
            allowSupportedSubset: allowSubset,
          });
        }
      } else if (fmt === 'zip') {
        res = isPdf
          ? exportPdfOcrZip({
              pageResults: pdfResults,
              fileName: name,
              customFileName: isCustom,
              useCorrected: srcMode !== 'original',
            })
          : exportBatchZip(this.session.queue, { fileName: name });
      } else if (fmt === 'json') {
        res = isPdf
          ? exportPdfOcrJson({
              pageResults: pdfResults,
              fileName: name,
              customFileName: isCustom,
            })
          : exportOcrJson({
              result: this.session.result,
              correctedText: text,
              fileName: name,
              customFileName: isCustom,
            });
      } else if (fmt === 'html') {
        res = exportOcrHtml({
          text,
          result: this.session.result,
          fileName: name,
          customFileName: isCustom,
        });
      } else if (fmt === 'docx') {
        res = await exportOcrDocx({ text, fileName: name, customFileName: isCustom });
      } else {
        res = exportOcrTxt({ text, fileName: name, customFileName: isCustom });
      }
      if (res?.ok && res.warnings?.length) {
        this.onStatus(`OCR export ready (${res.warnings[0]})`);
      }
      return this._presentPreparedExport(res);
    } finally {
      this._exportInFlight = false;
      if (btn) btn.disabled = false;
    }
  }

  syncUI() {
    if (!this.session) return;
    const isPdf = this.session.mode === 'pdf';
    this.viewerBody?.setAttribute('data-ocr-mode', isPdf ? 'pdf' : 'image');

    const hasSource = isPdf ? Boolean(this.session.pdfDoc) : this.session.isLoaded;
    const runBtn = document.getElementById('ocr-run-btn');
    if (runBtn) runBtn.disabled = !hasSource || this.session.isProcessing;
    const cancelBtn = document.getElementById('ocr-cancel-btn');
    if (cancelBtn) cancelBtn.disabled = !this.session.isProcessing;

    const pdfControls = document.getElementById('ocr-pdf-controls');
    if (pdfControls) pdfControls.hidden = !isPdf;
    const pdfSidebar = document.getElementById('ocr-pdf-sidebar-section');
    if (pdfSidebar) pdfSidebar.hidden = !isPdf;
    const copyPageBtn = document.getElementById('ocr-copy-page');
    if (copyPageBtn) copyPageBtn.hidden = !isPdf;
    const subsetWrap = document.getElementById('ocr-export-subset-wrap');
    if (subsetWrap) {
      const fmt = document.getElementById('ocr-export-format')?.value || 'txt';
      subsetWrap.hidden = !isPdf || fmt !== 'pdf';
    }

    if (isPdf) {
      const pageLbl = document.getElementById('ocr-pdf-page-label');
      if (pageLbl) {
        pageLbl.textContent = `Page ${this.session.pdfCurrentPage} / ${this.session.pdfPageCount || 1}`;
      }
      const prevBtn = document.getElementById('ocr-pdf-prev-page');
      if (prevBtn) prevBtn.disabled = this.session.pdfCurrentPage <= 1;
      const nextBtn = document.getElementById('ocr-pdf-next-page');
      if (nextBtn) {
        nextBtn.disabled = this.session.pdfCurrentPage >= this.session.pdfPageCount;
      }
      const scopeSel = document.getElementById('ocr-pdf-scope');
      if (scopeSel) scopeSel.value = this.session.pdfScope;
      const rangeInp = document.getElementById('ocr-pdf-range');
      if (rangeInp) rangeInp.hidden = this.session.pdfScope !== 'range';
      const skipBtn = document.getElementById('ocr-pdf-cancel-page');
      if (skipBtn) skipBtn.disabled = !this.session.isProcessing;
      const retryBtn = document.getElementById('ocr-pdf-retry-failed');
      const summary = this.session.pdfQueue.getSummary();
      if (retryBtn) {
        retryBtn.disabled =
          this.session.isProcessing || (summary.failed === 0 && summary.cancelled === 0);
      }
      const compatWarn = document.getElementById('ocr-pdf-compat-warning');
      if (compatWarn) {
        compatWarn.hidden = this.session.pdfEditWarnings.length === 0;
        compatWarn.textContent = this.session.pdfEditWarnings.join(' ');
      }
      this._renderPdfQueueList();
    }

    const regBtn = document.getElementById('ocr-region-toggle');
    if (regBtn)
      regBtn.setAttribute('aria-pressed', this.regionSelectMode ? 'true' : 'false');
    const regInfo = document.getElementById('ocr-region-info');
    if (regInfo) {
      regInfo.textContent = this.session.region
        ? `Region: ${this.session.region.width}×${this.session.region.height}`
        : isPdf
          ? 'Full page'
          : 'Full image';
    }

    const bboxBtn = document.getElementById('ocr-bbox-toggle');
    if (bboxBtn) bboxBtn.setAttribute('aria-pressed', this.showBboxes ? 'true' : 'false');
    const cmpBtn = document.getElementById('ocr-compare-preprocessed');
    if (cmpBtn)
      cmpBtn.setAttribute('aria-pressed', this.showPreprocessed ? 'true' : 'false');

    const activeItem = isPdf
      ? this.session.pdfQueue.getItem(this.session.pdfCurrentPage)
      : null;
    const activeResult = isPdf ? activeItem?.result : this.session.result;
    const activeText = isPdf
      ? activeItem?.correctedText || ''
      : this.session.correctedText;

    const textArea = document.getElementById('ocr-text-editor');
    if (textArea && document.activeElement !== textArea) {
      textArea.value = activeText;
    }
    const stats = isPdf
      ? this.session.pdfQueue.getPageStats(this.session.pdfCurrentPage)
      : this.session.getTextStats();
    const setTxt = (id, v) => {
      const el = document.getElementById(id);
      if (el) el.textContent = String(v);
    };
    setTxt('ocr-stat-words', stats.words);
    setTxt('ocr-stat-chars', stats.characters);
    setTxt('ocr-stat-lines', stats.lines);

    const methodBadge = document.getElementById('ocr-pdf-method-badge');
    if (methodBadge) {
      methodBadge.hidden = !isPdf || !activeResult;
      if (activeResult) {
        methodBadge.textContent =
          activeResult.method === 'native' ? 'Native PDF Text' : 'OCR Recognition';
      }
    }

    setTxt(
      'ocr-confidence-summary',
      activeResult
        ? activeResult.method === 'native'
          ? `Native text layer (${activeResult.classification?.meaningfulChars || 0} chars)`
          : `Mean confidence: ${activeResult.confidence}% (${activeResult.lowConfidenceCount} low)`
        : 'No recognition run yet',
    );
    const geomNote = document.getElementById('ocr-geometry-note');
    if (geomNote) {
      geomNote.hidden = isPdf
        ? !(
            activeItem &&
            activeItem.result &&
            activeItem.correctedText !== activeItem.result.text
          )
        : !this.session.hasTextCorrections;
    }

    const undoBtn = document.getElementById('ocr-text-undo');
    if (undoBtn) {
      undoBtn.disabled = isPdf
        ? !activeItem || activeItem.undoStack.length === 0
        : this.session.undoStack.length === 0;
    }
    const redoBtn = document.getElementById('ocr-text-redo');
    if (redoBtn) {
      redoBtn.disabled = isPdf
        ? !activeItem || activeItem.redoStack.length === 0
        : this.session.redoStack.length === 0;
    }

    const activeLangs = document.getElementById('ocr-active-langs');
    if (activeLangs) {
      activeLangs.textContent = this.session.languages
        .map((c) => getLanguageByCode(c)?.name || c)
        .join(' + ');
    }
  }
}
