export const HISTORY_LIMITS = {
  maxDepth: 50,
  maxMemoryBytes: 64 * 1024 * 1024,
};

function freezeGeometry(geom) {
  if (!geom) {
    return null;
  }
  return Object.freeze({
    mediaBox: Object.freeze({ ...geom.mediaBox }),
    cropBox: Object.freeze({ ...geom.cropBox }),
    contentTransform: Object.freeze({ ...geom.contentTransform }),
  });
}

function cloneGeometry(geom) {
  if (!geom) {
    return null;
  }
  return {
    mediaBox: { ...geom.mediaBox },
    cropBox: { ...geom.cropBox },
    contentTransform: { ...geom.contentTransform },
  };
}

function freezeSnapshot(snapshot) {
  const pages = (snapshot?.pages || []).map((page) =>
    Object.freeze({
      id: page.id,
      kind: page.kind,
      sourceId: page.sourceId || null,
      sourcePageIndex: page.sourcePageIndex ?? null,
      width: page.width,
      height: page.height,
      baseRotation: page.baseRotation,
      rotationDelta: page.rotationDelta,
      originalMediaBox: page.originalMediaBox
        ? Object.freeze({ ...page.originalMediaBox })
        : null,
      originalCropBox: page.originalCropBox
        ? Object.freeze({ ...page.originalCropBox })
        : null,
      geometry: freezeGeometry(page.geometry),
    }),
  );
  const contentObjects = (snapshot?.contentObjects || []).map(([pageId, list]) =>
    Object.freeze([
      pageId,
      Object.freeze((list || []).map((obj) => Object.freeze({ ...obj }))),
    ]),
  );
  const annotations = (snapshot?.annotations || []).map(([pageId, list]) =>
    Object.freeze([
      pageId,
      Object.freeze((list || []).map((ann) => Object.freeze({ ...ann }))),
    ]),
  );
  const customizations = (snapshot?.customizations || []).map((cust) =>
    Object.freeze({
      ...cust,
      trackedPageIds: Object.freeze([...(cust.trackedPageIds || [])]),
    }),
  );
  const signatures = Object.freeze({
    definitions: Object.freeze(
      (snapshot?.signatures?.definitions || []).map((d) => Object.freeze({ ...d })),
    ),
    placements: Object.freeze(
      (snapshot?.signatures?.placements || []).map(([pageId, list]) =>
        Object.freeze([
          pageId,
          Object.freeze((list || []).map((p) => Object.freeze({ ...p }))),
        ]),
      ),
    ),
  });
  const forms = Object.freeze({
    hasXFA: Boolean(snapshot?.forms?.hasXFA),
    signatureFields: Object.freeze(
      (snapshot?.forms?.signatureFields || []).map((s) => Object.freeze({ ...s })),
    ),
    unsupportedFields: Object.freeze(
      (snapshot?.forms?.unsupportedFields || []).map((u) => Object.freeze({ ...u })),
    ),
    fields: Object.freeze(
      (snapshot?.forms?.fields || []).map((f) =>
        Object.freeze({
          ...f,
          options: Object.freeze([...(f.options || [])]),
          widgets: Object.freeze((f.widgets || []).map((w) => Object.freeze({ ...w }))),
        }),
      ),
    ),
  });
  return Object.freeze({
    pages: Object.freeze(pages),
    structuralModified: Boolean(snapshot?.structuralModified),
    selectedIds: Object.freeze([...(snapshot?.selectedIds || [])]),
    currentPage: Math.max(1, Math.trunc(snapshot?.currentPage || 1)),
    contentObjects: Object.freeze(contentObjects),
    selectedObjectId: snapshot?.selectedObjectId || null,
    annotations: Object.freeze(annotations),
    selectedAnnotationId: snapshot?.selectedAnnotationId || null,
    customizations: Object.freeze(customizations),
    selectedCustomizationId: snapshot?.selectedCustomizationId || null,
    signatures,
    selectedSignatureId: snapshot?.selectedSignatureId || null,
    forms,
    selectedFieldId: snapshot?.selectedFieldId || null,
  });
}

