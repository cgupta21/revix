export const ANNOTATION_LIMITS = {
  maxAnnotationsPerPage: 250,
  maxAnnotationsPerDocument: 2000,
  maxPointsPerStroke: 4000,
  maxAggregatePoints: 100_000,
  maxCommentLength: 4000,
  maxAuthorLength: 120,
  maxAnnotationMemoryBytes: 32 * 1024 * 1024,
  minStrokeWidth: 0.5,
  maxStrokeWidth: 32,
};

export const ANNOTATION_TOOLS = [
  'select',
  'pen',
  'pencil',
  'freehand-highlighter',
  'highlight',
  'underline',
  'strikethrough',
  'note',
  'eraser',
];

export const TOOL_DEFAULTS = {
  pen: { color: '#2b2d21', strokeWidth: 2.5, opacity: 1 },
  pencil: { color: '#4a4d3f', strokeWidth: 1.5, opacity: 0.85 },
  'freehand-highlighter': { color: '#ffc93c', strokeWidth: 14, opacity: 0.35 },
  highlight: { color: '#ffc93c', strokeWidth: 1, opacity: 0.35 },
  underline: { color: '#d97757', strokeWidth: 1.5, opacity: 0.95 },
  strikethrough: { color: '#d9534f', strokeWidth: 1.5, opacity: 0.95 },
  note: { color: '#ffc93c', strokeWidth: 1, opacity: 1 },
};

export function isValidHexColor(value) {
  return /^#[0-9a-fA-F]{6}$/.test(String(value || '').trim());
}

export function normalizeHexColor(value, fallback = '#ffc93c') {
  const cleaned = String(value || '').trim();
  if (/^#[0-9a-fA-F]{6}$/.test(cleaned)) {
    return cleaned.toLowerCase();
  }
  if (/^#[0-9a-fA-F]{3}$/.test(cleaned)) {
    const [, r, g, b] = cleaned;
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return fallback;
}

export function clampStrokeWidth(value, limits = ANNOTATION_LIMITS) {
  const num = Number(value);
  if (!Number.isFinite(num)) {
    return 2;
  }
  return Math.max(limits.minStrokeWidth, Math.min(limits.maxStrokeWidth, num));
}

export function clampAnnotationOpacity(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) {
    return 1;
  }
  return Math.max(0.05, Math.min(1, num));
}
