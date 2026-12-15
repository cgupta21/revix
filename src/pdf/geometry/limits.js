export const GEOMETRY_LIMITS = {
  minPageSizePt: 36,
  maxPageSizePt: 14400,
  minTransformScale: 0.05,
  maxTransformScale: 20,
  autoCropMaxDimensionPx: 600,
  defaultWhitespaceTolerance: 18,
  defaultCropPaddingPt: 12,
};

export const PAGE_SIZE_PRESETS = {
  original: { label: 'Original size', width: null, height: null },
  a3: { label: 'A3 (297 × 420 mm)', width: 841.89, height: 1190.55 },
  a4: { label: 'A4 (210 × 297 mm)', width: 595.28, height: 841.89 },
  a5: { label: 'A5 (148 × 210 mm)', width: 419.53, height: 595.28 },
  letter: { label: 'US Letter (8.5 × 11 in)', width: 612, height: 792 },
  legal: { label: 'US Legal (8.5 × 14 in)', width: 612, height: 1008 },
  tabloid: { label: 'Tabloid (11 × 17 in)', width: 792, height: 1224 },
  custom: { label: 'Custom', width: null, height: null },
};

export const UNIT_FACTORS = {
  pt: 1,
  mm: 72 / 25.4,
  cm: 72 / 2.54,
  in: 72,
};

export function convertToPoints(value, unit = 'pt') {
  const num = Number(value);
  const factor = UNIT_FACTORS[unit];
  if (!Number.isFinite(num) || !factor) {
    return Number.NaN;
  }
  return num * factor;
}

export function convertFromPoints(points, unit = 'pt', decimals = 2) {
  const num = Number(points);
  const factor = UNIT_FACTORS[unit] || 1;
  if (!Number.isFinite(num)) {
    return 0;
  }
  const factor10 = 10 ** decimals;
  return Math.round((num / factor) * factor10) / factor10;
}

export function resolvePresetDimensions(
  presetKey,
  orientation = 'portrait',
  originalBox = null,
) {
  let width;
  let height;
  if (presetKey === 'original' && originalBox) {
    width = originalBox.width;
    height = originalBox.height;
  } else {
    const preset = PAGE_SIZE_PRESETS[presetKey];
    if (!preset || !preset.width || !preset.height) {
      return null;
    }
    width = preset.width;
    height = preset.height;
  }
  if (orientation === 'landscape') {
    return { width: Math.max(width, height), height: Math.min(width, height) };
  }
  return { width: Math.min(width, height), height: Math.max(width, height) };
}