export function cloneSnapshot(snapshot) {
  return {
    pages: snapshot.pages.map((page) => ({
      ...page,
      originalMediaBox: page.originalMediaBox ? { ...page.originalMediaBox } : null,
      originalCropBox: page.originalCropBox ? { ...page.originalCropBox } : null,
      geometry: cloneGeometry(page.geometry),
    })),
    structuralModified: snapshot.structuralModified,
    selectedIds: [...snapshot.selectedIds],
    currentPage: snapshot.currentPage,
    contentObjects: (snapshot.contentObjects || []).map(([pageId, list]) => [
      pageId,
      list.map((obj) => ({ ...obj })),
    ]),
    selectedObjectId: snapshot.selectedObjectId || null,
    annotations: (snapshot.annotations || []).map(([pageId, list]) => [
      pageId,
      list.map((ann) => ({ ...ann })),
    ]),
    selectedAnnotationId: snapshot.selectedAnnotationId || null,
    customizations: (snapshot.customizations || []).map((cust) => ({
      ...cust,
      trackedPageIds: [...(cust.trackedPageIds || [])],
    })),
    selectedCustomizationId: snapshot.selectedCustomizationId || null,
    signatures: {
      definitions: (snapshot.signatures?.definitions || []).map((d) => ({ ...d })),
      placements: (snapshot.signatures?.placements || []).map(([pageId, list]) => [
        pageId,
        list.map((p) => ({ ...p })),
      ]),
    },
    selectedSignatureId: snapshot.selectedSignatureId || null,
    forms: {
      hasXFA: Boolean(snapshot.forms?.hasXFA),
      signatureFields: (snapshot.forms?.signatureFields || []).map((s) => ({ ...s })),
      unsupportedFields: (snapshot.forms?.unsupportedFields || []).map((u) => ({ ...u })),
      fields: (snapshot.forms?.fields || []).map((f) => ({
        ...f,
        options: [...(f.options || [])],
        widgets: (f.widgets || []).map((w) => ({ ...w })),
      })),
    },
    selectedFieldId: snapshot.selectedFieldId || null,
  };
}

export function computeDocumentStateKey(snapshot) {
  const pageSignature = (snapshot?.pages || [])
    .map(
      (p) =>
        `${p.id}:${p.kind}:${p.sourceId || ''}:${p.sourcePageIndex ?? ''}:` +
        `${p.width}x${p.height}:${p.baseRotation}:${p.rotationDelta}:` +
        `${p.geometry ? JSON.stringify(p.geometry) : ''}`,
    )
    .join('|');
  const objSignature = (snapshot?.contentObjects || [])
    .map(([pageId, list]) => {
      const items = list.map((o) => JSON.stringify(o)).join(',');
      return `${pageId}=[${items}]`;
    })
    .join(';');
  const annSignature = (snapshot?.annotations || [])
    .map(([pageId, list]) => {
      const items = list.map((a) => JSON.stringify(a)).join(',');
      return `${pageId}=[${items}]`;
    })
    .join(';');
  const custSignature = (snapshot?.customizations || [])
    .map((c) => JSON.stringify(c))
    .join('|');
  const sigSignature = JSON.stringify(snapshot?.signatures || {});
  const formSignature = JSON.stringify(snapshot?.forms || {});
  return (
    `${snapshot?.structuralModified ? '1' : '0'}::${pageSignature}` +
    `##${objSignature}@@${annSignature}%%${custSignature}^^${sigSignature}&&${formSignature}`
  );
}

function estimateSnapshotBytes(snapshot) {
  // Approximate UTF-16 / object overhead for snapshot metadata (separate from binary bytes).
  const pageBytes = snapshot.pages.length * 192;
  const selectionBytes = snapshot.selectedIds.length * 48;
  const objectCount = (snapshot.contentObjects || []).reduce(
    (sum, [, list]) => sum + list.length,
    0,
  );
  let annotationBytes = 0;
  for (const [, list] of snapshot.annotations || []) {
    for (const ann of list) {
      annotationBytes += 160;
      if (ann.type === 'ink') {
        annotationBytes += (ann.points?.length || 0) * 24;
      } else if (ann.quads) {
        annotationBytes += ann.quads.length * 48;
      } else if (ann.text) {
        annotationBytes += ann.text.length * 2;
      }
    }
  }
  const custBytes = (snapshot.customizations || []).length * 256;
  const sigBytes =
    (snapshot.signatures?.definitions || []).length * 256 +
    (snapshot.signatures?.placements || []).reduce((s, [, l]) => s + l.length * 192, 0);
  const formBytes = (snapshot.forms?.fields || []).length * 256;
  return (
    128 +
    pageBytes +
    selectionBytes +
    objectCount * 256 +
    annotationBytes +
    custBytes +
    sigBytes +
    formBytes
  );
}

