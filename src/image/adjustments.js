export const DEFAULT_ADJUSTMENTS = Object.freeze({
  brightness: 0,
  contrast: 0,
  saturation: 0,
  exposure: 0,
  temperature: 0,
  gamma: 1,
  highlights: 0,
  shadows: 0,
});

export const ADJUSTMENT_BOUNDS = Object.freeze({
  brightness: { min: -100, max: 100, step: 1, default: 0 },
  contrast: { min: -100, max: 100, step: 1, default: 0 },
  saturation: { min: -100, max: 100, step: 1, default: 0 },
  exposure: { min: -100, max: 100, step: 1, default: 0 },
  temperature: { min: -100, max: 100, step: 1, default: 0 },
  gamma: { min: 0.2, max: 3.0, step: 0.05, default: 1 },
  highlights: { min: -100, max: 100, step: 1, default: 0 },
  shadows: { min: -100, max: 100, step: 1, default: 0 },
});

export const FILTER_TYPES = Object.freeze([
  'grayscale',
  'sepia',
  'invert',
  'blur',
  'sharpen',
]);

function clampByte(v) {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

function clampVal(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) {
    return fallback;
  }
  return Math.max(min, Math.min(max, num));
}

export function normalizeAdjustments(adj = {}) {
  return {
    brightness: clampVal(adj.brightness, -100, 100, 0),
    contrast: clampVal(adj.contrast, -100, 100, 0),
    saturation: clampVal(adj.saturation, -100, 100, 0),
    exposure: clampVal(adj.exposure, -100, 100, 0),
    temperature: clampVal(adj.temperature, -100, 100, 0),
    gamma: clampVal(adj.gamma, 0.2, 3.0, 1),
    highlights: clampVal(adj.highlights, -100, 100, 0),
    shadows: clampVal(adj.shadows, -100, 100, 0),
  };
}

export function isDefaultAdjustments(adj) {
  const n = normalizeAdjustments(adj);
  return (
    n.brightness === 0 &&
    n.contrast === 0 &&
    n.saturation === 0 &&
    n.exposure === 0 &&
    n.temperature === 0 &&
    Math.abs(n.gamma - 1) < 0.001 &&
    n.highlights === 0 &&
    n.shadows === 0
  );
}

