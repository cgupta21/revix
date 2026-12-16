import { PDFDocument, degrees } from 'pdf-lib';
import {
  appendNativeAnnotationsToPage,
  flattenAnnotationsToPage,
} from './annotations/pdf-export.js';
import { resolveAllCustomizationsForPages } from './customization/layout.js';
import { applyCustomizationsToPdfPage } from './customization/pdf-export.js';
import { drawPageObjectsOnPdfPage } from './editor/pdf-export.js';
import { inspectPdfFormStructures } from './forms/detect.js';
import { removeActivePdfContent } from './export-security.js';
import { applyFormsToPdfDocument } from './forms/pdf-export.js';
import { drawSignaturesOnPdfPage } from './signatures/pdf-export.js';
import { GeometryError, validateBox } from './geometry/boxes.js';
import {
  applyGeometryToPdfPage,
  inspectPdfPageBoxes,
} from './geometry/pdf-geometry-export.js';
import {
  IDENTITY_TRANSFORM,
  composeTransforms,
  computeResizeTransform,
} from './geometry/transforms.js';
import {
  PDF_LIMITS,
  hasPdfHeader,
  normalizeRotation,
  parsePageRanges,
  sanitizeFilename,
} from './limits.js';

export class PdfProcessorError extends Error {
  constructor(code, message, cause) {
    super(message, cause ? { cause } : undefined);
    this.name = 'PdfProcessorError';
    this.code = code;
  }
}

function isEncryptedError(error) {
  const name = String(error?.name || '');
  const message = String(error?.message || '').toLowerCase();
  return name === 'EncryptedPDFError' || message.includes('encrypted');
}

function createUniqueId(prefix) {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
}

async function parseAndValidatePdfBytes(inputBytes, limits = PDF_LIMITS) {
  const bytes =
    inputBytes instanceof Uint8Array
      ? new Uint8Array(inputBytes)
      : new Uint8Array(inputBytes || 0);

  if (bytes.byteLength > limits.maxFileSizeBytes) {
    throw new PdfProcessorError(
      'oversized',
      `File exceeds the ${Math.round(limits.maxFileSizeBytes / (1024 * 1024))} MiB limit.`,
    );
  }

  if (!hasPdfHeader(bytes)) {
    throw new PdfProcessorError('invalid_header', 'Invalid PDF header.');
  }

  let doc;
  let pageCount;
  let basePages;
  try {
    // Never pass ignoreEncryption: true; encrypted documents must be rejected safely.
    doc = await PDFDocument.load(bytes, {
      ignoreEncryption: false,
      throwOnInvalidObject: true,
      updateMetadata: false,
    });
    pageCount = doc.getPageCount();
    if (pageCount < 1) {
      throw new PdfProcessorError('corrupted', 'PDF contains no pages.');
    }
    if (pageCount > limits.maxPageCount) {
      throw new PdfProcessorError(
        'page_limit',
        `PDF exceeds the ${limits.maxPageCount}-page limit (${pageCount} pages).`,
      );
    }
    basePages = doc.getPages().map((page, index) => {
      const boxes = inspectPdfPageBoxes(page);
      for (const box of [boxes.mediaBox, boxes.cropBox]) {
        if (
          !Number.isFinite(box.width) ||
          !Number.isFinite(box.height) ||
          box.width <= 0 ||
          box.height <= 0
        ) {
          throw new PdfProcessorError(
            'invalid_dimensions',
            'PDF contains invalid page dimensions.',
          );
        }
      }
      const baseRotation = normalizeRotation(page.getRotation().angle);
      return {
        sourcePageIndex: index,
        width: boxes.cropBox.width,
        height: boxes.cropBox.height,
        originalMediaBox: boxes.mediaBox,
        originalCropBox: boxes.cropBox,
        unsupportedStructures: boxes.unsupportedStructures,
        baseRotation,
      };
    });
  } catch (error) {
    if (error instanceof PdfProcessorError) {
      throw error;
    }
    if (isEncryptedError(error)) {
      throw new PdfProcessorError(
        'encrypted',
        'This PDF is encrypted or password-protected and cannot be modified.',
        error,
      );
    }
    throw new PdfProcessorError(
      'corrupted',
      'Unable to parse PDF structure. The file may be corrupted or unsupported.',
      error,
    );
  }

  return { bytes, pageCount, basePages, doc };
}

