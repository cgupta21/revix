import { OCR_LIMITS } from './limits.js';
import { recognizePdfPage } from './pdf-recognition.js';
import { computeTextStats } from './results.js';

/**
 * Sequential PDF OCR & native extraction job queue with per-page state,
 * generation guards, current-page / full-job cancellation, retry, and partial retention.
 */
export class PdfOcrQueue {
  constructor() {
    this.generation = 0;
    this.items = [];
    this.isRunning = false;
    this.cancelAllRequested = false;
    this.cancelCurrentPageRequested = false;
    this.activePageNumber = null;
    this.totalProcessedBytes = 0;
  }

  initPages(pageNumbers = [], { mode = 'auto' } = {}) {
    this.generation++;
    this.isRunning = false;
    this.cancelAllRequested = false;
    this.cancelCurrentPageRequested = false;
    this.activePageNumber = null;
    this.totalProcessedBytes = 0;
    this.items = pageNumbers.map((pageNumber) => ({
      pageNumber,
      mode,
      selectedMethod: null,
      status: 'pending',
      progress: 0,
      result: null,
      correctedText: '',
      undoStack: [],
      redoStack: [],
      error: null,
      warnings: [],
    }));
    return this.items;
  }

  getItem(pageNumber) {
    return this.items.find((it) => it.pageNumber === pageNumber) || null;
  }

  getCompletedResults() {
    return this.items
      .filter((it) => it.status === 'complete' && it.result)
      .sort((a, b) => a.pageNumber - b.pageNumber)
      .map((it) => ({
        ...it.result,
        correctedText: it.correctedText,
        hasTextCorrections: it.correctedText !== it.result.text,
      }));
  }

  getSummary() {
    const total = this.items.length;
    const completed = this.items.filter((it) => it.status === 'complete').length;
    const failed = this.items.filter((it) => it.status === 'failed').length;
    const cancelled = this.items.filter((it) => it.status === 'cancelled').length;
    const processing = this.items.filter((it) => it.status === 'processing').length;
    const pending = this.items.filter((it) => it.status === 'pending').length;
    const overallProgress =
      total === 0
        ? 0
        : Math.round(
            (this.items.reduce((acc, it) => {
              if (it.status === 'complete') return acc + 1;
              if (it.status === 'processing') return acc + (it.progress || 0);
              return acc;
            }, 0) /
              total) *
              100,
          );
    return {
      total,
      completed,
      failed,
      cancelled,
      processing,
      pending,
      overallProgress,
      isRunning: this.isRunning,
      activePageNumber: this.activePageNumber,
    };
  }

  getCombinedText({ useCorrected = true } = {}) {
    const completed = this.items
      .filter((it) => it.status === 'complete' && it.result)
      .sort((a, b) => a.pageNumber - b.pageNumber);
    return completed
      .map((it) => {
        const text = useCorrected ? it.correctedText : it.result.text;
        return `--- Page ${it.pageNumber} (${it.selectedMethod === 'native' ? 'Native Text' : 'OCR'}) ---\n${text || ''}`;
      })
      .join('\n\n');
  }

  updatePageText(pageNumber, nextText, { recordUndo = true } = {}) {
    const item = this.getItem(pageNumber);
    if (!item || !item.result) return false;
    const str = String(nextText ?? '');
    if (str === item.correctedText) return false;
    if (recordUndo) {
      item.undoStack.push(item.correctedText);
      if (item.undoStack.length > 50) item.undoStack.shift();
      item.redoStack = [];
    }
    item.correctedText = str;
    return true;
  }

  undoPageText(pageNumber) {
    const item = this.getItem(pageNumber);
    if (!item || item.undoStack.length === 0) return false;
    item.redoStack.push(item.correctedText);
    item.correctedText = item.undoStack.pop();
    return true;
  }

  redoPageText(pageNumber) {
    const item = this.getItem(pageNumber);
    if (!item || item.redoStack.length === 0) return false;
    item.undoStack.push(item.correctedText);
    item.correctedText = item.redoStack.pop();
    return true;
  }

  resetPageText(pageNumber) {
    const item = this.getItem(pageNumber);
    if (!item || !item.result) return false;
    return this.updatePageText(pageNumber, item.result.text, { recordUndo: true });
  }

  getPageStats(pageNumber) {
    const item = this.getItem(pageNumber);
    if (!item) return { words: 0, characters: 0, lines: 0 };
    return computeTextStats(item.correctedText);
  }

  async cancelCurrentPage(workerManager = null) {
    if (!this.isRunning) return;
    this.cancelCurrentPageRequested = true;
    if (workerManager?.cancel) {
      await workerManager.cancel();
    }
  }