export function applyAdjustmentsToRgba(srcRgba, dstRgba, width, height, adjustments) {
  const len = width * height * 4;
  const adj = normalizeAdjustments(adjustments);
  if (isDefaultAdjustments(adj)) {
    if (dstRgba !== srcRgba) {
      dstRgba.set(srcRgba.subarray(0, len));
    }
    return dstRgba;
  }

  const brightnessOffset = (adj.brightness / 100) * 128;
  const contrastFactor =
    adj.contrast >= 0 ? 1 + (adj.contrast / 100) * 1.5 : 1 + (adj.contrast / 100) * 0.85;
  const exposureMult = Math.pow(2, adj.exposure / 50);
  const satFactor = 1 + adj.saturation / 100;
  const tempShift = (adj.temperature / 100) * 45;
  const invGamma = 1 / adj.gamma;
  const hiShift = (adj.highlights / 100) * 64;
  const shShift = (adj.shadows / 100) * 64;

  // Precompute 256-entry gamma LUT for speed and determinism
  const gammaLut = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    gammaLut[i] = Math.pow(i / 255, invGamma) * 255;
  }

  for (let i = 0; i < len; i += 4) {
    const a = srcRgba[i + 3];
    if (a === 0) {
      dstRgba[i] = srcRgba[i];
      dstRgba[i + 1] = srcRgba[i + 1];
      dstRgba[i + 2] = srcRgba[i + 2];
      dstRgba[i + 3] = 0;
      continue;
    }

    let r = srcRgba[i] * exposureMult;
    let g = srcRgba[i + 1] * exposureMult;
    let b = srcRgba[i + 2] * exposureMult;

    // Brightness
    r += brightnessOffset;
    g += brightnessOffset;
    b += brightnessOffset;

    // Contrast around midpoint 128
    r = (r - 128) * contrastFactor + 128;
    g = (g - 128) * contrastFactor + 128;
    b = (b - 128) * contrastFactor + 128;

    // Temperature (warm +R/-B, cool -R/+B)
    r += tempShift;
    b -= tempShift;

    // Highlights & Shadows based on luminance
    const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    const clampedLum = lum < 0 ? 0 : lum > 1 ? 1 : lum;
    const hiWeight = clampedLum * clampedLum;
    const shWeight = (1 - clampedLum) * (1 - clampedLum);
    const toneDelta = hiShift * hiWeight + shShift * shWeight;
    r += toneDelta;
    g += toneDelta;
    b += toneDelta;

    // Saturation
    const gray = 0.299 * r + 0.587 * g + 0.114 * b;
    r = gray + (r - gray) * satFactor;
    g = gray + (g - gray) * satFactor;
    b = gray + (b - gray) * satFactor;

    // Gamma via clamped LUT
    const ri = r < 0 ? 0 : r > 255 ? 255 : Math.round(r);
    const gi = g < 0 ? 0 : g > 255 ? 255 : Math.round(g);
    const bi = b < 0 ? 0 : b > 255 ? 255 : Math.round(b);

    dstRgba[i] = clampByte(gammaLut[ri]);
    dstRgba[i + 1] = clampByte(gammaLut[gi]);
    dstRgba[i + 2] = clampByte(gammaLut[bi]);
    dstRgba[i + 3] = a;
  }

  return dstRgba;
}

export function createFilterItem(type, { id, enabled = true, intensity = 100 } = {}) {
  if (!FILTER_TYPES.includes(type)) {
    throw new Error(`Unsupported filter type: ${type}`);
  }
  const clampedIntensity =
    type === 'blur' ? clampVal(intensity, 1, 12, 3) : clampVal(intensity, 0, 100, 100);
  return {
    id: id || `flt_${Math.random().toString(36).slice(2, 9)}`,
    type,
    enabled: Boolean(enabled),
    intensity: clampedIntensity,
  };
}

function applyBoxBlurPass(src, dst, width, height, radius) {
  const r = Math.max(1, Math.min(12, Math.round(radius)));
  const temp = new Uint8ClampedArray(src.length);

  // Horizontal pass
  for (let y = 0; y < height; y++) {
    const rowOffset = y * width * 4;
    for (let x = 0; x < width; x++) {
      let sr = 0;
      let sg = 0;
      let sb = 0;
      let sa = 0;
      let count = 0;
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(width - 1, x + r);
      for (let kx = x0; kx <= x1; kx++) {
        const idx = rowOffset + kx * 4;
        sr += src[idx];
        sg += src[idx + 1];
        sb += src[idx + 2];
        sa += src[idx + 3];
        count++;
      }
      const outIdx = rowOffset + x * 4;
      temp[outIdx] = sr / count;
      temp[outIdx + 1] = sg / count;
      temp[outIdx + 2] = sb / count;
      temp[outIdx + 3] = sa / count;
    }
  }

  // Vertical pass
  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - r);
    const y1 = Math.min(height - 1, y + r);
    for (let x = 0; x < width; x++) {
      let sr = 0;
      let sg = 0;
      let sb = 0;
      let sa = 0;
      let count = 0;
      for (let ky = y0; ky <= y1; ky++) {
        const idx = (ky * width + x) * 4;
        sr += temp[idx];
        sg += temp[idx + 1];
        sb += temp[idx + 2];
        sa += temp[idx + 3];
        count++;
      }
      const outIdx = (y * width + x) * 4;
      dst[outIdx] = sr / count;
      dst[outIdx + 1] = sg / count;
      dst[outIdx + 2] = sb / count;
      dst[outIdx + 3] = src[outIdx + 3];
    }
  }
}

