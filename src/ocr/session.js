import { normalizeLanguageSelection } from './languages.js';
import { OCR_LIMITS, validateOcrImageInput } from './limits.js';
import { OcrModelCache } from './model-cache.js';
import { PdfOcrQueue } from './pdf-queue.js';
import { loadPdfDocumentForOcr, resolvePdfPageSelection } from './pdf-source.js';
import { DEFAULT_PREPROCESSING_OPTIONS } from './preprocessing.js';
import { runOcrRecognition } from './recognition.js';
import { computeTextStats } from './results.js';
import { OcrWorkerManager } from './worker-manager.js';

export class OcrSession {
  constructor({ modelCache = null, workerManager = null, decodeImage = null } = {}) {
    this.modelCache = modelCache || new OcrModelCache();
    this.workerManager =
      workerManager || new OcrWorkerManager({ modelCache: this.modelCache });
    this.decodeImage = decodeImage;

    this.generation = 0;
    this.closed = false;
    this.fileName = 'Untitled.png';
    this.mime = 'image/png';
    this.width = 0;
    this.height = 0;
    this.originalRgba = null;
    this.currentRgba = null;
    this.sourceMode = 'current';
    this.region = null;
    this.preprocessing = { ...DEFAULT_PREPROCESSING_OPTIONS };
    this.languages = ['eng'];
    this.psm = 'auto';

    this.isProcessing = false;
    this.progress = 0;
    this.progressStatus = 'Ready';
    this.result = null;
    this.correctedText = '';
    this.undoStack = [];
    this.redoStack = [];
    this.exportedRevision = 0;
    this.textRevision = 0;

    this.queue = [];
    this.nextQueueId = 1;
    this.queueCancelled = false;

    // Phase 07B: PDF OCR state
    this.mode = 'image';
    this.pdfDoc = null;
    this._pdfDestroy = null;
    this.pdfBytes = null;
    this.pdfPageCount = 0;
    this.pdfCurrentPage = 1;
    this.pdfScope = 'current';
    this.pdfSelectedPages = [];
    this.pdfCustomRange = '';
    this.pdfStrategyMode = 'auto';
    this.pdfDpi = OCR_LIMITS.defaultPdfDpi;
    this.pdfSourceChoice = 'edited';
    this.pdfEditWarnings = [];
    this.pdfQueue = new PdfOcrQueue();
  }

  get isLoaded() {
    return Boolean(!this.closed && this.currentRgba && this.width > 0 && this.height > 0);
  }

  get activeRgba() {
    if (this.sourceMode === 'original' && this.originalRgba) {
      return this.originalRgba;
    }
    return this.currentRgba;
  }

  get hasUnsavedChanges() {
    return Boolean(this.result && this.textRevision !== this.exportedRevision);
  }

  get hasTextCorrections() {
    return Boolean(this.result && this.correctedText !== this.result.text);
  }

  setImagePixels({ fileName, mime, width, height, rgba, originalRgba = null }) {
    this.mode = 'image';
    if (this._pdfDestroy) {
      this._pdfDestroy().catch(() => {});
      this._pdfDestroy = null;
    }
    this.pdfDoc = null;
    this.pdfBytes = null;
    this.pdfPageCount = 0;
    this.pdfQueue.initPages([]);
    this.generation++;
    this.closed = false;
    this.fileName = fileName || 'image.png';
    this.mime = mime || 'image/png';
    this.width = width;
    this.height = height;
    this.currentRgba = new Uint8ClampedArray(rgba);
    this.originalRgba = originalRgba
      ? new Uint8ClampedArray(originalRgba)
      : new Uint8ClampedArray(rgba);
    this.region = null;
    this.result = null;
    this.correctedText = '';
    this.undoStack = [];
    this.redoStack = [];
    this.textRevision = 0;
    this.exportedRevision = 0;
  }

  async openFromFile(file, decodeFn = null) {
    const gen = ++this.generation;
    this.closed = false;
    if (!file) return { ok: false, error: 'No image file provided.' };
    if (typeof file.size === 'number' && file.size > OCR_LIMITS.maxImageFileBytes) {
      const mb = Math.round(OCR_LIMITS.maxImageFileBytes / (1024 * 1024));
      return { ok: false, error: `Image exceeds the ${mb} MiB OCR size limit.` };
    }
    const buffer = await file.arrayBuffer();
    if (gen !== this.generation || this.closed) {
      return { ok: false, stale: true, error: 'Stale OCR image load ignored.' };
    }
    const bytes = new Uint8Array(buffer);
    const check = validateOcrImageInput({
      bytes,
      fileName: file.name,
      declaredMime: file.type || '',
    });
    if (!check.valid) {
      return { ok: false, error: check.error };
    }
    const decoder = decodeFn || this.decodeImage;
    if (!decoder) {
      return { ok: false, error: 'Image decoder is unavailable.' };
    }
    let decoded;
    try {
      decoded = await decoder(bytes, check.mime);
    } catch {
      return gen !== this.generation || this.closed
        ? { ok: false, stale: true, error: 'Stale OCR image load ignored.' }
        : { ok: false, error: 'Unable to decode this OCR image.' };
    }
    if (gen !== this.generation || this.closed) {
      return { ok: false, stale: true, error: 'Stale OCR image load ignored.' };
    }
    this.setImagePixels({
      fileName: check.fileName,
      mime: check.mime,
      width: decoded.width,
      height: decoded.height,
      rgba: decoded.rgba,
    });
    return {
      ok: true,
      width: decoded.width,
      height: decoded.height,
      fileName: check.fileName,
    };
  }

