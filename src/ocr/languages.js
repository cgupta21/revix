export const OCR_MODEL_SOURCE_BASE = 'https://cdn.jsdelivr.net/npm/@tesseract.js-data';
export const OCR_MODEL_DATA_VERSION = '1.0.0';
export const OCR_MODEL_VARIANT = '4.0.0_best_int';
export const OCR_MODEL_LICENSE = 'Apache-2.0';

export const OCR_LANGUAGES = Object.freeze([
  {
    code: 'eng',
    name: 'English',
    script: 'Latin',
    approxBytes: 2_952_873,
    rawBytes: 5_199_098,
    expectedSha256: '45b4cb346724ac1774f1c36f42f182b887bcdb28ebe63e6fff90ac41f3fcff91',
    bundled: true,
    license: OCR_MODEL_LICENSE,
  },
  {
    code: 'hin',
    name: 'Hindi',
    script: 'Devanagari',
    approxBytes: 2_600_000,
    bundled: false,
  },
  {
    code: 'kan',
    name: 'Kannada',
    script: 'Kannada',
    approxBytes: 3_100_000,
    bundled: false,
  },
  { code: 'tam', name: 'Tamil', script: 'Tamil', approxBytes: 2_800_000, bundled: false },
  {
    code: 'tel',
    name: 'Telugu',
    script: 'Telugu',
    approxBytes: 2_700_000,
    bundled: false,
  },
  {
    code: 'mal',
    name: 'Malayalam',
    script: 'Malayalam',
    approxBytes: 3_000_000,
    bundled: false,
  },
  {
    code: 'ben',
    name: 'Bengali',
    script: 'Bengali',
    approxBytes: 2_700_000,
    bundled: false,
  },
  {
    code: 'mar',
    name: 'Marathi',
    script: 'Devanagari',
    approxBytes: 2_400_000,
    bundled: false,
  },
  {
    code: 'guj',
    name: 'Gujarati',
    script: 'Gujarati',
    approxBytes: 2_500_000,
    bundled: false,
  },
  {
    code: 'pan',
    name: 'Punjabi',
    script: 'Gurmukhi',
    approxBytes: 2_300_000,
    bundled: false,
  },
  { code: 'urd', name: 'Urdu', script: 'Arabic', approxBytes: 2_900_000, bundled: false },
  {
    code: 'ara',
    name: 'Arabic',
    script: 'Arabic',
    approxBytes: 3_200_000,
    bundled: false,
  },
  {
    code: 'fra',
    name: 'French',
    script: 'Latin',
    approxBytes: 2_400_000,
    bundled: false,
  },
  {
    code: 'deu',
    name: 'German',
    script: 'Latin',
    approxBytes: 2_500_000,
    bundled: false,
  },
  {
    code: 'spa',
    name: 'Spanish',
    script: 'Latin',
    approxBytes: 2_400_000,
    bundled: false,
  },
  {
    code: 'por',
    name: 'Portuguese',
    script: 'Latin',
    approxBytes: 2_300_000,
    bundled: false,
  },
  {
    code: 'rus',
    name: 'Russian',
    script: 'Cyrillic',
    approxBytes: 3_400_000,
    bundled: false,
  },
  {
    code: 'chi_sim',
    name: 'Chinese Simplified',
    script: 'Han (Simplified)',
    approxBytes: 4_800_000,
    bundled: false,
  },
  {
    code: 'chi_tra',
    name: 'Chinese Traditional',
    script: 'Han (Traditional)',
    approxBytes: 4_900_000,
    bundled: false,
  },
  {
    code: 'jpn',
    name: 'Japanese',
    script: 'Japanese',
    approxBytes: 4_600_000,
    bundled: false,
  },
  {
    code: 'kor',
    name: 'Korean',
    script: 'Hangul',
    approxBytes: 3_800_000,
    bundled: false,
  },
]);

const LANGUAGE_MAP = new Map(OCR_LANGUAGES.map((l) => [l.code, l]));

export function getLanguageByCode(code) {
  return LANGUAGE_MAP.get(String(code || '').trim()) || null;
}

export function searchLanguages(query = '') {
  const q = String(query || '')
    .trim()
    .toLowerCase();
  if (!q) return [...OCR_LANGUAGES];
  return OCR_LANGUAGES.filter(
    (l) =>
      l.name.toLowerCase().includes(q) ||
      l.code.toLowerCase().includes(q) ||
      l.script.toLowerCase().includes(q),
  );
}

export function getApprovedModelUrl(code) {
  const entry = getLanguageByCode(code);
  if (!entry) return null;
  if (entry.bundled && entry.code === 'eng') {
    return '/ocr/lang/eng.traineddata.gz';
  }
  return `${OCR_MODEL_SOURCE_BASE}/${entry.code}@${OCR_MODEL_DATA_VERSION}/${OCR_MODEL_VARIANT}/${entry.code}.traineddata.gz`;
}

export function isApprovedModelUrl(url, code, currentOrigin = null) {
  const expected = getApprovedModelUrl(code);
  if (!expected || typeof url !== 'string') return false;
  if (url === expected) return true;
  if (expected.startsWith('/')) {
    const resolvedOrigin =
      currentOrigin ??
      (typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin
        : null);
    if (!resolvedOrigin) return false;
    try {
      const parsed = new URL(url);
      return (
        parsed.origin === resolvedOrigin &&
        parsed.pathname === expected &&
        !parsed.search &&
        !parsed.hash
      );
    } catch {
      return false;
    }
  }
  return false;
}

export function normalizeLanguageSelection(codes) {
  const list = Array.isArray(codes) ? codes : [codes];
  const valid = [];
  for (const c of list) {
    const entry = getLanguageByCode(c);
    if (entry && !valid.includes(entry.code)) {
      valid.push(entry.code);
    }
  }
  if (valid.length === 0) valid.push('eng');
  return valid;
}

export function formatLanguageSpec(codes) {
  return normalizeLanguageSelection(codes).join('+');
}