async function buildAndValidatePdf(
  descriptors,
  sourcesMap,
  contentStore = null,
  annotationStore = null,
  annotationExportMode = 'native',
  placementsByPageId = null,
  { signatureStore = null, formStore = null, formExportMode = 'interactive' } = {},
) {
  const outDoc = await PDFDocument.create();
  const loadedSourceDocs = new Map();
  const fontCache = new Map();
  const imageCache = new Map();

  for (const descriptor of descriptors) {
    let targetPage;
    if (descriptor.kind === 'blank') {
      targetPage = outDoc.addPage([descriptor.width, descriptor.height]);
      if (descriptor.rotationDelta !== 0) {
        targetPage.setRotation(degrees(normalizeRotation(descriptor.rotationDelta)));
      }
    } else {
      const source = sourcesMap.get(descriptor.sourceId);
      if (!source) {
        throw new PdfProcessorError(
          'missing_source',
          'Referenced PDF source is missing.',
        );
      }

      let srcDoc = loadedSourceDocs.get(descriptor.sourceId);
      if (!srcDoc) {
        srcDoc = await PDFDocument.load(source.bytes, {
          ignoreEncryption: false,
          updateMetadata: false,
        });
        removeActivePdfContent(srcDoc);
        loadedSourceDocs.set(descriptor.sourceId, srcDoc);
      }

      const [copiedPage] = await outDoc.copyPages(srcDoc, [descriptor.sourcePageIndex]);
      const finalAngle = normalizeRotation(
        descriptor.baseRotation + descriptor.rotationDelta,
      );
      if (descriptor.rotationDelta !== 0) {
        copiedPage.setRotation(degrees(finalAngle));
      }
      targetPage = outDoc.addPage(copiedPage);
    }

    if (descriptor.geometry) {
      applyGeometryToPdfPage(targetPage, outDoc, descriptor.geometry);
    }

    if (placementsByPageId) {
      const custPlacements = placementsByPageId.get(descriptor.id) || [];
      if (custPlacements.length > 0) {
        await applyCustomizationsToPdfPage({
          pdfPage: targetPage,
          outDoc,
          placements: custPlacements,
          contentStore,
          fontCache,
          imageCache,
        });
      }
    }

    if (contentStore) {
      const objects = contentStore.getPageObjects(descriptor.id);
      if (objects.length > 0) {
        await drawPageObjectsOnPdfPage({
          pdfPage: targetPage,
          outDoc,
          objects,
          contentStore,
          fontCache,
          imageCache,
        });
      }
    }

    if (annotationStore) {
      const annotations = annotationStore.getPageAnnotations(descriptor.id);
      if (annotations.length > 0) {
        if (annotationExportMode === 'flatten') {
          await flattenAnnotationsToPage({
            pdfPage: targetPage,
            outDoc,
            annotations,
            fontCache,
          });
        } else {
          appendNativeAnnotationsToPage({
            pdfPage: targetPage,
            outDoc,
            annotations,
          });
        }
      }
    }

    if (signatureStore) {
      const sigPlacements = signatureStore.getPagePlacements(descriptor.id);
      if (sigPlacements.length > 0) {
        await drawSignaturesOnPdfPage({
          pdfPage: targetPage,
          outDoc,
          placements: sigPlacements,
          contentStore,
          fontCache,
          imageCache,
        });
      }
    }
  }

  if (formStore) {
    await applyFormsToPdfDocument({
      outDoc,
      descriptors,
      formStore,
      flatten: formExportMode === 'flatten',
      fontCache,
    });
  }

  const exportedBytes = await outDoc.save();
  const verifyDoc = await PDFDocument.load(exportedBytes, {
    ignoreEncryption: false,
    updateMetadata: false,
  });
  if (verifyDoc.getPageCount() !== descriptors.length) {
    throw new PdfProcessorError(
      'export_validation_failed',
      'Exported PDF validation failed: page count mismatch.',
    );
  }
  return exportedBytes;
}

export class PdfDocumentProcessor {
  #primarySourceId = null;
  #sources = new Map();
  #pages = [];
  #originalPages = [];
  #structuralModified = false;