  async cancelAll(workerManager = null) {
    this.cancelAllRequested = true;
    this.cancelCurrentPageRequested = true;
    for (const item of this.items) {
      if (item.status === 'pending') {
        item.status = 'cancelled';
      }
    }
    if (workerManager?.cancel) {
      await workerManager.cancel();
    }
  }

  prepareRetryFailed() {
    let count = 0;
    for (const item of this.items) {
      if (item.status === 'failed' || item.status === 'cancelled') {
        item.status = 'pending';
        item.progress = 0;
        item.error = null;
        count++;
      }
    }
    this.cancelAllRequested = false;
    this.cancelCurrentPageRequested = false;
    return count;
  }

  async run({
    pdfDoc,
    dpi = OCR_LIMITS.defaultPdfDpi,
    languages = ['eng'],
    psm = 'auto',
    preprocessing = {},
    region = null,
    workerManager,
    renderPageFn,
    recognizePageFn = recognizePdfPage,
    onUpdate,
  } = {}) {
    if (!pdfDoc) return { ok: false, error: 'No PDF document loaded.' };
    if (this.items.length > OCR_LIMITS.maxPdfPagesPerJob) {
      return {
        ok: false,
        error: `Job exceeds maximum of ${OCR_LIMITS.maxPdfPagesPerJob} pages.`,
      };
    }

    const runGen = this.generation;
    this.isRunning = true;
    this.cancelAllRequested = false;
    this.cancelCurrentPageRequested = false;
    onUpdate?.(this.getSummary());

    try {
      for (const item of this.items) {
        if (runGen !== this.generation || this.cancelAllRequested) {
          if (item.status === 'pending') item.status = 'cancelled';
          continue;
        }
        if (item.status !== 'pending') continue;

        this.cancelCurrentPageRequested = false;
        this.activePageNumber = item.pageNumber;
        item.status = 'processing';
        item.progress = 0;
        item.error = null;
        onUpdate?.(this.getSummary(), item);

        try {
          const pageProxy = await pdfDoc.getPage(item.pageNumber);
          if (runGen !== this.generation || this.cancelAllRequested) {
            item.status = 'cancelled';
            break;
          }
          if (this.cancelCurrentPageRequested) {
            item.status = 'cancelled';
            onUpdate?.(this.getSummary(), item);
            continue;
          }

          const res = await recognizePageFn({
            pageProxy,
            pageNumber: item.pageNumber,
            mode: item.mode,
            dpi,
            languages,
            psm,
            preprocessing,
            region,
            workerManager,
            renderPageFn,
            onProgress: (p) => {
              if (runGen !== this.generation) return;
              item.progress = Number(p?.progress) || 0;
              onUpdate?.(this.getSummary(), item);
            },
          });

          if (runGen !== this.generation) {
            return { ok: false, stale: true, error: 'Stale PDF OCR job ignored.' };
          }
          if (
            this.cancelAllRequested ||
            this.cancelCurrentPageRequested ||
            res?.cancelled
          ) {
            item.status = 'cancelled';
            item.error = 'Cancelled by user.';
            onUpdate?.(this.getSummary(), item);
            continue;
          }
          if (!res?.ok) {
            item.status = 'failed';
            item.error = res?.error || 'Page recognition failed.';
            onUpdate?.(this.getSummary(), item);
            continue;
          }

          if (res.renderByteLength) {
            this.totalProcessedBytes += res.renderByteLength;
          }
          item.status = 'complete';
          item.progress = 1;
          item.result = res.pageResult;
          item.selectedMethod = res.pageResult.method;
          item.correctedText = res.pageResult.text || '';
          item.undoStack = [];
          item.redoStack = [];
          item.warnings = res.pageResult.warnings || [];
          onUpdate?.(this.getSummary(), item);
        } catch (err) {
          if (runGen !== this.generation) {
            return { ok: false, stale: true, error: 'Stale PDF OCR job ignored.' };
          }
          if (this.cancelAllRequested || this.cancelCurrentPageRequested) {
            item.status = 'cancelled';
            item.error = 'Cancelled by user.';
          } else {
            item.status = 'failed';
            item.error = err?.message || 'Unexpected error during page OCR.';
          }
          onUpdate?.(this.getSummary(), item);
        } finally {
          this.activePageNumber = null;
        }
      }
    } finally {
      if (runGen === this.generation) {
        this.isRunning = false;
        this.activePageNumber = null;
        onUpdate?.(this.getSummary());
      }
    }

    return {
      ok: true,
      summary: this.getSummary(),
      results: this.getCompletedResults(),
    };
  }
}
