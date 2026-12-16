import { formatLanguageSpec, normalizeLanguageSelection } from './languages.js';
import { OCR_LIMITS } from './limits.js';

export const OCR_PSM_MODES = Object.freeze({
  auto: '3',
  single_block: '6',
  single_line: '7',
  single_word: '8',
  sparse_text: '11',
});

export class OcrWorkerManager {
  constructor({ modelCache, createWorkerImpl = null } = {}) {
    this.modelCache = modelCache;
    this.createWorkerImpl = createWorkerImpl;
    this.worker = null;
    this.activeLangSpec = null;
    this.activeJobId = 0;
    this.busy = false;
  }

  isWorkerReady(languages = ['eng']) {
    const langSpec = formatLanguageSpec(normalizeLanguageSelection(languages));
    return Boolean(this.worker && this.activeLangSpec === langSpec);
  }

  async _createTesseractWorker(langSpec, onProgress) {
    if (this.createWorkerImpl) {
      return this.createWorkerImpl(langSpec, { onProgress });
    }
    const mod = await import('tesseract.js');
    const createWorker = mod.createWorker || mod.default?.createWorker;
    const isBundledOnly = langSpec === 'eng';
    const workerOptions = {
      workerPath: '/ocr/worker.min.js',
      corePath: '/ocr/core',
      workerBlobURL: false,
      logger: (msg) => {
        if (msg && typeof msg.progress === 'number') {
          onProgress?.({
            status: msg.status || 'processing',
            progress: msg.progress,
          });
        }
      },
    };
    if (isBundledOnly) {
      workerOptions.langPath = '/ocr/lang';
    }
    const worker = await createWorker(langSpec, 1, workerOptions);
    return worker;
  }

  async ensureWorker(languages, { onProgress, jobId } = {}) {
    const langs = normalizeLanguageSelection(languages);
    const langSpec = formatLanguageSpec(langs);

    // Ensure all selected models are locally available/cached before worker initialization
    for (const code of langs) {
      if (this.modelCache) {
        const res = await this.modelCache.ensureModel(code, {
          onProgress: (p) =>
            onProgress?.({
              status: `Downloading ${code} model`,
              progress: p.total ? p.loaded / p.total : 0,
            }),
        });
        if (!res.ok) {
          throw new Error(res.error || `Failed to prepare ${code} language model.`);
        }
      }
      if (jobId !== undefined && jobId !== this.activeJobId) {
        throw new Error('OCR job cancelled.');
      }
    }

    if (this.worker && this.activeLangSpec === langSpec) {
      return this.worker;
    }

    await this.terminate();
    const created = await this._createTesseractWorker(langSpec, onProgress);
    if (jobId !== undefined && jobId !== this.activeJobId) {
      if (created && typeof created.terminate === 'function') {
        await created.terminate().catch(() => {});
      }
      throw new Error('OCR job cancelled.');
    }
    this.worker = created;
    this.activeLangSpec = langSpec;
    return this.worker;
  }

  async recognize(
    imageInput,
    { languages = ['eng'], psm = 'auto', onProgress, timeoutMs } = {},
  ) {
    if (this.busy) {
      throw new Error('An OCR recognition job is already running.');
    }
    this.busy = true;
    const jobId = ++this.activeJobId;
    const limitMs = Math.max(1000, Number(timeoutMs) || OCR_LIMITS.recognitionTimeoutMs);
    let timerId = null;

    try {
      const worker = await this.ensureWorker(languages, { onProgress, jobId });
      if (jobId !== this.activeJobId) {
        return { ok: false, cancelled: true, error: 'OCR job cancelled.' };
      }

      const psmCode = OCR_PSM_MODES[psm] || OCR_PSM_MODES.auto;
      if (typeof worker.setParameters === 'function') {
        await worker.setParameters({ tessedit_pageseg_mode: psmCode });
      }

      const timeoutPromise = new Promise((_, reject) => {
        timerId = setTimeout(() => {
          this.terminate().catch(() => {});
          reject(
            new Error(`OCR recognition timed out after ${Math.round(limitMs / 1000)}s.`),
          );
        }, limitMs);
      });

      const recPromise = worker.recognize(
        imageInput,
        {},
        { text: true, blocks: true, hocr: false, tsv: false },
      );

      const raw = await Promise.race([recPromise, timeoutPromise]);
      if (jobId !== this.activeJobId) {
        return { ok: false, cancelled: true, error: 'OCR job cancelled.' };
      }
      return { ok: true, raw };
    } catch (err) {
      if (jobId !== this.activeJobId) {
        return { ok: false, cancelled: true, error: 'OCR job cancelled.' };
      }
      await this.terminate();
      return { ok: false, error: err?.message || 'OCR recognition failed.' };
    } finally {
      clearTimeout(timerId);
      this.busy = false;
    }
  }

  async cancel() {
    this.activeJobId++;
    this.busy = false;
    await this.terminate();
  }

  async terminate() {
    const w = this.worker;
    this.worker = null;
    this.activeLangSpec = null;
    if (w && typeof w.terminate === 'function') {
      try {
        await w.terminate();
      } catch {
        // Ignore worker termination errors
      }
    }
  }
}
