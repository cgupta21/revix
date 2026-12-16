import { OCR_LIMITS } from './limits.js';

/**
 * Maps a bounding box from preprocessed+cropped image coordinates back to source image coordinates.
 */
export function mapPreprocessedBoxToSource(bbox, transform = {}) {
  if (!bbox) return { x0: 0, y0: 0, x1: 0, y1: 0 };
  const scale = Math.max(1, Number(transform.scale) || 1);
  const rot = (((Number(transform.rotateDeg) || 0) % 360) + 360) % 360;
  const deskewDeg = Number(transform.deskewDeg) || 0;
  const preW = Number(transform.preprocessedWidth) || 1;
  const preH = Number(transform.preprocessedHeight) || 1;
  const ox = Number(transform.offsetX) || 0;
  const oy = Number(transform.offsetY) || 0;

  const undeskewPoint = (px, py) => {
    if (Math.abs(deskewDeg) < 0.05) return { x: px, y: py };
    const rad = (deskewDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const cx = preW / 2;
    const cy = preH / 2;
    const dx = px - cx;
    const dy = py - cy;
    return {
      x: cos * dx + sin * dy + cx,
      y: -sin * dx + cos * dy + cy,
    };
  };

  // Un-rotate corners from rotated preprocessed space back to unrotated preprocessed space
  const unrotatePoint = (px, py) => {
    if (rot === 90) return { x: py, y: preW - px };
    if (rot === 180) return { x: preW - px, y: preH - py };
    if (rot === 270) return { x: preH - py, y: px };
    return { x: px, y: py };
  };

  const corners = [
    [Number(bbox.x0) || 0, Number(bbox.y0) || 0],
    [Number(bbox.x1) || 0, Number(bbox.y0) || 0],
    [Number(bbox.x0) || 0, Number(bbox.y1) || 0],
    [Number(bbox.x1) || 0, Number(bbox.y1) || 0],
  ].map(([x, y]) => {
    const ud = undeskewPoint(x, y);
    return unrotatePoint(ud.x, ud.y);
  });

  const minX = Math.min(...corners.map((p) => p.x)) / scale + ox;
  const minY = Math.min(...corners.map((p) => p.y)) / scale + oy;
  const maxX = Math.max(...corners.map((p) => p.x)) / scale + ox;
  const maxY = Math.max(...corners.map((p) => p.y)) / scale + oy;

  return {
    x0: Math.round(minX),
    y0: Math.round(minY),
    x1: Math.round(maxX),
    y1: Math.round(maxY),
  };
}

export function computeTextStats(text) {
  const str = String(text || '');
  const trimmed = str.trim();
  const words = trimmed ? trimmed.split(/\s+/).length : 0;
  const lines = str ? str.split(/\r?\n/).length : 0;
  return {
    words,
    characters: str.length,
    lines,
  };
}

export function normalizeOcrResult(raw, meta = {}) {
  const data = raw?.data || raw || {};
  const warnings = [...(meta.warnings || [])];
  let fullText = String(data.text || '').replace(/\r\n/g, '\n');

  if (fullText.length > OCR_LIMITS.maxRecognizedTextChars) {
    fullText = fullText.slice(0, OCR_LIMITS.maxRecognizedTextChars);
    warnings.push(
      `Recognized text exceeded ${OCR_LIMITS.maxRecognizedTextChars.toLocaleString()} characters and was truncated.`,
    );
  }

  const transform = meta.transform || {};
  const blocks = Array.isArray(data.blocks) ? data.blocks : [];
  const paragraphs = [];
  const lines = [];
  const words = [];

  const collectWord = (w) => {
    const conf = Number(w.confidence) || 0;
    const mapped = mapPreprocessedBoxToSource(w.bbox, transform);
    words.push({
      text: String(w.text || ''),
      confidence: Number(conf.toFixed(1)),
      lowConfidence: conf < OCR_LIMITS.lowConfidenceThreshold,
      bbox: mapped,
    });
  };

  if (Array.isArray(data.words) && data.words.length > 0) {
    for (const w of data.words) collectWord(w);
  }
  if (Array.isArray(data.lines) && data.lines.length > 0) {
    for (const ln of data.lines) {
      lines.push({
        text: String(ln.text || ''),
        confidence: Number((Number(ln.confidence) || 0).toFixed(1)),
        bbox: mapPreprocessedBoxToSource(ln.bbox, transform),
      });
    }
  }
  if (Array.isArray(data.paragraphs) && data.paragraphs.length > 0) {
    for (const p of data.paragraphs) {
      paragraphs.push({
        text: String(p.text || ''),
        confidence: Number((Number(p.confidence) || 0).toFixed(1)),
        bbox: mapPreprocessedBoxToSource(p.bbox, transform),
      });
    }
  } else if (blocks.length > 0) {
    // Tesseract.js v7 nests paragraphs -> lines -> words inside blocks when blocks output is enabled
    for (const blk of blocks) {
      for (const p of blk.paragraphs || []) {
        paragraphs.push({
          text: String(p.text || ''),
          confidence: Number((Number(p.confidence) || 0).toFixed(1)),
          bbox: mapPreprocessedBoxToSource(p.bbox, transform),
        });
        for (const ln of p.lines || []) {
          lines.push({
            text: String(ln.text || ''),
            confidence: Number((Number(ln.confidence) || 0).toFixed(1)),
            bbox: mapPreprocessedBoxToSource(ln.bbox, transform),
          });
          for (const w of ln.words || []) collectWord(w);
        }
      }
    }
  }

  const wordConfs = words.map((w) => w.confidence);
  const avgConfidence =
    wordConfs.length > 0
      ? Number((wordConfs.reduce((a, b) => a + b, 0) / wordConfs.length).toFixed(1))
      : Number((Number(data.confidence) || 0).toFixed(1));
  const lowConfidenceWords = words.filter((w) => w.lowConfidence);

  return {
    text: fullText,
    paragraphs,
    lines,
    words,
    confidence: avgConfidence,
    lowConfidenceCount: lowConfidenceWords.length,
    lowConfidenceThreshold: OCR_LIMITS.lowConfidenceThreshold,
    languages: meta.languages || ['eng'],
    psm: meta.psm || 'auto',
    sourceDimensions: meta.sourceDimensions || { width: 0, height: 0 },
    region: meta.region || null,
    durationMs: Math.max(0, Math.round(meta.durationMs || 0)),
    warnings,
  };
}