  setLanguages(codes) {
    this.languages = normalizeLanguageSelection(codes);
  }

  setPsm(psm) {
    this.psm = psm || 'auto';
  }

  setPreprocessing(patch) {
    this.preprocessing = { ...this.preprocessing, ...patch };
  }

  setRegion(region) {
    if (!region) {
      this.region = null;
      return;
    }
    this.region = {
      x: Math.max(0, Math.floor(region.x || 0)),
      y: Math.max(0, Math.floor(region.y || 0)),
      width: Math.max(1, Math.floor(region.width || 1)),
      height: Math.max(1, Math.floor(region.height || 1)),
    };
  }

  async recognizeCurrent({ onProgress } = {}) {
    if (!this.isLoaded) {
      return { ok: false, error: 'No image loaded for OCR.' };
    }
    const gen = this.generation;
    this.isProcessing = true;
    this.progress = 0;
    this.progressStatus = 'Initializing OCR…';

    try {
      const res = await runOcrRecognition({
        rgba: this.activeRgba,
        width: this.width,
        height: this.height,
        region: this.region,
        preprocessing: this.preprocessing,
        languages: this.languages,
        psm: this.psm,
        workerManager: this.workerManager,
        onProgress: (p) => {
          if (gen !== this.generation || this.closed) return;
          this.progress = Math.max(0, Math.min(1, Number(p?.progress) || 0));
          this.progressStatus = p?.status || 'Recognizing…';
          onProgress?.({ progress: this.progress, status: this.progressStatus });
        },
      });

      if (gen !== this.generation || this.closed) {
        return { ok: false, stale: true, error: 'Stale OCR result ignored.' };
      }

      if (!res.ok) {
        return res;
      }

      this.result = res.result;
      this.correctedText = res.result.text;
      this.undoStack = [];
      this.redoStack = [];
      this.textRevision = 0;
      this.exportedRevision = 0;
      return { ok: true, result: res.result, preprocessed: res.preprocessed };
    } finally {
      if (gen === this.generation) {
        this.isProcessing = false;
      }
    }
  }

  async cancelRecognition() {
    this.generation++;
    this.isProcessing = false;
    this.progress = 0;
    this.progressStatus = 'Cancelled';
    await this.workerManager.cancel();
  }

  updateCorrectedText(nextText) {
    const str = String(nextText ?? '');
    if (str === this.correctedText) return false;
    this.undoStack.push(this.correctedText);
    if (this.undoStack.length > 100) this.undoStack.shift();
    this.redoStack = [];
    this.correctedText = str;
    this.textRevision++;
    return true;
  }

  undoText() {
    if (this.undoStack.length === 0) return false;
    this.redoStack.push(this.correctedText);
    this.correctedText = this.undoStack.pop();
    this.textRevision++;
    return true;
  }

  redoText() {
    if (this.redoStack.length === 0) return false;
    this.undoStack.push(this.correctedText);
    this.correctedText = this.redoStack.pop();
    this.textRevision++;
    return true;
  }

  resetCorrections() {
    if (!this.result) return false;
    return this.updateCorrectedText(this.result.text);
  }

  findAndReplaceText(query, replacement, { caseSensitive = false } = {}) {
    if (!query) return 0;
    const source = this.correctedText;
    const hay = caseSensitive ? source : source.toLocaleLowerCase();
    const needle = caseSensitive ? query : query.toLocaleLowerCase();
    let idx = 0;
    let count = 0;
    let out = '';
    while (idx <= hay.length) {
      const found = hay.indexOf(needle, idx);
      if (found === -1) {
        out += source.slice(idx);
        break;
      }
      out += source.slice(idx, found) + replacement;
      idx = found + needle.length;
      count++;
    }
    if (count > 0) {
      this.updateCorrectedText(out);
    }
    return count;
  }

  getTextStats() {
    return computeTextStats(this.correctedText);
  }

  markExported() {
    this.exportedRevision = this.textRevision;
  }

