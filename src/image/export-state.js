export const EXPORT_STATES = Object.freeze({
  IDLE: 'IDLE',
  PREPARING: 'PREPARING',
  READY: 'READY',
  DOWNLOAD_INITIATED: 'DOWNLOAD_INITIATED',
  FAILED: 'FAILED',
  CANCELLED: 'CANCELLED',
});

export class ImageExportController {
  constructor({
    createObjectURL = (blob) => URL.createObjectURL(blob),
    revokeObjectURL = (url) => URL.revokeObjectURL(url),
  } = {}) {
    this.createObjectURL = createObjectURL;
    this.revokeObjectURL = revokeObjectURL;
    this.state = EXPORT_STATES.IDLE;
    this.exportGeneration = 0;
    this.objectUrl = null;
    this.prepared = null;
    this.error = null;
    this.revokedUrls = [];
  }

  get isPreparing() {
    return this.state === EXPORT_STATES.PREPARING;
  }

  get isReady() {
    return (
      (this.state === EXPORT_STATES.READY ||
        this.state === EXPORT_STATES.DOWNLOAD_INITIATED) &&
      Boolean(this.objectUrl) &&
      Boolean(this.prepared)
    );
  }

  beginPrepare(session) {
    if (!session || !session.isLoaded) {
      throw new Error('No image document is loaded.');
    }
    if (this.state === EXPORT_STATES.PREPARING) {
      throw new Error('An image export is already being prepared.');
    }
    this.#revokeCurrentUrl();
    this.prepared = null;
    this.error = null;
    this.state = EXPORT_STATES.PREPARING;
    const exportGen = ++this.exportGeneration;
    return {
      exportGen,
      sessionGen: session.generation,
      historyCursor: session.history.cursor,
    };
  }

  completePrepare({ exportGen, sessionGen, historyCursor, session, result }) {
    if (
      exportGen !== this.exportGeneration ||
      this.state !== EXPORT_STATES.PREPARING ||
      !session ||
      !session.isLoaded ||
      sessionGen !== session.generation
    ) {
      return false;
    }
    this.#revokeCurrentUrl();
    this.objectUrl = this.createObjectURL(result.blob);
    this.prepared = {
      filename: result.filename,
      format: result.format,
      mime: result.mime,
      width: result.width,
      height: result.height,
      sizeBytes: result.blob.size,
      sessionGeneration: sessionGen,
      historyCursor,
    };
    this.error = null;
    this.state = EXPORT_STATES.READY;
    return true;
  }

  failPrepare({ exportGen, error }) {
    if (exportGen !== this.exportGeneration || this.state !== EXPORT_STATES.PREPARING) {
      return false;
    }
    this.#revokeCurrentUrl();
    this.prepared = null;
    this.error = error?.message || String(error || 'Image export failed.');
    this.state = EXPORT_STATES.FAILED;
    return true;
  }

  markDownloadInitiated(session) {
    if (!this.isReady || !session || !session.isLoaded) {
      return false;
    }
    if (
      this.prepared.sessionGeneration !== session.generation ||
      this.prepared.historyCursor !== session.history.cursor
    ) {
      return false;
    }
    session.markExported();
    this.state = EXPORT_STATES.DOWNLOAD_INITIATED;
    return true;
  }

  cancel() {
    this.exportGeneration++;
    this.#revokeCurrentUrl();
    this.prepared = null;
    this.error = null;
    this.state = EXPORT_STATES.CANCELLED;
  }

  invalidate() {
    this.exportGeneration++;
    this.#revokeCurrentUrl();
    this.prepared = null;
    this.error = null;
    this.state = EXPORT_STATES.IDLE;
  }

  #revokeCurrentUrl() {
    if (this.objectUrl) {
      this.revokeObjectURL(this.objectUrl);
      this.revokedUrls.push(this.objectUrl);
      this.objectUrl = null;
    }
  }
}