export class DocumentHistory {
  #entries = [];
  #currentIndex = -1;
  #maxDepth;
  #maxMemoryBytes;
  #evictedCount = 0;
  #exportBaselineKey = null;
  #nextEntryId = 1;

  constructor({
    maxDepth = HISTORY_LIMITS.maxDepth,
    maxMemoryBytes = HISTORY_LIMITS.maxMemoryBytes,
  } = {}) {
    this.#maxDepth = Math.max(1, Math.trunc(maxDepth));
    this.#maxMemoryBytes = Math.max(1024, Math.trunc(maxMemoryBytes));
  }

  initialize(initialSnapshot, label = 'Opened document') {
    const frozen = freezeSnapshot(initialSnapshot);
    const metadataBytes = estimateSnapshotBytes(frozen);
    this.#entries = [
      {
        id: `hist-${this.#nextEntryId++}`,
        label,
        timestamp: Date.now(),
        snapshot: frozen,
        stateKey: computeDocumentStateKey(frozen),
        metadataBytes,
      },
    ];
    this.#currentIndex = 0;
    this.#evictedCount = 0;
    this.#exportBaselineKey = this.#entries[0].stateKey;
  }

  get canUndo() {
    return this.#currentIndex > 0;
  }

  get canRedo() {
    return this.#currentIndex >= 0 && this.#currentIndex < this.#entries.length - 1;
  }

  get currentIndex() {
    return this.#currentIndex;
  }

  get entryCount() {
    return this.#entries.length;
  }

  get evictedCount() {
    return this.#evictedCount;
  }

  getCurrentEntry() {
    return this.#entries[this.#currentIndex] || null;
  }

  getEntries() {
    return this.#entries.map((entry, index) => ({
      id: entry.id,
      index,
      label: entry.label,
      timestamp: entry.timestamp,
      isCurrent: index === this.#currentIndex,
      pageCount: entry.snapshot.pages.length,
    }));
  }

  getMetadataBytes() {
    return this.#entries.reduce((sum, entry) => sum + entry.metadataBytes, 0);
  }

  getReferencedSourceIds() {
    const ids = new Set();
    for (const entry of this.#entries) {
      for (const page of entry.snapshot.pages) {
        if (page.kind === 'source' && page.sourceId) {
          ids.add(page.sourceId);
        }
      }
    }
    return ids;
  }

  getHistoryOwnedSourceBytes(sourceSizeLookup) {
    if (typeof sourceSizeLookup !== 'function' || this.#currentIndex < 0) {
      return 0;
    }
    const activeIds = new Set();
    for (const page of this.#entries[this.#currentIndex].snapshot.pages) {
      if (page.kind === 'source' && page.sourceId) {
        activeIds.add(page.sourceId);
      }
    }
    let retainedBytes = 0;
    for (const id of this.getReferencedSourceIds()) {
      if (!activeIds.has(id)) {
        retainedBytes += sourceSizeLookup(id) || 0;
      }
    }
    return retainedBytes;
  }

  getReferencedAssetIds() {
    const ids = new Set();
    for (const entry of this.#entries) {
      for (const [, list] of entry.snapshot.contentObjects || []) {
        for (const obj of list) {
          if (obj.type === 'image' && obj.assetId) {
            ids.add(obj.assetId);
          }
        }
      }
      for (const cust of entry.snapshot.customizations || []) {
        if (cust.type === 'image-watermark' && cust.assetId) {
          ids.add(cust.assetId);
        }
      }
      for (const def of entry.snapshot.signatures?.definitions || []) {
        if (def.kind === 'image' && def.assetId) {
          ids.add(def.assetId);
        }
      }
      for (const [, list] of entry.snapshot.signatures?.placements || []) {
        for (const sig of list) {
          if (sig.kind === 'image' && sig.assetId) {
            ids.add(sig.assetId);
          }
        }
      }
    }
    return ids;
  }

  getHistoryOwnedAssetBytes(assetSizeLookup) {
    if (typeof assetSizeLookup !== 'function' || this.#currentIndex < 0) {
      return 0;
    }
    const activeIds = new Set();
    const currentSnap = this.#entries[this.#currentIndex].snapshot;
    for (const [, list] of currentSnap.contentObjects || []) {
      for (const obj of list) {
        if (obj.type === 'image' && obj.assetId) {
          activeIds.add(obj.assetId);
        }
      }
    }
    for (const cust of currentSnap.customizations || []) {
      if (cust.type === 'image-watermark' && cust.assetId) {
        activeIds.add(cust.assetId);
      }
    }
    for (const def of currentSnap.signatures?.definitions || []) {
      if (def.kind === 'image' && def.assetId) {
        activeIds.add(def.assetId);
      }
    }
    for (const [, list] of currentSnap.signatures?.placements || []) {
      for (const sig of list) {
        if (sig.kind === 'image' && sig.assetId) {
          activeIds.add(sig.assetId);
        }
      }
    }
    let retainedBytes = 0;
    for (const id of this.getReferencedAssetIds()) {
      if (!activeIds.has(id)) {
        retainedBytes += assetSizeLookup(id) || 0;
      }
    }
    return retainedBytes;
  }

  getMemoryUsage(sourceSizeLookup, assetSizeLookup) {
    const metadataBytes = this.getMetadataBytes();
    const retainedSourceBytes = this.getHistoryOwnedSourceBytes(sourceSizeLookup);
    const retainedAssetBytes = this.getHistoryOwnedAssetBytes(assetSizeLookup);
    return {
      metadataBytes,
      retainedSourceBytes,
      retainedAssetBytes,
      totalHistoryOwnedBytes: metadataBytes + retainedSourceBytes + retainedAssetBytes,
    };
  }

  isModifiedFromExportBaseline() {
    const current = this.getCurrentEntry();
    if (!current) {
      return false;
    }
    return current.stateKey !== this.#exportBaselineKey;
  }

  markExported() {
    const current = this.getCurrentEntry();
    if (current) {
      this.#exportBaselineKey = current.stateKey;
    }
  }

  record(snapshot, label, sourceSizeLookup, assetSizeLookup) {
    if (this.#currentIndex < 0) {
      this.initialize(snapshot, label);
      return true;
    }

    const frozen = freezeSnapshot(snapshot);
    const nextKey = computeDocumentStateKey(frozen);
    const current = this.#entries[this.#currentIndex];

    // Prevent duplicate history entries for no-op operations.
    if (current && current.stateKey === nextKey) {
      return false;
    }

    // Clear redo branch when a new edit follows an undo.
    if (this.#currentIndex < this.#entries.length - 1) {
      this.#entries = this.#entries.slice(0, this.#currentIndex + 1);
    }

    this.#entries.push({
      id: `hist-${this.#nextEntryId++}`,
      label: label || 'Edit document',
      timestamp: Date.now(),
      snapshot: frozen,
      stateKey: nextKey,
      metadataBytes: estimateSnapshotBytes(frozen),
    });
    this.#currentIndex = this.#entries.length - 1;

    this.#enforceLimits(sourceSizeLookup, assetSizeLookup);
    return true;
  }

  #enforceLimits(sourceSizeLookup, assetSizeLookup) {
    const maxTotalEntries = this.#maxDepth + 1;
    while (this.#entries.length > maxTotalEntries && this.#currentIndex > 0) {
      this.#entries.shift();
      this.#currentIndex--;
      this.#evictedCount++;
    }

    while (
      this.#entries.length > 1 &&
      this.#currentIndex > 0 &&
      this.getMemoryUsage(sourceSizeLookup, assetSizeLookup).totalHistoryOwnedBytes >
        this.#maxMemoryBytes
    ) {
      this.#entries.shift();
      this.#currentIndex--;
      this.#evictedCount++;
    }
  }

  undo() {
    if (!this.canUndo) {
      return null;
    }
    this.#currentIndex--;
    return cloneSnapshot(this.#entries[this.#currentIndex].snapshot);
  }

  redo() {
    if (!this.canRedo) {
      return null;
    }
    this.#currentIndex++;
    return cloneSnapshot(this.#entries[this.#currentIndex].snapshot);
  }

  restoreAt(index) {
    if (
      !Number.isInteger(index) ||
      index < 0 ||
      index >= this.#entries.length ||
      index === this.#currentIndex
    ) {
      return null;
    }
    this.#currentIndex = index;
    return cloneSnapshot(this.#entries[this.#currentIndex].snapshot);
  }

  clear() {
    this.#entries = [];
    this.#currentIndex = -1;
    this.#evictedCount = 0;
    this.#exportBaselineKey = null;
  }
}