  // Batch Queue Management (sequential)
  addBatchItem({
    fileName,
    rgba,
    width,
    height,
    mime = 'image/png',
    languages,
    preprocessing,
  }) {
    if (this.queue.length >= OCR_LIMITS.maxQueueSize) {
      return {
        ok: false,
        error: `Batch queue exceeds ${OCR_LIMITS.maxQueueSize} item limit.`,
      };
    }
    if (
      !(rgba instanceof Uint8ClampedArray) ||
      !Number.isInteger(width) ||
      !Number.isInteger(height) ||
      width < 1 ||
      height < 1 ||
      width > OCR_LIMITS.maxImageDimension ||
      height > OCR_LIMITS.maxImageDimension ||
      width * height > OCR_LIMITS.maxImagePixels ||
      rgba.length !== width * height * 4
    ) {
      return { ok: false, error: 'Invalid batch image buffer or dimensions.' };
    }
    const queuedBytes = this.queue.reduce(
      (total, item) => total + item.rgba.byteLength,
      0,
    );
    if (queuedBytes + rgba.byteLength > OCR_LIMITS.maxBatchImageBytes) {
      return {
        ok: false,
        error:
          'Batch images exceed the OCR memory budget. Remove an image before adding another.',
      };
    }
    const item = {
      id: `ocr-job-${this.nextQueueId++}`,
      fileName: fileName || 'image.png',
      mime,
      width,
      height,
      rgba: new Uint8ClampedArray(rgba),
      languages: normalizeLanguageSelection(languages || this.languages),
      preprocessing: { ...this.preprocessing, ...(preprocessing || {}) },
      status: 'pending',
      progress: 0,
      result: null,
      error: null,
    };
    this.queue.push(item);
    return { ok: true, item };
  }

  async runBatchQueue({ onUpdate } = {}) {
    const gen = this.generation;
    this.queueCancelled = false;
    for (const item of this.queue) {
      if (this.queueCancelled || gen !== this.generation || this.closed) {
        if (item.status === 'pending') item.status = 'cancelled';
        continue;
      }
      if (item.status !== 'pending') continue;
      item.status = 'processing';
      item.progress = 0;
      item.error = null;
      onUpdate?.(this.getQueueSummary());

      const res = await runOcrRecognition({
        rgba: item.rgba,
        width: item.width,
        height: item.height,
        preprocessing: item.preprocessing,
        languages: item.languages,
        psm: this.psm,
        workerManager: this.workerManager,
        onProgress: (p) => {
          item.progress = Math.max(0, Math.min(1, Number(p?.progress) || 0));
          onUpdate?.(this.getQueueSummary());
        },
      });

      if (this.queueCancelled || gen !== this.generation || this.closed) {
        item.status = 'cancelled';
        onUpdate?.(this.getQueueSummary());
        continue;
      }

      if (res.ok) {
        item.status = 'complete';
        item.progress = 1;
        item.result = res.result;
      } else if (res.cancelled) {
        item.status = 'cancelled';
      } else {
        item.status = 'failed';
        item.error = res.error || 'Recognition failed.';
      }
      onUpdate?.(this.getQueueSummary());
    }
    return this.getQueueSummary();
  }

  async cancelCurrentQueueJob() {
    await this.workerManager.cancel();
    const active = this.queue.find((j) => j.status === 'processing');
    if (active) active.status = 'cancelled';
  }

  async cancelAllQueue() {
    this.queueCancelled = true;
    await this.workerManager.cancel();
    for (const j of this.queue) {
      if (j.status === 'pending' || j.status === 'processing') {
        j.status = 'cancelled';
      }
    }
  }

  retryFailedJob(id) {
    const item = this.queue.find((j) => j.id === id);
    if (!item || (item.status !== 'failed' && item.status !== 'cancelled')) return false;
    item.status = 'pending';
    item.progress = 0;
    item.error = null;
    return true;
  }

  removeQueueItem(id) {
    const idx = this.queue.findIndex((j) => j.id === id);
    if (idx === -1) return false;
    this.queue.splice(idx, 1);
    return true;
  }

  getQueueSummary() {
    const total = this.queue.length;
    const completed = this.queue.filter((j) => j.status === 'complete').length;
    const failed = this.queue.filter((j) => j.status === 'failed').length;
    const cancelled = this.queue.filter((j) => j.status === 'cancelled').length;
    const overallProgress =
      total > 0
        ? this.queue.reduce(
            (sum, j) => sum + (j.status === 'complete' ? 1 : j.progress || 0),
            0,
          ) / total
        : 0;
    return { total, completed, failed, cancelled, overallProgress };
  }

