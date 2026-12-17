import { AnnotationStore } from './annotations/store.js';
import { resolveAllCustomizationsForPages } from './customization/layout.js';
import { CustomizationStore, normalizeCustomizationSpec } from './customization/store.js';
import { ContentObjectStore } from './editor/objects.js';
import { FormStore } from './forms/store.js';
import { PdfRenderEngine } from './engine.js';
import { detectPageWhitespaceCrop } from './geometry/auto-crop.js';
import { buildSinglePageGeometryPdf } from './geometry/pdf-geometry-export.js';
import { DocumentHistory, HISTORY_LIMITS } from './history.js';
import {
  PDF_LIMITS,
  classifyDimensions,
  computeFitScale,
  normalizeRotation,
  parsePageRanges,
} from './limits.js';
import { PdfDocumentProcessor, PdfProcessorError } from './processor.js';
import { SignatureStore } from './signatures/store.js';
import { createZipArchive } from './zip-bundle.js';

export { computeFitScale };

export class PdfWorkspaceSession {
  #engine = new PdfRenderEngine();
  #processor = new PdfDocumentProcessor();
  #contentStore = new ContentObjectStore();
  #annotationStore = new AnnotationStore();
  #customizationStore = new CustomizationStore();
  #signatureStore = new SignatureStore();
  #formStore = new FormStore();
  #history;
  #generation = 0;
  #thumbBatchId = 0;
  #priorityThumbIds = new Set();
  #renderedThumbIds = new Set();
  #currentPage = 1;
  #zoomPercent = 100;
  #fitMode = 'page';
  #previewRotation = 0;
  #viewMode = 'viewer';
  #editMode = false;
  #annotateMode = false;
  #geometryMode = false;
  #customizeMode = false;
  #signMode = false;
  #activeTool = 'select';
  #annotationTool = 'select';
  #customizeTool = 'text-watermark';
  #signTool = 'fill';
  #formExportMode = 'interactive';
  #selectedObjectId = null;
  #selectedAnnotationId = null;
  #selectedCustomizationId = null;
  #selectedSignatureId = null;
  #selectedFieldId = null;
  #sessionDateString = new Date().toISOString().slice(0, 10);
  #annotationExportMode = 'native';
  #derivedRenderSources = new Map();
  #fileName = '';
  #fileSize = 0;
  #selectedIds = new Set();
  #selectionAnchorId = null;
  #thumbnailCanvases = new Map();
  #isMutating = false;
  #gestureStartSnapshot = null;

  constructor(historyLimits = HISTORY_LIMITS) {
    this.#history = new DocumentHistory(historyLimits);
  }

  get isLoaded() {
    return this.#processor.pageCount > 0 && this.#engine.isLoaded;
  }

  get generation() {
    return this.#generation;
  }

  get viewMode() {
    return this.#viewMode;
  }

  get editMode() {
    return this.#editMode;
  }

  get annotateMode() {
    return this.#annotateMode;
  }

  get geometryMode() {
    return this.#geometryMode;
  }

  get activeTool() {
    return this.#activeTool;
  }

  get annotationTool() {
    return this.#annotationTool;
  }

  get selectedObjectId() {
    return this.#selectedObjectId;
  }

  get selectedAnnotationId() {
    return this.#selectedAnnotationId;
  }

  get annotationExportMode() {
    return this.#annotationExportMode;
  }

  get contentStore() {
    return this.#contentStore;
  }

  get annotationStore() {
    return this.#annotationStore;
  }

  get currentPage() {
    return this.#currentPage;
  }

  get pageCount() {
    return this.#processor.pageCount;
  }

  get zoomPercent() {
    return this.#zoomPercent;
  }

  get fitMode() {
    return this.#fitMode;
  }

  get previewRotation() {
    return this.#previewRotation;
  }

  get hasUnsavedChanges() {
    if (!this.isLoaded) {
      return false;
    }
    return this.#history.isModifiedFromExportBaseline();
  }

  get canUndo() {
    return this.isLoaded && this.#history.canUndo;
  }

  get canRedo() {
    return this.isLoaded && this.#history.canRedo;
  }

  get selectedCount() {
    return this.#selectedIds.size;
  }