function applySharpenPass(src, dst, width, height, intensity) {
  const amount = clampVal(intensity, 0, 100, 50) / 100;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      if (src[idx + 3] === 0) {
        dst[idx] = src[idx];
        dst[idx + 1] = src[idx + 1];
        dst[idx + 2] = src[idx + 2];
        dst[idx + 3] = 0;
        continue;
      }
      const up = (Math.max(0, y - 1) * width + x) * 4;
      const down = (Math.min(height - 1, y + 1) * width + x) * 4;
      const left = (y * width + Math.max(0, x - 1)) * 4;
      const right = (y * width + Math.min(width - 1, x + 1)) * 4;
      for (let c = 0; c < 3; c++) {
        const sharp =
          5 * src[idx + c] - src[up + c] - src[down + c] - src[left + c] - src[right + c];
        dst[idx + c] = clampByte(src[idx + c] + (sharp - src[idx + c]) * amount);
      }
      dst[idx + 3] = src[idx + 3];
    }
  }
}

export function applyFilterStackToRgba(
  srcRgba,
  width,
  height,
  filters = [],
  { previewScale = 1 } = {},
) {
  const len = width * height * 4;
  let current = new Uint8ClampedArray(srcRgba.subarray(0, len));
  const enabledFilters = (filters || []).filter((f) => f && f.enabled);
  if (!enabledFilters.length) {
    return current;
  }

  let scratch = new Uint8ClampedArray(len);

  for (const filter of enabledFilters) {
    const t = clampVal(filter.intensity, 0, 100, 100) / 100;
    if (filter.type === 'grayscale') {
      for (let i = 0; i < len; i += 4) {
        const gray = 0.299 * current[i] + 0.587 * current[i + 1] + 0.114 * current[i + 2];
        scratch[i] = clampByte(current[i] + (gray - current[i]) * t);
        scratch[i + 1] = clampByte(current[i + 1] + (gray - current[i + 1]) * t);
        scratch[i + 2] = clampByte(current[i + 2] + (gray - current[i + 2]) * t);
        scratch[i + 3] = current[i + 3];
      }
      [current, scratch] = [scratch, current];
    } else if (filter.type === 'sepia') {
      for (let i = 0; i < len; i += 4) {
        const r = current[i];
        const g = current[i + 1];
        const b = current[i + 2];
        const sr = 0.393 * r + 0.769 * g + 0.189 * b;
        const sg = 0.349 * r + 0.686 * g + 0.168 * b;
        const sb = 0.272 * r + 0.534 * g + 0.131 * b;
        scratch[i] = clampByte(r + (sr - r) * t);
        scratch[i + 1] = clampByte(g + (sg - g) * t);
        scratch[i + 2] = clampByte(b + (sb - b) * t);
        scratch[i + 3] = current[i + 3];
      }
      [current, scratch] = [scratch, current];
    } else if (filter.type === 'invert') {
      for (let i = 0; i < len; i += 4) {
        scratch[i] = clampByte(current[i] + (255 - current[i] - current[i]) * t);
        scratch[i + 1] = clampByte(
          current[i + 1] + (255 - current[i + 1] - current[i + 1]) * t,
        );
        scratch[i + 2] = clampByte(
          current[i + 2] + (255 - current[i + 2] - current[i + 2]) * t,
        );
        scratch[i + 3] = current[i + 3];
      }
      [current, scratch] = [scratch, current];
    } else if (filter.type === 'blur') {
      const scaledRadius = Math.max(1, Math.round(filter.intensity * previewScale));
      applyBoxBlurPass(current, scratch, width, height, scaledRadius);
      [current, scratch] = [scratch, current];
    } else if (filter.type === 'sharpen') {
      applySharpenPass(current, scratch, width, height, filter.intensity);
      [current, scratch] = [scratch, current];
    }
  }

  return current;
}