  async openPdfBytes(
    bytes,
    {
      fileName = 'document.pdf',
      initialPage = 1,
      selectedPages = [],
      editWarnings = [],
      sourceChoice = 'edited',
      pdfjsLib = null,
    } = {},
  ) {
    const gen = ++this.generation;
    this.closed = false;
    const loaded = await loadPdfDocumentForOcr(bytes, { fileName, pdfjsLib });
    if (gen !== this.generation || this.closed) {
      await loaded.destroy?.();
      return { ok: false, stale: true, error: 'Stale PDF load ignored.' };
    }
    if (!loaded.ok) {
      return loaded;
    }
    if (this._pdfDestroy) {
      await this._pdfDestroy().catch(() => {});
    }
    this.currentRgba = null;
    this.originalRgba = null;
    this.width = 0;
    this.height = 0;
    this.result = null;
    this.correctedText = '';
    this.region = null;

    this.mode = 'pdf';
    this.fileName = loaded.fileName;
    this.mime = 'application/pdf';
    this.pdfDoc = loaded.pdfDoc;
    this._pdfDestroy = loaded.destroy;
    this.pdfBytes = loaded.pdfBytes;
    this.pdfPageCount = loaded.pageCount;
    this.pdfCurrentPage = Math.max(1, Math.min(loaded.pageCount, initialPage || 1));
    this.pdfSelectedPages = selectedPages.length
      ? [...selectedPages]
      : [this.pdfCurrentPage];
    this.pdfScope = selectedPages.length > 1 ? 'selected' : 'current';
    this.pdfEditWarnings = [...editWarnings];
    this.pdfSourceChoice = sourceChoice;
    this.pdfQueue.initPages([]);
    this.textRevision = 0;
    this.exportedRevision = 0;
    return {
      ok: true,
      pageCount: loaded.pageCount,
      fileName: loaded.fileName,
    };
  }

  async runPdfJob({ renderPageFn, onUpdate } = {}) {
    if (this.mode !== 'pdf' || !this.pdfDoc) {
      return { ok: false, error: 'No PDF document is loaded in OCR workspace.' };
    }
    const sel = resolvePdfPageSelection({
      pageCount: this.pdfPageCount,
      scope: this.pdfScope,
      currentPage: this.pdfCurrentPage,
      selectedPages: this.pdfSelectedPages,
      customRangeText: this.pdfCustomRange,
      maxPagesPerJob: OCR_LIMITS.maxPdfPagesPerJob,
    });
    if (!sel.ok) {
      return sel;
    }
    const gen = this.generation;
    this.isProcessing = true;
    this.pdfQueue.initPages(sel.pages, { mode: this.pdfStrategyMode });
    try {
      const res = await this.pdfQueue.run({
        pdfDoc: this.pdfDoc,
        dpi: this.pdfDpi,
        languages: this.languages,
        psm: this.psm,
        preprocessing: this.preprocessing,
        region: this.region,
        workerManager: this.workerManager,
        renderPageFn,
        onUpdate,
      });
      if (gen !== this.generation || this.closed) {
        return { ok: false, stale: true, error: 'Stale PDF OCR job ignored.' };
      }
      this.textRevision++;
      return res;
    } finally {
      if (gen === this.generation) {
        this.isProcessing = false;
      }
    }
  }

  async retryFailedPdfPages({ renderPageFn, onUpdate } = {}) {
    if (this.mode !== 'pdf' || !this.pdfDoc) {
      return { ok: false, error: 'No PDF document is loaded in OCR workspace.' };
    }
    const count = this.pdfQueue.prepareRetryFailed();
    if (count === 0) {
      return { ok: false, error: 'No failed or cancelled pages to retry.' };
    }
    const gen = this.generation;
    this.isProcessing = true;
    try {
      const res = await this.pdfQueue.run({
        pdfDoc: this.pdfDoc,
        dpi: this.pdfDpi,
        languages: this.languages,
        psm: this.psm,
        preprocessing: this.preprocessing,
        region: this.region,
        workerManager: this.workerManager,
        renderPageFn,
        onUpdate,
      });
      if (gen !== this.generation || this.closed) {
        return { ok: false, stale: true, error: 'Stale PDF retry ignored.' };
      }
      this.textRevision++;
      return res;
    } finally {
      if (gen === this.generation) {
        this.isProcessing = false;
      }
    }
  }

  async close() {
    this.generation++;
    this.closed = true;
    this.isProcessing = false;
    this.queueCancelled = true;
    this.currentRgba = null;
    this.originalRgba = null;
    this.result = null;
    this.correctedText = '';
    this.queue = [];
    this.pdfQueue.cancelAll(this.workerManager).catch(() => {});
    this.pdfQueue.initPages([]);
    if (this._pdfDestroy) {
      await this._pdfDestroy().catch(() => {});
      this._pdfDestroy = null;
    }
    this.pdfDoc = null;
    this.pdfBytes = null;
    this.pdfPageCount = 0;
    await this.workerManager.terminate();
  }
}
