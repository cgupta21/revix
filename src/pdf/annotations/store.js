import {
  ANNOTATION_LIMITS,
  clampAnnotationOpacity,
  clampStrokeWidth,
  normalizeHexColor,
} from './limits.js';
import { hitTestStroke, simplifyStrokePoints } from './strokes.js';

export class AnnotationError extends Error {
  constructor(code, message, cause) {
    super(message, cause ? { cause } : undefined);
    this.name = 'AnnotationError';
    this.code = code;
  }
}

function createId(prefix) {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
}

function freezeAnnotation(ann) {
  if (ann.type === 'ink') {
    return Object.freeze({
      ...ann,
      points: Object.freeze(ann.points.map((p) => Object.freeze({ ...p }))),
    });
  }
  if (
    ann.type === 'highlight' ||
    ann.type === 'underline' ||
    ann.type === 'strikethrough'
  ) {
    return Object.freeze({
      ...ann,
      quads: Object.freeze(ann.quads.map((q) => Object.freeze({ ...q }))),
    });
  }
  return Object.freeze({ ...ann });
}

function validateQuads(quads) {
  if (!Array.isArray(quads) || quads.length === 0) {
    throw new AnnotationError('invalid_quads', 'Text markup requires at least one quad.');
  }
  return quads.map((q) => {
    const x = Number(q?.x);
    const y = Number(q?.y);
    const width = Number(q?.width);
    const height = Number(q?.height);
    if (
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      !Number.isFinite(width) ||
      !Number.isFinite(height) ||
      width <= 0 ||
      height <= 0
    ) {
      throw new AnnotationError('invalid_quads', 'Invalid markup quadrilateral bounds.');
    }
    return {
      x: Math.round(x * 100) / 100,
      y: Math.round(y * 100) / 100,
      width: Math.round(width * 100) / 100,
      height: Math.round(height * 100) / 100,
    };
  });
}

function normalizeAnnotationSpec(
  pageId,
  spec,
  existingId = null,
  limits = ANNOTATION_LIMITS,
) {
  const type = spec?.type;
  const color = normalizeHexColor(spec?.color, '#ffc93c');
  const opacity = clampAnnotationOpacity(spec?.opacity ?? 1);
  const now = new Date().toISOString();

  const base = {
    id: existingId || createId('ann'),
    pageId,
    type,
    color,
    opacity,
    createdAt: spec?.createdAt || now,
    updatedAt: spec?.updatedAt || now,
  };

  if (type === 'ink') {
    const rawPoints = Array.isArray(spec.points) ? spec.points : [];
    const points = simplifyStrokePoints(rawPoints, 0.5, limits.maxPointsPerStroke);
    if (points.length < 1) {
      throw new AnnotationError(
        'invalid_stroke',
        'Stroke requires at least one finite point.',
      );
    }
    const subtype = ['pen', 'pencil', 'freehand-highlighter'].includes(spec.subtype)
      ? spec.subtype
      : 'pen';
    return freezeAnnotation({
      ...base,
      subtype,
      strokeWidth: clampStrokeWidth(spec.strokeWidth ?? 2, limits),
      points,
    });
  }

  if (type === 'highlight' || type === 'underline' || type === 'strikethrough') {
    const quads = validateQuads(spec.quads);
    const textSnippet = String(spec.textSnippet || '').slice(0, 200);
    return freezeAnnotation({
      ...base,
      strokeWidth: clampStrokeWidth(spec.strokeWidth ?? 1.5, limits),
      quads,
      textSnippet,
    });
  }

  if (type === 'note') {
    const x = Number(spec.x);
    const y = Number(spec.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      throw new AnnotationError(
        'invalid_note',
        'Sticky note requires finite coordinates.',
      );
    }
    const text = String(spec.text ?? '');
    if (text.length > limits.maxCommentLength) {
      throw new AnnotationError(
        'comment_limit',
        `Comment exceeds ${limits.maxCommentLength} characters.`,
      );
    }
    const author = String(spec.author || '').slice(0, limits.maxAuthorLength);
    return freezeAnnotation({
      ...base,
      x: Math.round(x * 100) / 100,
      y: Math.round(y * 100) / 100,
      text,
      author,
      collapsed: spec.collapsed !== undefined ? Boolean(spec.collapsed) : false,
    });
  }

  throw new AnnotationError('invalid_type', `Unsupported annotation type: ${type}`);
}