  getSelectedIds() {
    const pages = this.#processor.getPages();
    return pages.filter((page) => this.#selectedIds.has(page.id)).map((page) => page.id);
  }

  isPageSelected(pageId) {
    return this.#selectedIds.has(pageId);
  }

  getPages() {
    return this.#processor.getPages();
  }

  getCurrentPageDescriptor() {
    return this.#processor.getPageInfo(this.#currentPage);
  }

  getCurrentPageObjects() {
    const page = this.getCurrentPageDescriptor();
    return page ? this.#contentStore.getPageObjects(page.id) : [];
  }

  getCurrentPageAnnotations() {
    const page = this.getCurrentPageDescriptor();
    return page ? this.#annotationStore.getPageAnnotations(page.id) : [];
  }

  getAllAnnotationsWithPageNumbers() {
    const pages = this.#processor.getPages();
    const pageNumById = new Map(pages.map((p) => [p.id, p.pageNumber]));
    return this.#annotationStore.getAllAnnotations().map((ann) => ({
      ...ann,
      pageNumber: pageNumById.get(ann.pageId) || 1,
    }));
  }

  getSelectedAnnotation() {
    const page = this.getCurrentPageDescriptor();
    if (!page || !this.#selectedAnnotationId) {
      return null;
    }
    return this.#annotationStore.getAnnotation(page.id, this.#selectedAnnotationId);
  }

  getSelectedObject() {
    const page = this.getCurrentPageDescriptor();
    if (!page || !this.#selectedObjectId) {
      return null;
    }
    return this.#contentStore.getObject(page.id, this.#selectedObjectId);
  }

  getCurrentPagePermanentDelta() {
    return this.#processor.getPageDelta(this.#currentPage);
  }

  getCurrentPageEffectiveDelta() {
    return normalizeRotation(this.getCurrentPagePermanentDelta() + this.#previewRotation);
  }

  getHistoryState() {
    const memory = this.#history.getMemoryUsage(
      (id) => this.#processor.getSourceByteLength(id),
      (id) => this.#contentStore.getAssetByteLength(id),
    );
    return {
      canUndo: this.canUndo,
      canRedo: this.canRedo,
      currentIndex: this.#history.currentIndex,
      evictedCount: this.#history.evictedCount,
      entries: this.#history.getEntries(),
      memory,
      aggregateSourceBytes: this.#processor.getAggregateByteSize(),
      aggregateAssetBytes: this.#contentStore.getAggregateAssetBytes(),
    };
  }

  getSummary() {
    const pages = this.#processor.getPages();
    const dimSummary = classifyDimensions(pages);
    const currentInfo = this.#processor.getPageInfo(this.#currentPage);
    return {
      fileName: this.#fileName,
      fileSize: this.#fileSize,
      aggregateSize:
        this.#processor.getAggregateByteSize() +
        this.#contentStore.getAggregateAssetBytes(),
      pageCount: this.#processor.pageCount,
      currentPage: this.#currentPage,
      selectedCount: this.#selectedIds.size,
      viewMode: this.#viewMode,
      editMode: this.#editMode,
      activeTool: this.#activeTool,
      selectedObjectId: this.#selectedObjectId,
      objectCount: this.#contentStore.getTotalObjectCount(),
      zoomPercent: this.#zoomPercent,
      fitMode: this.#fitMode,
      previewRotation: this.#previewRotation,
      pagePermanentDelta: this.getCurrentPagePermanentDelta(),
      hasUnsavedChanges: this.hasUnsavedChanges,
      canUndo: this.canUndo,
      canRedo: this.canRedo,
      dimensionsLabel: dimSummary.label,
      mixedDimensions: dimSummary.mixed,
      currentPageInfo: currentInfo,
      metadata: this.#engine.metadata,
    };
  }

  getOriginalPrimaryBytes() {
    if (!this.isLoaded) return null;
    const primaryId = this.#processor.primarySourceId;
    if (!primaryId) return null;
    const raw = this.#processor.getSourceBytes(primaryId);
    return raw ? new Uint8Array(raw) : null;
  }

  getOcrSourceSummary() {
    if (!this.isLoaded) {
      return { loaded: false, hasEdits: false, editReasons: [], canUseOriginal: false };
    }
    const editReasons = [];
    if (this.hasUnsavedChanges) editReasons.push('unsaved document edits');
    if (this.#contentStore.getTotalObjectCount() > 0) editReasons.push('content objects');
    if (this.#annotationStore.getAllAnnotations().length > 0)
      editReasons.push('annotations');
    if (this.#customizationStore.getSnapshot().length > 0)
      editReasons.push('watermarks/headers/footers');
    if ((this.#signatureStore.getSnapshot()?.placements || []).length > 0) {
      editReasons.push('signatures');
    }
    if (this.#formStore.getSnapshot()?.fields?.length > 0) editReasons.push('form edits');
    const pages = this.#processor.getPages();
    const hasRotatedOrCropped = pages.some(
      (p) => (p.rotationDelta || 0) !== 0 || Boolean(p.cropBox),
    );
    if (hasRotatedOrCropped) editReasons.push('page rotation or cropping');
    const primaryId = this.#processor.primarySourceId;
    const hasMultiSourceOrReordered = pages.some(
      (p, idx) => p.sourceId !== primaryId || p.sourcePageIndex !== idx,
    );
    if (hasMultiSourceOrReordered)
      editReasons.push('reordered, inserted, or deleted pages');

    return {
      loaded: true,
      fileName: this.#fileName,
      pageCount: pages.length,
      currentPage: this.#currentPage,
      selectedPageNumbers: this.getPages()
        .filter((p) => this.#selectedIds.has(p.id))
        .map((p) => p.pageNumber),
      hasEdits: editReasons.length > 0,
      editReasons,
      hasMultiSourceOrReordered,
      canUseOriginal: Boolean(primaryId && !hasMultiSourceOrReordered),
    };
  }

  #captureSessionSnapshot() {
    const procSnapshot = this.#processor.getStateSnapshot();
    return {
      ...procSnapshot,
      selectedIds: this.getSelectedIds(),
      currentPage: this.#currentPage,
      contentObjects: this.#contentStore.getSnapshot(),
      selectedObjectId: this.#selectedObjectId,
      annotations: this.#annotationStore.getSnapshot(),
      selectedAnnotationId: this.#selectedAnnotationId,
      customizations: this.#customizationStore.getSnapshot(),
      selectedCustomizationId: this.#selectedCustomizationId,
      signatures: this.#signatureStore.getSnapshot(),
      selectedSignatureId: this.#selectedSignatureId,
      forms: this.#formStore.getSnapshot(),
      selectedFieldId: this.#selectedFieldId,
    };
  }

  #applySessionSnapshot(snapshot) {
    this.#engine.cancelAllRenders();
    this.#processor.restoreStateSnapshot(snapshot);
    this.#contentStore.restoreSnapshot(snapshot.contentObjects || []);
    this.#annotationStore.restoreSnapshot(snapshot.annotations || []);
    this.#customizationStore.restoreSnapshot(snapshot.customizations || []);
    this.#signatureStore.restoreSnapshot(snapshot.signatures || {});
    this.#formStore.restoreSnapshot(snapshot.forms || {});
    const validIds = new Set(this.#processor.getPages().map((p) => p.id));
    this.#selectedIds = new Set(
      (snapshot.selectedIds || []).filter((id) => validIds.has(id)),
    );
    this.#selectionAnchorId =
      this.#selectedIds.size > 0 ? [...this.#selectedIds][0] : null;
    this.#currentPage = Math.max(1, Math.min(this.pageCount, snapshot.currentPage || 1));
    const curPage = this.getCurrentPageDescriptor();
    const objExists =
      curPage &&
      snapshot.selectedObjectId &&
      this.#contentStore.getObject(curPage.id, snapshot.selectedObjectId);
    this.#selectedObjectId = objExists ? snapshot.selectedObjectId : null;
    const annExists =
      curPage &&
      snapshot.selectedAnnotationId &&
      this.#annotationStore.getAnnotation(curPage.id, snapshot.selectedAnnotationId);
    this.#selectedAnnotationId = annExists ? snapshot.selectedAnnotationId : null;
    const custExists =
      snapshot.selectedCustomizationId &&
      this.#customizationStore.getById(snapshot.selectedCustomizationId);
    this.#selectedCustomizationId = custExists ? snapshot.selectedCustomizationId : null;
    const sigExists =
      curPage &&
      snapshot.selectedSignatureId &&
      this.#signatureStore.getPlacement(curPage.id, snapshot.selectedSignatureId);
    this.#selectedSignatureId = sigExists ? snapshot.selectedSignatureId : null;
    const fieldExists =
      snapshot.selectedFieldId && this.#formStore.getField(snapshot.selectedFieldId);
    this.#selectedFieldId = fieldExists ? snapshot.selectedFieldId : null;
  }

  async #pruneUnreferencedResources() {
    const referencedSources = this.#history.getReferencedSourceIds();
    for (const id of this.#processor.getActiveSourceIds()) {
      referencedSources.add(id);
    }
    this.#processor.retainSources(referencedSources);
    const engineAllowed = new Set(referencedSources);
    if (this.#processor.primarySourceId) {
      engineAllowed.add(this.#processor.primarySourceId);
    }
    for (const id of this.#derivedRenderSources.values()) {
      engineAllowed.add(id);
    }
    await this.#engine.releaseUnusedSources(engineAllowed);

    const referencedAssets = this.#history.getReferencedAssetIds();
    for (const id of this.#contentStore.getActiveAssetIds()) {
      referencedAssets.add(id);
    }
    for (const id of this.#customizationStore.getReferencedAssetIds()) {
      referencedAssets.add(id);
    }
    for (const id of this.#signatureStore.getActiveAssetIds()) {
      referencedAssets.add(id);
    }
    this.#contentStore.retainAssets(referencedAssets);
  }

  #syncAfterPageMutation() {
    this.#engine.cancelAllRenders();
    const validIds = new Set(this.#processor.getPages().map((p) => p.id));
    for (const id of [...this.#selectedIds]) {
      if (!validIds.has(id)) {
        this.#selectedIds.delete(id);
      }
    }
    if (this.#selectionAnchorId && !validIds.has(this.#selectionAnchorId)) {
      this.#selectionAnchorId = null;
    }
    this.#currentPage = Math.max(1, Math.min(this.pageCount, this.#currentPage));
    const curPage = this.getCurrentPageDescriptor();
    if (
      !curPage ||
      !this.#selectedObjectId ||
      !this.#contentStore.getObject(curPage.id, this.#selectedObjectId)
    ) {
      this.#selectedObjectId = null;
    }
  }

  #runSyncMutation(label, mutator) {
    if (!this.isLoaded) {
      throw new PdfProcessorError('not_loaded', 'No PDF document is loaded.');
    }
    if (this.#isMutating) {
      throw new PdfProcessorError('busy', 'Another operation is in progress.');
    }
    this.#isMutating = true;
    const prevSnapshot = this.#captureSessionSnapshot();
    try {
      const result = mutator();
      this.#syncAfterPageMutation();
      this.#history.record(
        this.#captureSessionSnapshot(),
        label,
        (id) => this.#processor.getSourceByteLength(id),
        (id) => this.#contentStore.getAssetByteLength(id),
      );
      this.#pruneUnreferencedResources().catch(() => {});
      return result;
    } catch (error) {
      this.#applySessionSnapshot(prevSnapshot);
      throw error;
    } finally {
      this.#isMutating = false;
    }
  }

  async #runAsyncMutation(label, asyncMutator) {
    if (!this.isLoaded) {
      throw new PdfProcessorError('not_loaded', 'No PDF document is loaded.');
    }
    if (this.#isMutating) {
      throw new PdfProcessorError('busy', 'Another operation is in progress.');
    }
    this.#isMutating = true;
    const prevSnapshot = this.#captureSessionSnapshot();
    try {
      const result = await asyncMutator();
      this.#syncAfterPageMutation();
      this.#history.record(
        this.#captureSessionSnapshot(),
        label,
        (id) => this.#processor.getSourceByteLength(id),
        (id) => this.#contentStore.getAssetByteLength(id),
      );
      await this.#pruneUnreferencedResources();
      return result;
    } catch (error) {
      this.#applySessionSnapshot(prevSnapshot);
      await this.#pruneUnreferencedResources();
      throw error;
    } finally {
      this.#isMutating = false;
    }
  }

  async open(bytes, { fileName, fileSize, onProgress, limits = PDF_LIMITS } = {}) {
    const token = ++this.#generation;
    await this.close({ bumpGeneration: false });

    const copiedBytes =
      bytes instanceof Uint8Array ? new Uint8Array(bytes) : new Uint8Array(bytes || 0);

    const loadInfo = await this.#processor.load(
      copiedBytes,
      limits,
      fileName || 'document.pdf',
    );
    if (token !== this.#generation) {
      this.#processor.destroy();
      return null;
    }
    this.#formStore.loadImported(loadInfo.formReport);

    try {
      await this.#engine.registerSource(this.#processor.primarySourceId, copiedBytes, {
        onProgress,
        limits,
        isPrimary: true,
      });
    } catch (error) {
      this.#processor.destroy();
      throw error;
    }

    if (token !== this.#generation) {
      await this.#engine.destroy();
      this.#processor.destroy();
      return null;
    }

    this.#fileName = fileName || 'document.pdf';
    this.#fileSize = fileSize ?? copiedBytes.byteLength;
    this.#currentPage = 1;
    this.#zoomPercent = 100;
    this.#fitMode = 'page';
    this.#previewRotation = 0;
    this.#viewMode = 'viewer';
    this.#editMode = false;
    this.#activeTool = 'select';
    this.#selectedObjectId = null;
    this.#selectedIds.clear();
    this.#selectionAnchorId = null;

    this.#history.initialize(this.#captureSessionSnapshot(), `Opened ${this.#fileName}`);

    return this.getSummary();
  }

  setViewMode(mode) {
    if (mode === 'viewer' || mode === 'organizer') {
      this.#viewMode = mode;
      if (mode === 'organizer') {
        this.#editMode = false;
        this.#annotateMode = false;
        this.#geometryMode = false;
        this.#customizeMode = false;
        this.#signMode = false;
      }
    }
    return this.#viewMode;
  }

  setEditMode(enabled) {
    this.#editMode = Boolean(enabled);
    if (this.#editMode) {
      this.#viewMode = 'viewer';
      this.#annotateMode = false;
      this.#geometryMode = false;
      this.#customizeMode = false;
      this.#signMode = false;
      this.#selectedAnnotationId = null;
    } else {
      this.#activeTool = 'select';
      this.#selectedObjectId = null;
    }
    return this.#editMode;
  }

  setAnnotateMode(enabled) {
    this.#annotateMode = Boolean(enabled);
    if (this.#annotateMode) {
      this.#viewMode = 'viewer';
      this.#editMode = false;
      this.#geometryMode = false;
      this.#customizeMode = false;
      this.#signMode = false;
      this.#selectedObjectId = null;
    } else {
      this.#annotationTool = 'select';
      this.#selectedAnnotationId = null;
    }
    return this.#annotateMode;
  }

  setGeometryMode(enabled) {
    this.#geometryMode = Boolean(enabled);
    if (this.#geometryMode) {
      this.#viewMode = 'viewer';
      this.#editMode = false;
      this.#annotateMode = false;
      this.#customizeMode = false;
      this.#signMode = false;
      this.#selectedObjectId = null;
      this.#selectedAnnotationId = null;
    }
    return this.#geometryMode;
  }

  get customizeMode() {
    return this.#customizeMode;
  }

  get customizeTool() {
    return this.#customizeTool;
  }

  get selectedCustomizationId() {
    return this.#selectedCustomizationId;
  }

  setCustomizeMode(enabled) {
    this.#customizeMode = Boolean(enabled);
    if (this.#customizeMode) {
      this.#viewMode = 'viewer';
      this.#editMode = false;
      this.#annotateMode = false;
      this.#geometryMode = false;
      this.#signMode = false;
      this.#selectedObjectId = null;
      this.#selectedAnnotationId = null;
    }
    return this.#customizeMode;
  }

  get signMode() {
    return this.#signMode;
  }

  get signTool() {
    return this.#signTool;
  }

  get formExportMode() {
    return this.#formExportMode;
  }

  get selectedSignatureId() {
    return this.#selectedSignatureId;
  }

  get selectedFieldId() {
    return this.#selectedFieldId;
  }

  setSignMode(enabled) {
    this.#signMode = Boolean(enabled);
    if (this.#signMode) {
      this.#viewMode = 'viewer';
      this.#editMode = false;
      this.#annotateMode = false;
      this.#geometryMode = false;
      this.#customizeMode = false;
      this.#selectedObjectId = null;
      this.#selectedAnnotationId = null;
    } else {
      this.#selectedSignatureId = null;
      this.#selectedFieldId = null;
    }
    return this.#signMode;
  }

  setSignTool(tool) {
    this.#signTool = tool || 'fill';
    return this.#signTool;
  }

  setFormExportMode(mode) {
    this.#formExportMode = mode === 'flatten' ? 'flatten' : 'interactive';
    return this.#formExportMode;
  }

  selectSignature(id) {
    this.#selectedSignatureId = id || null;
    if (id) {
      this.#selectedFieldId = null;
    }
    return this.#selectedSignatureId;
  }

  selectField(id) {
    this.#selectedFieldId = id || null;
    if (id) {
      this.#selectedSignatureId = null;
    }
    return this.#selectedFieldId;
  }

  setCustomizeTool(tool) {
    this.#customizeTool = tool || 'text-watermark';
    return this.#customizeTool;
  }

  selectCustomization(id) {
    this.#selectedCustomizationId = id || null;
    return this.#selectedCustomizationId;
  }

  setAnnotationTool(tool) {
    this.#annotationTool = tool || 'select';
    return this.#annotationTool;
  }

  setAnnotationExportMode(mode) {
    if (mode === 'native' || mode === 'flatten') {
      this.#annotationExportMode = mode;
    }
    return this.#annotationExportMode;
  }

  selectAnnotation(annotationId) {
    const page = this.getCurrentPageDescriptor();
    if (!page || !annotationId) {
      this.#selectedAnnotationId = null;
      return null;
    }
    const found = this.#annotationStore.getAnnotation(page.id, annotationId);
    this.#selectedAnnotationId = found ? found.id : null;
    return found;
  }

  setActiveTool(tool) {
    this.#activeTool = tool || 'select';
    return this.#activeTool;
  }

  selectObject(objectId) {
    const page = this.getCurrentPageDescriptor();
    if (!page || !objectId) {
      this.#selectedObjectId = null;
      return null;
    }
    const found = this.#contentStore.getObject(page.id, objectId);
    this.#selectedObjectId = found ? found.id : null;
    return found;
  }

  setPage(pageNumber) {
    if (!this.isLoaded) {
      return this.#currentPage;
    }
    const clamped = Math.max(1, Math.min(this.pageCount, Math.trunc(pageNumber)));
    if (clamped !== this.#currentPage) {
      this.#currentPage = clamped;
      this.#selectedObjectId = null;
    }
    return this.#currentPage;
  }

  setCustomZoom(percent, limits = PDF_LIMITS) {
    this.#fitMode = 'custom';
    this.#zoomPercent = Math.max(
      limits.minZoomPercent,
      Math.min(limits.maxZoomPercent, Math.round(percent)),
    );
    return this.#zoomPercent;
  }

  setFitMode(mode) {
    if (mode === 'width' || mode === 'page' || mode === 'custom') {
      this.#fitMode = mode;
    }
    return this.#fitMode;
  }

  rotatePreview(deltaDegrees = 90) {
    this.#previewRotation = normalizeRotation(this.#previewRotation + deltaDegrees);
    return this.#previewRotation;
  }

  rotateCurrentPagePermanently(deltaDegrees = 90) {
    const pageNum = this.#currentPage;
    return this.#runSyncMutation(`Rotate page ${pageNum} by ${deltaDegrees}°`, () =>
      this.#processor.rotatePage(pageNum, deltaDegrees),
    );
  }

  selectSingle(pageId) {
    this.#selectedIds.clear();
    if (this.#processor.getPageById(pageId)) {
      this.#selectedIds.add(pageId);
      this.#selectionAnchorId = pageId;
    }
  }

  toggleSelect(pageId, selected) {
    if (!this.#processor.getPageById(pageId)) {
      return;
    }
    const shouldSelect =
      typeof selected === 'boolean' ? selected : !this.#selectedIds.has(pageId);
    if (shouldSelect) {
      this.#selectedIds.add(pageId);
      this.#selectionAnchorId = pageId;
    } else {
      this.#selectedIds.delete(pageId);
    }
  }

  selectRangeTo(pageId) {
    const pages = this.#processor.getPages();
    const targetIdx = pages.findIndex((item) => item.id === pageId);
    if (targetIdx === -1) {
      return;
    }
    const anchorIdx = this.#selectionAnchorId
      ? pages.findIndex((item) => item.id === this.#selectionAnchorId)
      : -1;
    if (anchorIdx === -1) {
      this.selectSingle(pageId);
      return;
    }
    const start = Math.min(anchorIdx, targetIdx);
    const end = Math.max(anchorIdx, targetIdx);
    for (let idx = start; idx <= end; idx++) {
      this.#selectedIds.add(pages[idx].id);
    }
  }

  selectAll() {
    const pages = this.#processor.getPages();
    this.#selectedIds = new Set(pages.map((page) => page.id));
    if (pages.length) {
      this.#selectionAnchorId = pages[0].id;
    }
  }

  deselectAll() {
    this.#selectedIds.clear();
    this.#selectionAnchorId = null;
  }

  reorderPage(pageId, targetIndex) {
    return this.#runSyncMutation('Reorder page', () =>
      this.#processor.reorderPage(pageId, targetIndex),
    );
  }

  movePageByOffset(pageId, offset) {
    return this.#runSyncMutation('Reorder page', () =>
      this.#processor.movePageByOffset(pageId, offset),
    );
  }

  reversePages() {
    return this.#runSyncMutation('Reverse page order', () =>
      this.#processor.reversePages(),
    );
  }

  rotateSelectedPages(deltaDegrees) {
    const ids = this.getSelectedIds();
    if (!ids.length) {
      return [];
    }
    return this.#runSyncMutation(
      `Rotate ${ids.length} ${ids.length === 1 ? 'page' : 'pages'} by ${deltaDegrees}°`,
      () => this.#processor.rotatePages(ids, deltaDegrees),
    );
  }

  deleteSelectedPages() {
    const ids = this.getSelectedIds();
    if (!ids.length) {
      return this.#processor.getPages();
    }
    return this.#runSyncMutation(
      `Delete ${ids.length} ${ids.length === 1 ? 'page' : 'pages'}`,
      () => {
        const remaining = this.#processor.deletePages(ids);
        for (const id of ids) {
          this.#contentStore.removePageObjects(id);
          this.#annotationStore.removePageAnnotations(id);
          this.#signatureStore.removePagePlacements(id);
          this.#formStore.removePageWidgets(id);
        }
        this.#customizationStore.syncRemovedPages(ids);
        return remaining;
      },
    );
  }

  duplicateSelectedPages() {
    const ids = this.getSelectedIds();
    if (!ids.length) {
      return [];
    }
    return this.#runSyncMutation(
      `Duplicate ${ids.length} ${ids.length === 1 ? 'page' : 'pages'}`,
      () => {
        const createdIds = this.#processor.duplicatePages(ids);
        ids.forEach((sourceId, idx) => {
          const newId = createdIds[idx];
          if (newId) {
            this.#contentStore.duplicatePageObjects(sourceId, newId);
            this.#annotationStore.duplicatePageAnnotations(sourceId, newId);
            this.#signatureStore.duplicatePagePlacements(sourceId, newId);
            this.#formStore.duplicatePageWidgets(sourceId, newId);
            this.#customizationStore.syncDuplicatedPage(sourceId, newId);
          }
        });
        return createdIds;
      },
    );
  }

  insertBlankPage(options) {
    return this.#runSyncMutation('Insert blank page', () =>
      this.#processor.insertBlankPage(options),
    );
  }

  async validateExternalPdf(bytes, name) {
    return this.#processor.validateExternalPdf(bytes, name);
  }

  async insertPdfPages(bytes, options) {
    const labelName = options?.name || 'PDF';
    return this.#runAsyncMutation(`Insert pages from ${labelName}`, async () => {
      const result = await this.#processor.insertPdfPages(bytes, options);
      await this.#engine.registerSource(result.sourceId, result.bytes);
      return result;
    });
  }

  async mergeDocuments(entries) {
    return this.#runAsyncMutation('Merge PDFs', async () => {
      const result = await this.#processor.mergeDocuments(entries);
      for (const added of result.addedSources) {
        await this.#engine.registerSource(added.sourceId, added.bytes);
      }
      return result;
    });
  }

  // Content Object Operations (Phase 03A)
  registerImageAsset(info) {
    return this.#contentStore.registerImageAsset(info);
  }

  addContentObject(spec, label) {
    const page = this.getCurrentPageDescriptor();
    if (!page) {
      throw new PdfProcessorError('not_loaded', 'No active page.');
    }
    const opLabel = label || `Add ${spec.type}`;
    return this.#runSyncMutation(opLabel, () => {
      const created = this.#contentStore.createObject(page.id, spec);
      this.#selectedObjectId = created.id;
      this.#activeTool = 'select';
      return created;
    });
  }

  updateContentObject(objectId, patch, label = 'Update object') {
    const page = this.getCurrentPageDescriptor();
    if (!page) {
      return null;
    }
    return this.#runSyncMutation(label, () =>
      this.#contentStore.updateObject(page.id, objectId, patch),
    );
  }

  previewContentObjectPatch(objectId, patch) {
    const page = this.getCurrentPageDescriptor();
    if (!page) {
      return null;
    }
    if (!this.#gestureStartSnapshot) {
      this.#gestureStartSnapshot = this.#captureSessionSnapshot();
    }
    return this.#contentStore.updateObject(page.id, objectId, patch);
  }

  commitContentGesture(label, objectId, patch) {
    const startSnapshot = this.#gestureStartSnapshot;
    this.#gestureStartSnapshot = null;
    if (startSnapshot) {
      this.#applySessionSnapshot(startSnapshot);
    }
    return this.updateContentObject(objectId, patch, label);
  }

  deleteSelectedObject() {
    const page = this.getCurrentPageDescriptor();
    if (!page || !this.#selectedObjectId) {
      return 0;
    }
    const targetId = this.#selectedObjectId;
    return this.#runSyncMutation('Delete object', () => {
      const removed = this.#contentStore.deleteObjects(page.id, [targetId]);
      this.#selectedObjectId = null;
      return removed;
    });
  }

  duplicateSelectedObject() {
    const page = this.getCurrentPageDescriptor();
    if (!page || !this.#selectedObjectId) {
      return null;
    }
    const targetId = this.#selectedObjectId;
    return this.#runSyncMutation('Duplicate object', () => {
      const [created] = this.#contentStore.duplicateObjects(page.id, [targetId]);
      if (created) {
        this.#selectedObjectId = created.id;
      }
      return created || null;
    });
  }

  reorderObjectLayer(objectId, direction) {
    const page = this.getCurrentPageDescriptor();
    if (!page) {
      return [];
    }
    return this.#runSyncMutation(`Layer ${direction}`, () =>
      this.#contentStore.reorderLayer(page.id, objectId, direction),
    );
  }

  alignSelectedObject(alignment) {
    const page = this.getCurrentPageDescriptor();
    if (!page || !this.#selectedObjectId) {
      return false;
    }
    const targetId = this.#selectedObjectId;
    return this.#runSyncMutation(`Align ${alignment}`, () =>
      this.#contentStore.alignObjects(page.id, [targetId], alignment, {
        pageWidth: page.width,
        pageHeight: page.height,
      }),
    );
  }

  // Annotation Operations (Phase 03B)
  addAnnotation(spec, label) {
    const page = this.getCurrentPageDescriptor();
    if (!page) {
      throw new PdfProcessorError('not_loaded', 'No active page.');
    }
    const opLabel = label || `Add ${spec.type} annotation`;
    return this.#runSyncMutation(opLabel, () => {
      const created = this.#annotationStore.createAnnotation(page.id, spec);
      this.#selectedAnnotationId = created.id;
      return created;
    });
  }

  updateAnnotation(annotationId, patch, label = 'Update annotation') {
    const page = this.getCurrentPageDescriptor();
    if (!page) {
      return null;
    }
    return this.#runSyncMutation(label, () =>
      this.#annotationStore.updateAnnotation(page.id, annotationId, patch),
    );
  }

  deleteAnnotationById(pageId, annotationId) {
    return this.#runSyncMutation('Delete annotation', () => {
      const removed = this.#annotationStore.deleteAnnotations(pageId, [annotationId]);
      if (this.#selectedAnnotationId === annotationId) {
        this.#selectedAnnotationId = null;
      }
      return removed;
    });
  }

  deleteSelectedAnnotation() {
    const page = this.getCurrentPageDescriptor();
    if (!page || !this.#selectedAnnotationId) {
      return 0;
    }
    const targetId = this.#selectedAnnotationId;
    return this.deleteAnnotationById(page.id, targetId);
  }

  eraseStrokeAt(pdfPoint, tolerancePt = 8) {
    const page = this.getCurrentPageDescriptor();
    if (!page) {
      return null;
    }
    // Check first without mutating to avoid no-op history entries when clicking empty space.
    const existing = this.#annotationStore.getPageAnnotations(page.id);
    if (!existing.length) {
      return null;
    }
    let erased = null;
    this.#runSyncMutation('Erase stroke', () => {
      erased = this.#annotationStore.eraseStrokeAt(page.id, pdfPoint, tolerancePt);
      if (erased && this.#selectedAnnotationId === erased.id) {
        this.#selectedAnnotationId = null;
      }
      return erased;
    });
    return erased;
  }

  // Geometry Operations (Phase 03C)
  getTargetPageIdsForScope(scope = 'current', customRangeText = '') {
    const pages = this.#processor.getPages();
    if (scope === 'current') {
      const cur = this.getCurrentPageDescriptor();
      return cur ? [cur.id] : [];
    }
    if (scope === 'selected') {
      const selected = this.getSelectedIds();
      if (selected.length > 0) {
        return selected;
      }
      const cur = this.getCurrentPageDescriptor();
      return cur ? [cur.id] : [];
    }
    if (scope === 'all') {
      return pages.map((p) => p.id);
    }
    if (scope === 'range') {
      const groups = parsePageRanges(customRangeText, pages.length);
      const idSet = new Set();
      for (const g of groups) {
        for (const idx of g.indices) {
          idSet.add(pages[idx].id);
        }
      }
      return pages.filter((p) => idSet.has(p.id)).map((p) => p.id);
    }
    return [];
  }

  applyCrop({ pageIds, cropBox, proportional = false }) {
    const targetIds =
      Array.isArray(pageIds) && pageIds.length > 0
        ? pageIds
        : this.getTargetPageIdsForScope('current');
    const curPage = this.getCurrentPageDescriptor();
    const refBox = curPage?.cropBox || curPage?.mediaBox;

    const specs = targetIds.map((pageId) => {
      const page = this.#processor.getPageById(pageId);
      if (!page) {
        throw new PdfProcessorError('invalid_page', 'Target page not found.');
      }
      if (!proportional || !refBox || pageId === curPage?.id) {
        return { pageId, cropBox };
      }
      const rx = (cropBox.x - refBox.x) / Math.max(1, refBox.width);
      const ry = (cropBox.y - refBox.y) / Math.max(1, refBox.height);
      const rw = cropBox.width / Math.max(1, refBox.width);
      const rh = cropBox.height / Math.max(1, refBox.height);
      const pBox = page.cropBox || page.mediaBox;
      return {
        pageId,
        cropBox: {
          x: pBox.x + rx * pBox.width,
          y: pBox.y + ry * pBox.height,
          width: rw * pBox.width,
          height: rh * pBox.height,
        },
      };
    });

    const label = specs.length === 1 ? 'Crop page' : `Crop ${specs.length} pages`;
    return this.#runSyncMutation(label, () => this.#processor.cropPages(specs));
  }

  applyResize({
    pageIds,
    targetWidth,
    targetHeight,
    scalingMode = 'fit',
    alignment = 'center',
  }) {
    const targetIds =
      Array.isArray(pageIds) && pageIds.length > 0
        ? pageIds
        : this.getTargetPageIdsForScope('current');
    const specs = targetIds.map((pageId) => ({
      pageId,
      targetWidth,
      targetHeight,
      scalingMode,
      alignment,
    }));
    const label = specs.length === 1 ? 'Resize page' : `Resize ${specs.length} pages`;
    return this.#runSyncMutation(label, () => {
      const applied = this.#processor.resizePages(specs);
      for (const item of applied) {
        this.#contentStore.transformPageObjects(item.pageId, item.transform);
        this.#annotationStore.transformPageAnnotations(item.pageId, item.transform);
        this.#signatureStore.transformPagePlacements(item.pageId, item.transform);
        this.#formStore.transformPageWidgets(item.pageId, item.transform);
      }
      return applied;
    });
  }

  resetGeometry(pageIds) {
    const targetIds =
      Array.isArray(pageIds) && pageIds.length > 0
        ? pageIds
        : this.getTargetPageIdsForScope('current');
    return this.#runSyncMutation('Reset page geometry', () =>
      this.#processor.resetPageGeometry(targetIds),
    );
  }

  async detectAutoCrop({ tolerance, paddingPt } = {}) {
    const descriptor = this.getCurrentPageDescriptor();
    if (!descriptor) {
      return { isBlank: true, cropBox: null };
    }
    const renderDesc = await this.#resolveRenderDescriptor(descriptor);
    const boundsBox = descriptor.mediaBox;
    return detectPageWhitespaceCrop({
      engine: this.#engine,
      descriptor: renderDesc,
      boundsBox,
      contentObjects: this.#contentStore.getPageObjects(descriptor.id),
      annotations: this.#annotationStore.getPageAnnotations(descriptor.id),
      tolerance,
      paddingPt,
    });
  }

  async #resolveRenderDescriptor(descriptor) {
    if (!descriptor || !descriptor.geometry) {
      return descriptor;
    }
    const cacheKey = `${descriptor.id}:${descriptor.rotationDelta}:${JSON.stringify(descriptor.geometry)}`;
    let derivedId = this.#derivedRenderSources.get(cacheKey);
    if (!derivedId) {
      const sourceBytes =
        descriptor.kind === 'source'
          ? this.#processor.getSourceBytes(descriptor.sourceId)
          : null;
      const singlePageBytes = await buildSinglePageGeometryPdf(descriptor, sourceBytes);
      derivedId = `derived-${cacheKey}`;
      await this.#engine.registerSource(derivedId, singlePageBytes);
      this.#derivedRenderSources.set(cacheKey, derivedId);
    }
    return {
      ...descriptor,
      kind: 'source',
      sourceId: derivedId,
      sourcePageIndex: 0,
      rotationDelta: 0,
    };
  }

  resetToOriginal() {
    return this.#runSyncMutation('Reset to original document', () => {
      const originalSnapshot = this.#processor.getOriginalStateSnapshot();
      this.#processor.restoreStateSnapshot(originalSnapshot);
      this.#contentStore.restoreSnapshot([]);
      this.#annotationStore.restoreSnapshot([]);
      this.#customizationStore.restoreSnapshot([]);
      this.#signatureStore.restoreSnapshot({ definitions: [], placements: [] });
      this.#formStore.restoreSnapshot({
        hasXFA: false,
        signatureFields: [],
        unsupportedFields: [],
        fields: [],
      });
      this.#selectedIds.clear();
      this.#selectionAnchorId = null;
      this.#selectedObjectId = null;
      this.#selectedAnnotationId = null;
      this.#selectedCustomizationId = null;
      this.#selectedSignatureId = null;
      this.#selectedFieldId = null;
      this.#currentPage = 1;
      return this.#processor.getPages();
    });
  }

  // Customization Operations (Phase 04A)
  #getCustomizationContext() {
    return {
      currentPageId: this.getCurrentPageDescriptor()?.id || null,
      selectedIds: this.getSelectedIds(),
      filename: this.#fileName || 'document.pdf',
      dateString: this.#sessionDateString,
      contentStore: this.#contentStore,
    };
  }

  getCustomizations() {
    return this.#customizationStore.getAll();
  }

  getCustomization(id) {
    return this.#customizationStore.getById(id);
  }

  registerWatermarkImageAsset(asset) {
    return this.#contentStore.registerImageAsset(asset);
  }

  getWatermarkImageAsset(assetId) {
    return this.#contentStore.getAsset(assetId);
  }

  getCustomizationPlacementsForCurrentPage(previewCandidate = null) {
    const cur = this.getCurrentPageDescriptor();
    if (!cur) {
      return [];
    }
    const list = this.#customizationStore.getAll();
    if (previewCandidate) {
      const idx = list.findIndex((c) => c.id === previewCandidate.id);
      if (idx >= 0) {
        list[idx] = previewCandidate;
      } else {
        list.push(previewCandidate);
      }
    }
    const map = resolveAllCustomizationsForPages(
      list,
      this.#processor.getPages(),
      this.#getCustomizationContext(),
    );
    return map.get(cur.id) || [];
  }

  createCustomization(spec) {
    const pages = this.#processor.getPages();
    const cur = this.getCurrentPageDescriptor();
    const trackedPageIds =
      spec.scope === 'current'
        ? cur
          ? [cur.id]
          : []
        : spec.scope === 'selected'
          ? this.getSelectedIds()
          : spec.trackedPageIds || [];
    const candidate = normalizeCustomizationSpec({
      ...spec,
      trackedPageIds,
      dateString: this.#sessionDateString,
    });
    // Validate layout & page scope atomically before committing.
    resolveAllCustomizationsForPages(
      [...this.#customizationStore.getAll(), candidate],
      pages,
      this.#getCustomizationContext(),
    );
    return this.#runSyncMutation(`Add ${candidate.name}`, () => {
      const created = this.#customizationStore.createCustomization(candidate);
      this.#selectedCustomizationId = created.id;
      return created;
    });
  }

  updateCustomization(id, patch) {
    const existing = this.#customizationStore.getById(id);
    if (!existing) {
      return null;
    }
    const pages = this.#processor.getPages();
    const cur = this.getCurrentPageDescriptor();
    let trackedPageIds = patch.trackedPageIds ?? existing.trackedPageIds;
    if (patch.scope && patch.scope !== existing.scope) {
      trackedPageIds =
        patch.scope === 'current'
          ? cur
            ? [cur.id]
            : []
          : patch.scope === 'selected'
            ? this.getSelectedIds()
            : [];
    }
    const candidate = normalizeCustomizationSpec(
      { ...existing, ...patch, trackedPageIds },
      id,
    );
    const simulated = this.#customizationStore
      .getAll()
      .map((item) => (item.id === id ? candidate : item));
    resolveAllCustomizationsForPages(simulated, pages, this.#getCustomizationContext());
    return this.#runSyncMutation(`Update ${candidate.name}`, () =>
      this.#customizationStore.updateCustomization(id, candidate),
    );
  }

  duplicateCustomization(id) {
    const existing = this.#customizationStore.getById(id);
    if (!existing) {
      return null;
    }
    return this.#runSyncMutation(`Duplicate ${existing.name}`, () => {
      const copy = this.#customizationStore.duplicateCustomization(id);
      this.#selectedCustomizationId = copy.id;
      return copy;
    });
  }

  removeCustomization(id) {
    const existing = this.#customizationStore.getById(id);
    if (!existing) {
      return false;
    }
    return this.#runSyncMutation(`Remove ${existing.name}`, () => {
      const removed = this.#customizationStore.removeCustomization(id);
      if (this.#selectedCustomizationId === id) {
        this.#selectedCustomizationId = null;
      }
      return removed;
    });
  }

  reorderCustomization(id, direction) {
    const existing = this.#customizationStore.getById(id);
    if (!existing) {
      return false;
    }
    return this.#runSyncMutation(`Reorder ${existing.name}`, () =>
      this.#customizationStore.reorderCustomization(id, direction),
    );
  }

  async undo() {
    if (!this.canUndo || this.#isMutating) {
      return null;
    }
    const snapshot = this.#history.undo();
    if (!snapshot) {
      return null;
    }
    this.#applySessionSnapshot(snapshot);
    await this.#pruneUnreferencedResources();
    return this.#history.getCurrentEntry();
  }

  async redo() {
    if (!this.canRedo || this.#isMutating) {
      return null;
    }
    const snapshot = this.#history.redo();
    if (!snapshot) {
      return null;
    }
    this.#applySessionSnapshot(snapshot);
    await this.#pruneUnreferencedResources();
    return this.#history.getCurrentEntry();
  }

  async restoreHistoryAt(index) {
    if (!this.isLoaded || this.#isMutating) {
      return null;
    }
    const snapshot = this.#history.restoreAt(index);
    if (!snapshot) {
      return null;
    }
    this.#applySessionSnapshot(snapshot);
    await this.#pruneUnreferencedResources();
    return this.#history.getCurrentEntry();
  }

  markExported() {
    if (this.isLoaded) {
      this.#history.markExported();
    }
  }

  // Signature & Form Operations (Phase 04B)
  get hasXFA() {
    return this.#formStore.hasXFA;
  }

  get hasSignedSignatures() {
    return this.#formStore.hasSignedSignatures;
  }

  get signatureFields() {
    return this.#formStore.signatureFields;
  }

  get unsupportedFormFields() {
    return this.#formStore.unsupportedFields;
  }

  getSignatureDefinitions() {
    return this.#signatureStore.getDefinitions();
  }

  createSignatureDefinition(spec) {
    return this.#runSyncMutation(`Create ${spec.category || 'signature'}`, () =>
      this.#signatureStore.createDefinition(spec),
    );
  }

  renameSignatureDefinition(id, name) {
    return this.#runSyncMutation('Rename signature', () =>
      this.#signatureStore.renameDefinition(id, name),
    );
  }

  duplicateSignatureDefinition(id) {
    return this.#runSyncMutation('Duplicate signature', () =>
      this.#signatureStore.duplicateDefinition(id),
    );
  }

  removeSignatureDefinition(id) {
    return this.#runSyncMutation('Remove signature definition', () =>
      this.#signatureStore.removeDefinition(id),
    );
  }

  getCurrentPageSignatures() {
    const page = this.getCurrentPageDescriptor();
    return page ? this.#signatureStore.getPagePlacements(page.id) : [];
  }

  placeSignature(definitionId, { x = 72, y = 72, scale = 1 } = {}) {
    const page = this.getCurrentPageDescriptor();
    if (!page) {
      return null;
    }
    return this.#runSyncMutation('Place signature', () => {
      const placed = this.#signatureStore.placeFromDefinition(page.id, definitionId, {
        x,
        y,
        scale,
      });
      this.#selectedSignatureId = placed.id;
      this.#selectedFieldId = null;
      return placed;
    });
  }

  updateSignaturePlacement(id, patch) {
    const page = this.getCurrentPageDescriptor();
    if (!page) {
      return null;
    }
    return this.#runSyncMutation('Update signature', () =>
      this.#signatureStore.updatePlacement(page.id, id, patch),
    );
  }

  deleteSelectedSignature() {
    const page = this.getCurrentPageDescriptor();
    if (!page || !this.#selectedSignatureId) {
      return false;
    }
    const id = this.#selectedSignatureId;
    return this.#runSyncMutation('Delete signature', () => {
      const removed = this.#signatureStore.deletePlacement(page.id, id);
      if (removed) {
        this.#selectedSignatureId = null;
      }
      return removed;
    });
  }

  getFormFields() {
    return this.#formStore.getFields();
  }

  getCurrentPageFormWidgets() {
    const page = this.getCurrentPageDescriptor();
    return page ? this.#formStore.getWidgetsForPage(page.id) : [];
  }

  createFormField(spec) {
    return this.#runSyncMutation(`Add ${spec.type} field`, () => {
      const created = this.#formStore.createField(spec);
      this.#selectedFieldId = created.id;
      this.#selectedSignatureId = null;
      return created;
    });
  }

  addRadioOption(fieldId, widgetSpec) {
    return this.#runSyncMutation('Add radio option', () =>
      this.#formStore.addRadioOptionWidget(fieldId, widgetSpec),
    );
  }

  setFormFieldValue(fieldId, value) {
    return this.#runSyncMutation('Fill form field', () =>
      this.#formStore.setFieldValue(fieldId, value),
    );
  }

  updateFormField(fieldId, patch) {
    return this.#runSyncMutation('Update form field', () =>
      this.#formStore.updateFieldProperties(fieldId, patch),
    );
  }

  updateFormWidgetRect(fieldId, widgetId, rectPatch) {
    return this.#runSyncMutation('Move/resize form field', () =>
      this.#formStore.updateWidgetRect(fieldId, widgetId, rectPatch),
    );
  }

  deleteFormField(fieldId) {
    return this.#runSyncMutation('Delete form field', () => {
      const removed = this.#formStore.deleteField(fieldId);
      if (this.#selectedFieldId === fieldId) {
        this.#selectedFieldId = null;
      }
      return removed;
    });
  }

  resetFormValues() {
    return this.#runSyncMutation('Reset form values', () => {
      this.#formStore.resetValues();
      return true;
    });
  }

  validateForm() {
    return this.#formStore.validateAll();
  }

  async extractSelectedPages(baseName, { preserveSourceNumbers = true } = {}) {
    const ids = this.getSelectedIds();
    return this.#processor.extractPages(
      ids,
      baseName || this.#fileName,
      this.#contentStore,
      this.#annotationStore,
      this.#annotationExportMode,
      this.#customizationStore,
      this.#getCustomizationContext(),
      preserveSourceNumbers,
      {
        signatureStore: this.#signatureStore,
        formStore: this.#formStore,
        formExportMode: this.#formExportMode,
      },
    );
  }

  async splitDocument(options) {
    return this.#processor.splitDocument({
      ...options,
      baseName: this.#fileName,
      contentStore: this.#contentStore,
      annotationStore: this.#annotationStore,
      annotationExportMode: this.#annotationExportMode,
      customizationStore: this.#customizationStore,
      customizationContext: this.#getCustomizationContext(),
    });
  }

  createSplitZip(outputs) {
    return createZipArchive(outputs);
  }

  async renderCurrentPage(canvas, { containerWidth, containerHeight } = {}) {
    if (!this.isLoaded || !canvas) {
      return null;
    }
    const descriptor = this.getCurrentPageDescriptor();
    if (!descriptor) {
      return null;
    }

    const renderDescriptor = await this.#resolveRenderDescriptor(descriptor);
    let scale = this.#zoomPercent / 100;

    if (this.#fitMode === 'width' || this.#fitMode === 'page') {
      scale = computeFitScale({
        pageWidth: descriptor.width,
        pageHeight: descriptor.height,
        rotationDelta: this.#previewRotation,
        containerWidth: containerWidth || 640,
        containerHeight: containerHeight || 420,
        mode: this.#fitMode,
      });
      this.#zoomPercent = Math.round(scale * 100);
    }

    return this.#engine.renderDescriptorPage(renderDescriptor, canvas, {
      scale,
      previewRotation: this.#previewRotation,
      limits: PDF_LIMITS,
    });
  }

  registerThumbnailCanvas(pageId, canvas) {
    this.#thumbnailCanvases.set(pageId, canvas);
  }

  clearThumbnailCanvases() {
    this.#thumbBatchId++;
    this.#priorityThumbIds.clear();
    this.#renderedThumbIds.clear();
    this.#engine?.cancelAllThumbnailRenders?.();
    for (const canvas of this.#thumbnailCanvases.values()) {
      canvas.width = 0;
      canvas.height = 0;
    }
    this.#thumbnailCanvases.clear();
  }

  prioritizeThumbnails(pageIds) {
    for (const id of pageIds) {
      if (this.#thumbnailCanvases.has(id) && !this.#renderedThumbIds.has(id)) {
        this.#priorityThumbIds.add(id);
      }
    }
  }

  async renderThumbnail(descriptor, { maxWidth = PDF_LIMITS.thumbnailMaxWidth } = {}) {
    const canvas = this.#thumbnailCanvases.get(descriptor.id);
    if (!this.isLoaded || !canvas) {
      return null;
    }
    const thumbBtn = canvas.closest?.('.pdf-thumb') || null;
    const renderDescriptor = await this.#resolveRenderDescriptor(descriptor);
    try {
      const result = await this.#engine.renderDescriptorThumbnail(
        renderDescriptor,
        canvas,
        {
          maxWidth,
          previewRotation: this.#viewMode === 'viewer' ? this.#previewRotation : 0,
        },
      );
      if (result && !result.cancelled) {
        this.#renderedThumbIds.add(descriptor.id);
        this.#priorityThumbIds.delete(descriptor.id);
        if (thumbBtn) {
          thumbBtn.dataset.thumbState = 'rendered';
          thumbBtn.removeAttribute('aria-busy');
        }
      }
      return result;
    } catch (error) {
      this.#priorityThumbIds.delete(descriptor.id);
      if (thumbBtn) {
        thumbBtn.dataset.thumbState = 'error';
        thumbBtn.removeAttribute('aria-busy');
      }
      throw error;
    }
  }

  async renderAllThumbnails(tokenSnapshot, options = {}) {
    if (!this.isLoaded) {
      return;
    }
    const batchId = ++this.#thumbBatchId;
    const pages = this.#processor.getPages();
    const byId = new Map(pages.map((d) => [d.id, d]));
    const center = Math.max(0, Math.min(pages.length - 1, this.#currentPage - 1));
    const ordered = [];
    for (let offset = 0; offset < pages.length; offset++) {
      if (offset === 0) {
        ordered.push(pages[center]);
      } else {
        if (center - offset >= 0) ordered.push(pages[center - offset]);
        if (center + offset < pages.length) ordered.push(pages[center + offset]);
      }
    }
    const remaining = new Set(ordered.map((d) => d.id));
    while (remaining.size > 0) {
      if (
        batchId !== this.#thumbBatchId ||
        (tokenSnapshot !== undefined && tokenSnapshot !== this.#generation)
      ) {
        return;
      }
      let nextDescriptor = null;
      for (const pid of this.#priorityThumbIds) {
        this.#priorityThumbIds.delete(pid);
        if (remaining.has(pid)) {
          nextDescriptor = byId.get(pid) || null;
          break;
        }
      }
      if (!nextDescriptor) {
        for (const candidate of ordered) {
          if (remaining.has(candidate.id)) {
            nextDescriptor = candidate;
            break;
          }
        }
      }
      if (!nextDescriptor) break;
      remaining.delete(nextDescriptor.id);
      if (this.#renderedThumbIds.has(nextDescriptor.id) && options.force !== true) {
        continue;
      }
      await this.renderThumbnail(nextDescriptor, options);
    }
  }

  async renderTextLayer(container, { scale } = {}) {
    if (!this.isLoaded || !container) {
      return { hasSelectableText: false };
    }
    const descriptor = this.getCurrentPageDescriptor();
    if (!descriptor) {
      return { hasSelectableText: false };
    }
    const renderDescriptor = await this.#resolveRenderDescriptor(descriptor);
    return this.#engine.renderDescriptorTextLayer(renderDescriptor, container, {
      scale: scale ?? this.#zoomPercent / 100,
      previewRotation: this.#previewRotation,
    });
  }

  async exportPdf() {
    if (!this.isLoaded) {
      return null;
    }
    return this.#processor.exportBytes(
      this.#contentStore,
      this.#annotationStore,
      this.#annotationExportMode,
      this.#customizationStore,
      this.#getCustomizationContext(),
      {
        signatureStore: this.#signatureStore,
        formStore: this.#formStore,
        formExportMode: this.#formExportMode,
      },
    );
  }

  async close({ bumpGeneration = true } = {}) {
    if (bumpGeneration) {
      this.#generation++;
    }
    this.#engine.cancelAllRenders();
    this.clearThumbnailCanvases();
    await this.#engine.destroy();
    this.#processor.destroy();
    this.#contentStore.destroy();
    this.#annotationStore.destroy();
    this.#customizationStore.clear();
    this.#signatureStore.clear();
    this.#formStore.clear();
    this.#history.clear();
    this.#currentPage = 1;
    this.#zoomPercent = 100;
    this.#fitMode = 'page';
    this.#previewRotation = 0;
    this.#viewMode = 'viewer';
    this.#editMode = false;
    this.#annotateMode = false;
    this.#geometryMode = false;
    this.#customizeMode = false;
    this.#signMode = false;
    this.#derivedRenderSources.clear();
    this.#activeTool = 'select';
    this.#annotationTool = 'select';
    this.#customizeTool = 'text-watermark';
    this.#signTool = 'fill';
    this.#formExportMode = 'interactive';
    this.#selectedObjectId = null;
    this.#selectedAnnotationId = null;
    this.#selectedCustomizationId = null;
    this.#selectedSignatureId = null;
    this.#selectedFieldId = null;
    this.#fileName = '';
    this.#fileSize = 0;
    this.#selectedIds.clear();
    this.#selectionAnchorId = null;
    this.#isMutating = false;
  }
}
