import { IMAGE_LIMITS } from './limits.js';

export class ImageHistory {
  constructor(limits = IMAGE_LIMITS) {
    this.maxDepth = limits.maxHistoryDepth;
    this.maxMemoryBytes = limits.maxHistoryMemoryBytes;
    this.entries = [];
    this.cursor = -1;
    this.exportBaselineIndex = -1;
    this.evictedCount = 0;
  }

  get canUndo() {
    return this.cursor > 0;
  }

  get canRedo() {
    return this.cursor >= 0 && this.cursor < this.entries.length - 1;
  }

  get hasUnsavedChanges() {
    return this.cursor >= 0 && this.cursor !== this.exportBaselineIndex;
  }

  get totalMemoryBytes() {
    let sum = 0;
    for (const entry of this.entries) {
      sum += entry.estimatedBytes || 0;
    }
    return sum;
  }

  initialize(initialSnapshot, label = 'Open image') {
    this.entries = [
      {
        label,
        snapshot: initialSnapshot,
        estimatedBytes: estimateSnapshotBytes(initialSnapshot),
      },
    ];
    this.cursor = 0;
    this.exportBaselineIndex = 0;
    this.evictedCount = 0;
  }

  push(label, snapshot) {
    if (this.cursor < this.entries.length - 1) {
      if (this.exportBaselineIndex > this.cursor) {
        this.exportBaselineIndex = -1;
      }
      this.entries = this.entries.slice(0, this.cursor + 1);
    }

    const estimatedBytes = estimateSnapshotBytes(snapshot);
    this.entries.push({ label, snapshot, estimatedBytes });
    this.cursor = this.entries.length - 1;
    this.#enforceLimits();
  }

  undo() {
    if (!this.canUndo) {
      return null;
    }
    this.cursor--;
    return this.entries[this.cursor].snapshot;
  }

  redo() {
    if (!this.canRedo) {
      return null;
    }
    this.cursor++;
    return this.entries[this.cursor].snapshot;
  }

  markExported() {
    this.exportBaselineIndex = this.cursor;
  }

  getSummary() {
    return {
      depth: this.entries.length,
      cursor: this.cursor,
      canUndo: this.canUndo,
      canRedo: this.canRedo,
      hasUnsavedChanges: this.hasUnsavedChanges,
      totalMemoryBytes: this.totalMemoryBytes,
      evictedCount: this.evictedCount,
      labels: this.entries.map((e, index) => ({
        index,
        label: e.label,
        active: index === this.cursor,
      })),
    };
  }

  clear() {
    this.entries = [];
    this.cursor = -1;
    this.exportBaselineIndex = -1;
    this.evictedCount = 0;
  }

  #enforceLimits() {
    // Keep at least 1 entry (current state) even if a single snapshot is large
    while (
      this.entries.length > 2 &&
      (this.entries.length > this.maxDepth || this.totalMemoryBytes > this.maxMemoryBytes)
    ) {
      this.entries.shift();
      this.cursor--;
      this.evictedCount++;
      if (this.exportBaselineIndex > 0) {
        this.exportBaselineIndex--;
      } else if (this.exportBaselineIndex === 0) {
        this.exportBaselineIndex = -1;
      }
    }
  }
}

function estimateSnapshotBytes(snapshot) {
  if (!snapshot) return 0;
  let bytes = 512;
  for (const layer of snapshot.layers || []) {
    bytes += 256;
    // Count only non-shared/patched raster buffers or stroke/object data
    if (layer.rasterPatchBytes) {
      bytes += layer.rasterPatchBytes;
    }
    for (const stroke of layer.strokes || []) {
      bytes += 64 + (stroke.points?.length || 0) * 16;
    }
    bytes += (layer.objects?.length || 0) * 256;
  }
  return bytes;
}