export function estimateAnnotationBytes(ann) {
  if (!ann) {
    return 0;
  }
  if (ann.type === 'ink') {
    return 160 + (ann.points?.length || 0) * 24;
  }
  if (
    ann.type === 'highlight' ||
    ann.type === 'underline' ||
    ann.type === 'strikethrough'
  ) {
    return 160 + (ann.quads?.length || 0) * 48 + (ann.textSnippet?.length || 0) * 2;
  }
  return 180 + (ann.text?.length || 0) * 2 + (ann.author?.length || 0) * 2;
}

export class AnnotationStore {
  #annotationsByPage = new Map();

  getTotalCount() {
    let total = 0;
    for (const list of this.#annotationsByPage.values()) {
      total += list.length;
    }
    return total;
  }

  getTotalPointCount() {
    let total = 0;
    for (const list of this.#annotationsByPage.values()) {
      for (const ann of list) {
        if (ann.type === 'ink') {
          total += ann.points.length;
        }
      }
    }
    return total;
  }

  getTotalMemoryBytes() {
    let total = 0;
    for (const list of this.#annotationsByPage.values()) {
      for (const ann of list) {
        total += estimateAnnotationBytes(ann);
      }
    }
    return total;
  }

  getPageAnnotations(pageId) {
    return (this.#annotationsByPage.get(pageId) || []).map((ann) => ({
      ...ann,
    }));
  }

  getAllAnnotations() {
    const all = [];
    for (const list of this.#annotationsByPage.values()) {
      for (const ann of list) {
        all.push({ ...ann });
      }
    }
    return all;
  }

  getAnnotation(pageId, annotationId) {
    const list = this.#annotationsByPage.get(pageId) || [];
    const found = list.find((item) => item.id === annotationId);
    return found ? { ...found } : null;
  }

  createAnnotation(pageId, spec, limits = ANNOTATION_LIMITS) {
    if (!pageId) {
      throw new AnnotationError('invalid_page', 'Target page ID is required.');
    }
    const list = this.#annotationsByPage.get(pageId) || [];
    if (list.length >= limits.maxAnnotationsPerPage) {
      throw new AnnotationError(
        'page_limit',
        `Page exceeds ${limits.maxAnnotationsPerPage}-annotation limit.`,
      );
    }
    if (this.getTotalCount() >= limits.maxAnnotationsPerDocument) {
      throw new AnnotationError(
        'document_limit',
        `Document exceeds ${limits.maxAnnotationsPerDocument}-annotation limit.`,
      );
    }

    const ann = normalizeAnnotationSpec(pageId, spec, null, limits);
    if (
      ann.type === 'ink' &&
      this.getTotalPointCount() + ann.points.length > limits.maxAggregatePoints
    ) {
      throw new AnnotationError(
        'point_limit',
        `Drawing exceeds ${limits.maxAggregatePoints} aggregate stroke points.`,
      );
    }
    if (
      this.getTotalMemoryBytes() + estimateAnnotationBytes(ann) >
      limits.maxAnnotationMemoryBytes
    ) {
      throw new AnnotationError(
        'memory_limit',
        'Annotations exceed configured memory limit.',
      );
    }

    this.#annotationsByPage.set(pageId, [...list, ann]);
    return { ...ann };
  }

  updateAnnotation(pageId, annotationId, patch, limits = ANNOTATION_LIMITS) {
    const list = this.#annotationsByPage.get(pageId) || [];
    const idx = list.findIndex((item) => item.id === annotationId);
    if (idx === -1) {
      throw new AnnotationError('not_found', 'Annotation not found on page.');
    }
    const updated = normalizeAnnotationSpec(
      pageId,
      {
        ...list[idx],
        ...patch,
        createdAt: list[idx].createdAt,
        updatedAt: new Date().toISOString(),
      },
      annotationId,
      limits,
    );
    const next = list.slice();
    next[idx] = updated;
    this.#annotationsByPage.set(pageId, next);
    return { ...updated };
  }

  deleteAnnotations(pageId, ids) {
    const idSet = new Set(ids);
    const list = this.#annotationsByPage.get(pageId) || [];
    const remaining = list.filter((item) => !idSet.has(item.id));
    if (remaining.length) {
      this.#annotationsByPage.set(pageId, remaining);
    } else {
      this.#annotationsByPage.delete(pageId);
    }
    return list.length - remaining.length;
  }

  eraseStrokeAt(pageId, pdfPoint, tolerancePt = 8) {
    const list = this.#annotationsByPage.get(pageId) || [];
    // Hit test from top-most stroke down.
    for (let i = list.length - 1; i >= 0; i--) {
      if (hitTestStroke(list[i], pdfPoint, tolerancePt)) {
        const target = list[i];
        this.deleteAnnotations(pageId, [target.id]);
        return target;
      }
    }
    return null;
  }

  duplicatePageAnnotations(sourcePageId, targetPageId) {
    const list = this.#annotationsByPage.get(sourcePageId) || [];
    if (!list.length) {
      return [];
    }
    const cloned = list.map((ann) => normalizeAnnotationSpec(targetPageId, ann, null));
    this.#annotationsByPage.set(targetPageId, cloned);
    return cloned.map((item) => ({ ...item }));
  }

  removePageAnnotations(pageId) {
    this.#annotationsByPage.delete(pageId);
  }

  transformPageAnnotations(pageId, m) {
    const list = this.#annotationsByPage.get(pageId);
    if (!list || !list.length || !m) {
      return;
    }
    const uniformScale = (Math.abs(m.scaleX) + Math.abs(m.scaleY)) / 2;
    const next = list.map((ann) => {
      if (ann.type === 'ink') {
        return normalizeAnnotationSpec(
          pageId,
          {
            ...ann,
            strokeWidth: Math.max(
              ANNOTATION_LIMITS.minStrokeWidth,
              Math.min(ANNOTATION_LIMITS.maxStrokeWidth, ann.strokeWidth * uniformScale),
            ),
            points: ann.points.map((pt) => ({
              x: pt.x * m.scaleX + m.translateX,
              y: pt.y * m.scaleY + m.translateY,
            })),
          },
          ann.id,
        );
      }
      if (
        ann.type === 'highlight' ||
        ann.type === 'underline' ||
        ann.type === 'strikethrough'
      ) {
        return normalizeAnnotationSpec(
          pageId,
          {
            ...ann,
            strokeWidth: Math.max(
              ANNOTATION_LIMITS.minStrokeWidth,
              Math.min(ANNOTATION_LIMITS.maxStrokeWidth, ann.strokeWidth * uniformScale),
            ),
            quads: ann.quads.map((q) => ({
              x: q.x * m.scaleX + m.translateX,
              y: q.y * m.scaleY + m.translateY,
              width: Math.max(1, q.width * Math.abs(m.scaleX)),
              height: Math.max(1, q.height * Math.abs(m.scaleY)),
            })),
          },
          ann.id,
        );
      }
      if (ann.type === 'note') {
        return normalizeAnnotationSpec(
          pageId,
          {
            ...ann,
            x: ann.x * m.scaleX + m.translateX,
            y: ann.y * m.scaleY + m.translateY,
          },
          ann.id,
        );
      }
      return ann;
    });
    this.#annotationsByPage.set(pageId, next);
  }

  getSnapshot() {
    const entries = [];
    for (const [pageId, list] of this.#annotationsByPage.entries()) {
      entries.push([pageId, list.map((ann) => freezeAnnotation(ann))]);
    }
    return entries;
  }

  restoreSnapshot(entries) {
    this.#annotationsByPage.clear();
    if (!Array.isArray(entries)) {
      return;
    }
    for (const [pageId, list] of entries) {
      if (Array.isArray(list) && list.length > 0) {
        this.#annotationsByPage.set(
          pageId,
          list.map((ann) => freezeAnnotation(ann)),
        );
      }
    }
  }

  destroy() {
    this.#annotationsByPage.clear();
  }
}
