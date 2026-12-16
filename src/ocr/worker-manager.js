import { formatLanguageSpec, normalizeLanguageSelection } from './languages.js';
import { OCR_LIMITS } from './limits.js';

export const OCR_PSM_MODES = Object.freeze({
  auto: '3',
  single_block: '6',
  single_line: '7',
  single_word: '8',
  sparse_text: '11',
});

export function formatOcrWorkerError(err, stage = 'recognition') {
  let detail = '';
  if (typeof err === 'string') {
    detail = err.trim();
  } else if (err && typeof err === 'object') {
    if (typeof err.message === 'string' && err.message.trim()) {
      detail = err.message.trim();
    } else if (typeof err.error?.message === 'string' && err.error.message.trim()) {
      detail = err.error.message.trim();
    } else if (typeof err.reason === 'string' && err.reason.trim()) {
      detail = err.reason.trim();
    } else if (typeof err.type === 'string' && err.type.trim()) {
      detail = `Worker ${err.type.trim()} event`;
    }
  }
  if (!detail) {
    return `OCR ${stage.replace(/_/g, ' ')} failed.`;
  }
  return detail;
}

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

  async _createTesseractWorker(langSpec, models, onProgress) {
    if (this.createWorkerImpl) {
      return this.createWorkerImpl(langSpec, { onProgress });
    }
    const mod = await import('tesseract.js');
    const createWorker = mod.createWorker || mod.default?.createWorker;
    if (models.length === 0)
      throw new Error('Verified OCR language models are unavailable.');
    let rejectStartup;
    const startupError = new Promise((_, reject) => {
      rejectStartup = reject;
    });
    const workerOptions = {
      workerPath: '/ocr/worker.min.js',
      corePath: '/ocr/core',
      workerBlobURL: false,
      cacheMethod: 'none',
      errorHandler: rejectStartup,
      logger: (msg) => {
        if (msg && typeof msg.progress === 'number') {
          onProgress?.({
            status: msg.status || 'processing',
            progress: msg.progress,
          });
        }
      },
    };
    return Promise.race([createWorker(models, 1, workerOptions), startupError]);
  }

  async ensureWorker(languages, { onProgress, jobId, signal } = {}) {
    const langs = normalizeLanguageSelection(languages);
    const langSpec = formatLanguageSpec(langs);

    const models = [];
    for (const code of langs) {
      if (this.modelCache) {
        const res = await this.modelCache.ensureModel(code, {
          signal,
          onProgress: (p) =>
            onProgress?.({
              status: `Downloading ${code} model`,
              progress: p.total ? p.loaded / p.total : 0,
            }),
        });
        if (!res.ok) {
          const stage =
            res.error && /SHA-256|gzip|size/i.test(res.error)
              ? 'integrity_validation'
              : 'model_retrieval';
          const err = new Error(res.error || `Failed to prepare ${code} language model.`);
          err.ocrStage = stage;
          throw err;
        }
        models.push({ code, data: res.bytes });
      }
      if (signal?.aborted || (jobId !== undefined && jobId !== this.activeJobId)) {
        const err = new Error('OCR job cancelled.');
        err.ocrStage = 'cancellation';
        throw err;
      }
    }

    if (this.worker && this.activeLangSpec === langSpec) {
      return this.worker;
    }

    await this.terminate();
    let created;
    try {
      created = await this._createTesseractWorker(langSpec, models, onProgress);
    } catch (err) {
      const wrapped = new Error(formatOcrWorkerError(err, 'worker_creation'));
      const msg = wrapped.message.toLowerCase();
      wrapped.ocrStage =
        msg.includes('wasm') || msg.includes('importscripts')
          ? 'wasm_initialization'
          : msg.includes('lang') || msg.includes('traineddata')
            ? 'language_initialization'
            : 'worker_creation';
      throw wrapped;
    }
    if (signal?.aborted || (jobId !== undefined && jobId !== this.activeJobId)) {
      if (created && typeof created.terminate === 'function') {
        await created.terminate().catch(() => {});
      }
      const err = new Error('OCR job cancelled.');
      err.ocrStage = 'cancellation';
      throw err;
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
    const abort = new AbortController();
    this.jobAbort = abort;
    const limitMs = Math.max(1000, Number(timeoutMs) || OCR_LIMITS.recognitionTimeoutMs);
    let currentStage = 'model_retrieval';
    const timerId = setTimeout(
      () => abort.abort(new Error(`OCR timed out after ${Math.round(limitMs / 1000)}s.`)),
      limitMs,
    );
    const interrupted = new Promise((_, reject) => {
      abort.signal.addEventListener('abort', () => reject(abort.signal.reason), {
        once: true,
      });
    });

    try {
      const worker = await Promise.race([
        this.ensureWorker(languages, { onProgress, jobId, signal: abort.signal }),
        interrupted,
      ]);
      if (jobId !== this.activeJobId) {
        return {
          ok: false,
          cancelled: true,
          stage: 'cancellation',
          error: 'OCR job cancelled.',
        };
      }

      currentStage = 'language_initialization';
      const psmCode = OCR_PSM_MODES[psm] || OCR_PSM_MODES.auto;
      if (typeof worker.setParameters === 'function') {
        await Promise.race([
          worker.setParameters({ tessedit_pageseg_mode: psmCode }),
          interrupted,
        ]);
      }

      currentStage = 'recognition';
      const recPromise = worker.recognize(
        imageInput,
        {},
        { text: true, blocks: true, hocr: false, tsv: false },
      );

      const raw = await Promise.race([recPromise, interrupted]);
      if (jobId !== this.activeJobId) {
        return {
          ok: false,
          cancelled: true,
          stage: 'cancellation',
          error: 'OCR job cancelled.',
        };
      }
      return { ok: true, raw };
    } catch (err) {
      if (jobId !== this.activeJobId) {
        return {
          ok: false,
          cancelled: true,
          stage: 'cancellation',
          error: 'OCR job cancelled.',
        };
      }
      await this.terminate();
      const stage = err?.ocrStage || currentStage;
      return {
        ok: false,
        stage,
        error: formatOcrWorkerError(err, stage),
      };
    } finally {
      clearTimeout(timerId);
      if (this.jobAbort === abort) {
        this.jobAbort = null;
        this.busy = false;
      }
    }
  }

  async cancel() {
    this.activeJobId++;
    this.jobAbort?.abort();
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