  async load(inputBytes, limits = PDF_LIMITS, name = 'document.pdf') {
    const parsed = await parseAndValidatePdfBytes(inputBytes, limits);
    this.destroy();

    const sourceId = createUniqueId('src');
    this.#primarySourceId = sourceId;
    this.#sources.set(sourceId, {
      sourceId,
      name,
      bytes: parsed.bytes,
      pageCount: parsed.pageCount,
      basePages: parsed.basePages,
    });

    this.#pages = parsed.basePages.map((base) => ({
      id: createUniqueId('page'),
      kind: 'source',
      sourceId,
      sourcePageIndex: base.sourcePageIndex,
      width: base.width,
      height: base.height,
      originalMediaBox: { ...base.originalMediaBox },
      originalCropBox: { ...base.originalCropBox },
      unsupportedStructures: [...(base.unsupportedStructures || [])],
      geometry: null,
      baseRotation: base.baseRotation,
      rotationDelta: 0,
    }));
    this.#originalPages = this.#pages.map((descriptor) => ({ ...descriptor }));
    this.#structuralModified = false;
    const formReport = inspectPdfFormStructures(parsed.doc, this.#pages);

    return { ...this.getInspection(), formReport };
  }

  get pageCount() {
    return this.#pages.length;
  }

  get primarySourceId() {
    return this.#primarySourceId;
  }

  get hasUnsavedChanges() {
    return (
      this.#structuralModified ||
      this.#pages.some(
        (descriptor) => descriptor.rotationDelta !== 0 || descriptor.geometry !== null,
      )
    );
  }

  getAggregateByteSize() {
    let total = 0;
    for (const source of this.#sources.values()) {
      total += source.bytes.byteLength;
    }
    return total;
  }

  getOriginalBytes() {
    const primary = this.#sources.get(this.#primarySourceId);
    return primary ? new Uint8Array(primary.bytes) : null;
  }

  getSourceBytes(sourceId) {
    const source = this.#sources.get(sourceId);
    return source ? new Uint8Array(source.bytes) : null;
  }

  getSourceByteLength(sourceId) {
    const source = this.#sources.get(sourceId);
    return source ? source.bytes.byteLength : 0;
  }

  getActiveSourceIds() {
    const ids = new Set();
    for (const descriptor of this.#pages) {
      if (descriptor.kind === 'source' && descriptor.sourceId) {
        ids.add(descriptor.sourceId);
      }
    }
    return ids;
  }

  retainSources(allowedSourceIds) {
    const released = [];
    for (const sourceId of [...this.#sources.keys()]) {
      if (sourceId === this.#primarySourceId) {
        continue;
      }
      if (!allowedSourceIds.has(sourceId)) {
        this.#sources.delete(sourceId);
        released.push(sourceId);
      }
    }
    return released;
  }

  getPageDelta(pageNumber) {
    const descriptor = this.#pages[pageNumber - 1];
    return descriptor ? descriptor.rotationDelta : 0;
  }

  #formatPageInfo(descriptor, index) {
    const totalRotation = normalizeRotation(
      descriptor.baseRotation + descriptor.rotationDelta,
    );
    const activeCrop = descriptor.geometry?.cropBox ||
      descriptor.originalCropBox || {
        x: 0,
        y: 0,
        width: descriptor.width,
        height: descriptor.height,
      };
    const activeMedia = descriptor.geometry?.mediaBox ||
      descriptor.originalMediaBox || {
        x: 0,
        y: 0,
        width: descriptor.width,
        height: descriptor.height,
      };
    const swapped = descriptor.rotationDelta % 180 !== 0;
    return {
      id: descriptor.id,
      pageNumber: index + 1,
      kind: descriptor.kind,
      sourceId: descriptor.sourceId || null,
      sourcePageIndex: descriptor.sourcePageIndex ?? null,
      width: swapped ? activeCrop.height : activeCrop.width,
      height: swapped ? activeCrop.width : activeCrop.height,
      mediaBox: { ...activeMedia },
      cropBox: { ...activeCrop },
      originalMediaBox: descriptor.originalMediaBox
        ? { ...descriptor.originalMediaBox }
        : { x: 0, y: 0, width: descriptor.width, height: descriptor.height },
      originalCropBox: descriptor.originalCropBox
        ? { ...descriptor.originalCropBox }
        : { x: 0, y: 0, width: descriptor.width, height: descriptor.height },
      unsupportedStructures: descriptor.unsupportedStructures || [],
      geometry: descriptor.geometry
        ? {
            mediaBox: { ...descriptor.geometry.mediaBox },
            cropBox: { ...descriptor.geometry.cropBox },
            contentTransform: { ...descriptor.geometry.contentTransform },
          }
        : null,
      baseRotation: descriptor.baseRotation,
      rotationDelta: descriptor.rotationDelta,
      totalRotation,
    };
  }

  getPageInfo(pageNumber) {
    const index = pageNumber - 1;
    const descriptor = this.#pages[index];
    if (!descriptor) {
      return null;
    }
    return this.#formatPageInfo(descriptor, index);
  }

  getPageById(pageId) {
    const index = this.#pages.findIndex((item) => item.id === pageId);
    if (index === -1) {
      return null;
    }
    return this.#formatPageInfo(this.#pages[index], index);
  }

  getPages() {
    return this.#pages.map((descriptor, index) =>
      this.#formatPageInfo(descriptor, index),
    );
  }

  getInspection() {
    const primary = this.#sources.get(this.#primarySourceId);
    return {
      pageCount: this.#pages.length,
      byteLength: primary ? primary.bytes.byteLength : 0,
      aggregateByteLength: this.getAggregateByteSize(),
      hasUnsavedChanges: this.hasUnsavedChanges,
      pages: this.getPages(),
    };
  }

  getOriginalStateSnapshot() {
    return {
      pages: this.#originalPages.map((descriptor) => ({ ...descriptor })),
      structuralModified: false,
    };
  }

  getStateSnapshot() {
    return {
      pages: this.#pages.map((descriptor) => ({ ...descriptor })),
      structuralModified: this.#structuralModified,
    };
  }

  restoreStateSnapshot(snapshot) {
    if (!snapshot || !Array.isArray(snapshot.pages) || snapshot.pages.length < 1) {
      throw new PdfProcessorError('invalid_snapshot', 'Cannot restore empty snapshot.');
    }
    this.#pages = snapshot.pages.map((descriptor) => ({ ...descriptor }));
    this.#structuralModified = Boolean(snapshot.structuralModified);
  }

  cropPages(specs) {
    if (!Array.isArray(specs) || !specs.length) {
      throw new PdfProcessorError('invalid_crop', 'No pages specified for cropping.');
    }
    // Validate all target boxes atomically before mutating any page.
    const validated = specs.map((spec) => {
      const idx = this.#pages.findIndex((p) => p.id === spec.pageId);
      if (idx === -1) {
        throw new PdfProcessorError('invalid_page', 'Target page not found for crop.');
      }
      const descriptor = this.#pages[idx];
      const baseMedia = descriptor.geometry?.mediaBox ||
        descriptor.originalMediaBox || {
          x: 0,
          y: 0,
          width: descriptor.width,
          height: descriptor.height,
        };
      const nextCrop = validateBox(spec.cropBox);
      return { descriptor, baseMedia, nextCrop };
    });

    for (const item of validated) {
      const prevTransform =
        item.descriptor.geometry?.contentTransform || IDENTITY_TRANSFORM;
      item.descriptor.geometry = {
        mediaBox: { ...item.baseMedia },
        cropBox: item.nextCrop,
        contentTransform: { ...prevTransform },
      };
    }
    return this.getPages();
  }

  resizePages(specs) {
    if (!Array.isArray(specs) || !specs.length) {
      throw new PdfProcessorError('invalid_resize', 'No pages specified for resizing.');
    }
    const validated = specs.map((spec) => {
      const idx = this.#pages.findIndex((p) => p.id === spec.pageId);
      if (idx === -1) {
        throw new PdfProcessorError('invalid_page', 'Target page not found for resize.');
      }
      const descriptor = this.#pages[idx];
      if (descriptor.unsupportedStructures?.length > 0) {
        throw new GeometryError(
          'unsupported_structures',
          `Page ${idx + 1} contains unsupported interactive structures (${descriptor.unsupportedStructures.join(', ')}) that cannot be safely resized.`,
        );
      }
      const sourceBox = descriptor.geometry?.cropBox ||
        descriptor.originalCropBox || {
          x: 0,
          y: 0,
          width: descriptor.width,
          height: descriptor.height,
        };
      const targetBox = validateBox({
        x: 0,
        y: 0,
        width: spec.targetWidth,
        height: spec.targetHeight,
      });
      const stepTransform = computeResizeTransform({
        sourceBox,
        targetWidth: targetBox.width,
        targetHeight: targetBox.height,
        scalingMode: spec.scalingMode || 'fit',
        alignment: spec.alignment || 'center',
      });
      const prevTransform = descriptor.geometry?.contentTransform || IDENTITY_TRANSFORM;
      return {
        descriptor,
        targetBox,
        stepTransform,
        composedTransform: composeTransforms(prevTransform, stepTransform),
      };
    });

    const applied = [];
    for (const item of validated) {
      item.descriptor.geometry = {
        mediaBox: { ...item.targetBox },
        cropBox: { ...item.targetBox },
        contentTransform: item.composedTransform,
      };
      applied.push({
        pageId: item.descriptor.id,
        transform: item.stepTransform,
      });
    }
    return applied;
  }

  resetPageGeometry(pageIds) {
    const idSet = new Set(pageIds);
    for (const descriptor of this.#pages) {
      if (idSet.has(descriptor.id)) {
        descriptor.geometry = null;
      }
    }
    return this.getPages();
  }

  rotatePage(pageNumber, deltaDegrees) {
    const descriptor = this.#pages[pageNumber - 1];
    if (!descriptor) {
      throw new PdfProcessorError('invalid_page', `Invalid page number: ${pageNumber}`);
    }
    descriptor.rotationDelta = normalizeRotation(descriptor.rotationDelta + deltaDegrees);
    return this.getPageInfo(pageNumber);
  }

  rotatePages(pageIds, deltaDegrees) {
    const idSet = new Set(pageIds);
    const updated = [];
    this.#pages.forEach((descriptor, index) => {
      if (idSet.has(descriptor.id)) {
        descriptor.rotationDelta = normalizeRotation(
          descriptor.rotationDelta + deltaDegrees,
        );
        updated.push(this.#formatPageInfo(descriptor, index));
      }
    });
    return updated;
  }

  reorderPage(pageId, targetIndex) {
    const fromIndex = this.#pages.findIndex((item) => item.id === pageId);
    if (fromIndex === -1) {
      throw new PdfProcessorError('invalid_page', 'Page not found for reorder.');
    }
    const clampedTarget = Math.max(
      0,
      Math.min(this.#pages.length - 1, Math.trunc(targetIndex)),
    );
    if (fromIndex === clampedTarget) {
      return this.getPages();
    }
    const [moved] = this.#pages.splice(fromIndex, 1);
    this.#pages.splice(clampedTarget, 0, moved);
    this.#structuralModified = true;
    return this.getPages();
  }

  movePageByOffset(pageId, offset) {
    const fromIndex = this.#pages.findIndex((item) => item.id === pageId);
    if (fromIndex === -1) {
      return this.getPages();
    }
    return this.reorderPage(pageId, fromIndex + offset);
  }

  reversePages() {
    if (this.#pages.length <= 1) {
      return this.getPages();
    }
    this.#pages.reverse();
    this.#structuralModified = true;
    return this.getPages();
  }

  deletePages(pageIds) {
    const idSet = new Set(pageIds);
    const remaining = this.#pages.filter((item) => !idSet.has(item.id));
    if (remaining.length < 1) {
      throw new PdfProcessorError(
        'empty_document',
        'Cannot delete all pages. A PDF must contain at least one page.',
      );
    }
    if (remaining.length !== this.#pages.length) {
      this.#pages = remaining;
      this.#structuralModified = true;
    }
    return this.getPages();
  }

  duplicatePages(pageIds, limits = PDF_LIMITS) {
    const idSet = new Set(pageIds);
    const toDuplicateCount = this.#pages.filter((item) => idSet.has(item.id)).length;
    if (toDuplicateCount === 0) {
      return [];
    }
    if (this.#pages.length + toDuplicateCount > limits.maxPageCount) {
      throw new PdfProcessorError(
        'page_limit',
        `Duplicating pages would exceed the ${limits.maxPageCount}-page limit.`,
      );
    }

    const nextPages = [];
    const createdIds = [];
    for (const descriptor of this.#pages) {
      nextPages.push(descriptor);
      if (idSet.has(descriptor.id)) {
        const clone = {
          ...descriptor,
          id: createUniqueId('page'),
          originalMediaBox: descriptor.originalMediaBox
            ? { ...descriptor.originalMediaBox }
            : null,
          originalCropBox: descriptor.originalCropBox
            ? { ...descriptor.originalCropBox }
            : null,
          geometry: descriptor.geometry
            ? {
                mediaBox: { ...descriptor.geometry.mediaBox },
                cropBox: { ...descriptor.geometry.cropBox },
                contentTransform: { ...descriptor.geometry.contentTransform },
              }
            : null,
        };
        nextPages.push(clone);
        createdIds.push(clone.id);
      }
    }
    this.#pages = nextPages;
    this.#structuralModified = true;
    return createdIds;
  }

  insertBlankPage({
    width = 612,
    height = 792,
    orientation = 'portrait',
    positionIndex = this.#pages.length,
    limits = PDF_LIMITS,
  } = {}) {
    if (this.#pages.length + 1 > limits.maxPageCount) {
      throw new PdfProcessorError(
        'page_limit',
        `Adding a blank page would exceed the ${limits.maxPageCount}-page limit.`,
      );
    }
    const numericWidth = Math.max(72, Math.min(14400, Number(width) || 612));
    const numericHeight = Math.max(72, Math.min(14400, Number(height) || 792));
    const finalWidth =
      orientation === 'landscape'
        ? Math.max(numericWidth, numericHeight)
        : Math.min(numericWidth, numericHeight);
    const finalHeight =
      orientation === 'landscape'
        ? Math.min(numericWidth, numericHeight)
        : Math.max(numericWidth, numericHeight);

    const blankDescriptor = {
      id: createUniqueId('page'),
      kind: 'blank',
      width: finalWidth,
      height: finalHeight,
      originalMediaBox: { x: 0, y: 0, width: finalWidth, height: finalHeight },
      originalCropBox: { x: 0, y: 0, width: finalWidth, height: finalHeight },
      unsupportedStructures: [],
      geometry: null,
      baseRotation: 0,
      rotationDelta: 0,
    };

    const insertAt = Math.max(0, Math.min(this.#pages.length, Math.trunc(positionIndex)));
    this.#pages.splice(insertAt, 0, blankDescriptor);
    this.#structuralModified = true;
    return this.#formatPageInfo(blankDescriptor, insertAt);
  }

  async validateExternalPdf(inputBytes, name = 'imported.pdf', limits = PDF_LIMITS) {
    const parsed = await parseAndValidatePdfBytes(inputBytes, limits);
    return {
      name: sanitizeFilename(name, '.pdf'),
      bytes: parsed.bytes,
      pageCount: parsed.pageCount,
      basePages: parsed.basePages,
    };
  }

  async insertPdfPages(
    inputBytes,
    {
      name = 'inserted.pdf',
      positionIndex = this.#pages.length,
      selectedIndices = null,
      limits = PDF_LIMITS,
    } = {},
  ) {
    const parsed = await parseAndValidatePdfBytes(inputBytes, limits);
    const nextAggregateBytes = this.getAggregateByteSize() + parsed.bytes.byteLength;
    if (nextAggregateBytes > limits.maxAggregateSizeBytes) {
      throw new PdfProcessorError(
        'aggregate_limit',
        `Combined PDF size exceeds the ${Math.round(limits.maxAggregateSizeBytes / (1024 * 1024))} MiB limit.`,
      );
    }

    const indices =
      Array.isArray(selectedIndices) && selectedIndices.length > 0
        ? selectedIndices.filter((idx) => idx >= 0 && idx < parsed.pageCount)
        : parsed.basePages.map((p) => p.sourcePageIndex);

    if (indices.length === 0) {
      throw new PdfProcessorError('invalid_page', 'No valid pages selected to insert.');
    }

    if (this.#pages.length + indices.length > limits.maxPageCount) {
      throw new PdfProcessorError(
        'page_limit',
        `Inserting ${indices.length} pages would exceed the ${limits.maxPageCount}-page limit.`,
      );
    }

    const sourceId = createUniqueId('src');
    this.#sources.set(sourceId, {
      sourceId,
      name: sanitizeFilename(name, '.pdf'),
      bytes: parsed.bytes,
      pageCount: parsed.pageCount,
      basePages: parsed.basePages,
    });

    const newDescriptors = indices.map((sourceIdx) => {
      const base = parsed.basePages[sourceIdx];
      return {
        id: createUniqueId('page'),
        kind: 'source',
        sourceId,
        sourcePageIndex: base.sourcePageIndex,
        width: base.width,
        height: base.height,
        originalMediaBox: { ...base.originalMediaBox },
        originalCropBox: { ...base.originalCropBox },
        unsupportedStructures: [...(base.unsupportedStructures || [])],
        geometry: null,
        baseRotation: base.baseRotation,
        rotationDelta: 0,
      };
    });

    const insertAt = Math.max(0, Math.min(this.#pages.length, Math.trunc(positionIndex)));
    this.#pages.splice(insertAt, 0, ...newDescriptors);
    this.#structuralModified = true;
    return {
      sourceId,
      bytes: parsed.bytes,
      insertedIds: newDescriptors.map((item) => item.id),
    };
  }

  async mergeDocuments(entries, limits = PDF_LIMITS) {
    if (!Array.isArray(entries) || entries.length < 1) {
      throw new PdfProcessorError('invalid_merge', 'Select at least one PDF to merge.');
    }

    // Validate every external entry before mutating active state.
    const validatedEntries = [];
    let totalBytes = 0;
    let totalPages = 0;

    for (const entry of entries) {
      if (entry.useCurrentDocument) {
        totalBytes += this.getAggregateByteSize();
        totalPages += this.#pages.length;
        validatedEntries.push({ useCurrentDocument: true });
      } else {
        const parsed = await parseAndValidatePdfBytes(entry.bytes, limits);
        totalBytes += parsed.bytes.byteLength;
        totalPages += parsed.pageCount;
        validatedEntries.push({
          useCurrentDocument: false,
          name: sanitizeFilename(entry.name || 'merged.pdf', '.pdf'),
          ...parsed,
        });
      }
    }

    if (totalBytes > limits.maxAggregateSizeBytes) {
      throw new PdfProcessorError(
        'aggregate_limit',
        `Merged PDFs exceed the ${Math.round(limits.maxAggregateSizeBytes / (1024 * 1024))} MiB aggregate limit.`,
      );
    }
    if (totalPages > limits.maxPageCount) {
      throw new PdfProcessorError(
        'page_limit',
        `Merged PDFs exceed the ${limits.maxPageCount}-page limit (${totalPages} pages).`,
      );
    }

    const nextPages = [];
    const newSources = [];

    for (const item of validatedEntries) {
      if (item.useCurrentDocument) {
        nextPages.push(...this.#pages);
        continue;
      }
      const sourceId = createUniqueId('src');
      const sourceRecord = {
        sourceId,
        name: item.name,
        bytes: item.bytes,
        pageCount: item.pageCount,
        basePages: item.basePages,
      };
      this.#sources.set(sourceId, sourceRecord);
      newSources.push(sourceRecord);

      for (const base of item.basePages) {
        nextPages.push({
          id: createUniqueId('page'),
          kind: 'source',
          sourceId,
          sourcePageIndex: base.sourcePageIndex,
          width: base.width,
          height: base.height,
          originalMediaBox: { ...base.originalMediaBox },
          originalCropBox: { ...base.originalCropBox },
          unsupportedStructures: [...(base.unsupportedStructures || [])],
          geometry: null,
          baseRotation: base.baseRotation,
          rotationDelta: 0,
        });
      }
    }

    this.#pages = nextPages;
    this.#structuralModified = true;
    return {
      pageCount: this.#pages.length,
      addedSources: newSources.map((src) => ({
        sourceId: src.sourceId,
        bytes: src.bytes,
      })),
    };
  }

  async extractPages(
    pageIds,
    baseName = 'extracted',
    contentStore = null,
    annotationStore = null,
    annotationExportMode = 'native',
    customizationStore = null,
    customizationContext = null,
    preserveSourceNumbers = true,
    { signatureStore = null, formStore = null, formExportMode = 'interactive' } = {},
  ) {
    const idSet = new Set(pageIds);
    const selectedDescriptors = this.#pages.filter((item) => idSet.has(item.id));
    if (!selectedDescriptors.length) {
      throw new PdfProcessorError('invalid_page', 'Select at least one page to extract.');
    }
    const placementsByPageId = customizationStore
      ? resolveAllCustomizationsForPages(
          customizationStore.getAll(),
          preserveSourceNumbers ? this.#pages : selectedDescriptors,
          {
            ...customizationContext,
            contentStore,
          },
        )
      : null;
    const bytes = await buildAndValidatePdf(
      selectedDescriptors,
      this.#sources,
      contentStore,
      annotationStore,
      annotationExportMode,
      placementsByPageId,
      { signatureStore, formStore, formExportMode },
    );
    const filename = sanitizeFilename(`${baseName}-extracted`, '.pdf');
    return { filename, bytes, pageCount: selectedDescriptors.length };
  }

  async splitDocument({
    mode = 'individual',
    rangesText = '',
    interval = 1,
    baseName = 'document',
    contentStore = null,
    annotationStore = null,
    annotationExportMode = 'native',
    customizationStore = null,
    customizationContext = null,
    preserveSourceNumbers = true,
  } = {}) {
    if (!this.#pages.length) {
      throw new PdfProcessorError('not_loaded', 'No PDF document is loaded.');
    }
    const cleanBase = sanitizeFilename(
      String(baseName || 'document').replace(/\.pdf$/i, ''),
      '',
    );

    let groups = [];
    if (mode === 'individual') {
      groups = this.#pages.map((_, idx) => ({
        label: `page-${idx + 1}`,
        indices: [idx],
      }));
    } else if (mode === 'ranges') {
      groups = parsePageRanges(rangesText, this.#pages.length);
    } else if (mode === 'interval') {
      const step = Math.trunc(Number(interval));
      if (!Number.isFinite(step) || step < 1) {
        throw new PdfProcessorError(
          'invalid_interval',
          'Interval must be at least 1 page.',
        );
      }
      for (let start = 0; start < this.#pages.length; start += step) {
        const end = Math.min(this.#pages.length, start + step);
        const indices = [];
        for (let idx = start; idx < end; idx++) {
          indices.push(idx);
        }
        const label = start + 1 === end ? `page-${end}` : `pages-${start + 1}-${end}`;
        groups.push({ label, indices });
      }
    } else {
      throw new PdfProcessorError('invalid_split', `Unsupported split mode: ${mode}`);
    }

    const sourcePlacements =
      customizationStore && preserveSourceNumbers
        ? resolveAllCustomizationsForPages(customizationStore.getAll(), this.#pages, {
            ...customizationContext,
            contentStore,
          })
        : null;

    const outputs = [];
    for (const group of groups) {
      const descriptors = group.indices.map((idx) => this.#pages[idx]);
      const placementsByPageId = customizationStore
        ? preserveSourceNumbers
          ? sourcePlacements
          : resolveAllCustomizationsForPages(customizationStore.getAll(), descriptors, {
              ...customizationContext,
              contentStore,
            })
        : null;
      const bytes = await buildAndValidatePdf(
        descriptors,
        this.#sources,
        contentStore,
        annotationStore,
        annotationExportMode,
        placementsByPageId,
      );
      outputs.push({
        filename: sanitizeFilename(`${cleanBase}-${group.label}`, '.pdf'),
        bytes,
        pageCount: descriptors.length,
      });
    }
    return outputs;
  }

  resetChanges() {
    const primary = this.#sources.get(this.#primarySourceId);
    if (!primary) {
      return;
    }
    this.#sources = new Map([[primary.sourceId, primary]]);
    this.#pages = primary.basePages.map((base) => ({
      id: createUniqueId('page'),
      kind: 'source',
      sourceId: primary.sourceId,
      sourcePageIndex: base.sourcePageIndex,
      width: base.width,
      height: base.height,
      baseRotation: base.baseRotation,
      rotationDelta: 0,
    }));
    this.#structuralModified = false;
  }

  async exportBytes(
    contentStore = null,
    annotationStore = null,
    annotationExportMode = 'native',
    customizationStore = null,
    customizationContext = null,
    { signatureStore = null, formStore = null, formExportMode = 'interactive' } = {},
  ) {
    if (!this.#pages.length) {
      throw new PdfProcessorError('not_loaded', 'No PDF document is currently loaded.');
    }
    const hasContent = contentStore && contentStore.getTotalObjectCount() > 0;
    const hasAnnotations = annotationStore && annotationStore.getTotalCount() > 0;
    const hasCustomizations =
      customizationStore && customizationStore.getAll().some((c) => c.enabled);
    const hasSignatures = signatureStore && signatureStore.getTotalPlacementCount() > 0;
    const hasFormChanges =
      formStore &&
      (formStore.getFields().some((f) => f.source === 'created') ||
        formStore.getFields().some((f) => f.value !== f.defaultValue) ||
        formExportMode === 'flatten');
    if (
      !this.hasUnsavedChanges &&
      !hasContent &&
      !hasAnnotations &&
      !hasCustomizations &&
      !hasSignatures &&
      !hasFormChanges
    ) {
      const primary = this.#sources.get(this.#primarySourceId);
      if (primary) {
        return new Uint8Array(primary.bytes);
      }
    }
    const placementsByPageId = customizationStore
      ? resolveAllCustomizationsForPages(customizationStore.getAll(), this.#pages, {
          ...customizationContext,
          contentStore,
        })
      : null;
    return buildAndValidatePdf(
      this.#pages,
      this.#sources,
      contentStore,
      annotationStore,
      annotationExportMode,
      placementsByPageId,
      { signatureStore, formStore, formExportMode },
    );
  }

  destroy() {
    this.#primarySourceId = null;
    this.#sources.clear();
    this.#pages = [];
    this.#originalPages = [];
    this.#structuralModified = false;
  }
}
