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
    expectedRawSha256: '5dc5d8d640a212c9d6184921ba103b186f50e0fed9ee716c53e6b312b400d747',
    bundled: true,
    license: OCR_MODEL_LICENSE,
  },
  {
    code: 'hin',
    name: 'Hindi',
    script: 'Devanagari',
    approxBytes: 1389692,
    rawBytes: 1651097,
    expectedSha256: 'f3b6a0d320df38d886178cdd727b90dbf9df3db053adb32bd9cf73f0463cda07',
    expectedRawSha256: '187d00e09ac523b0e7c8c3edf93050ffc1caa8083674fd637f6a493178c5caff',
    bundled: false,
  },
  {
    code: 'kan',
    name: 'Kannada',
    script: 'Kannada',
    approxBytes: 1914250,
    rawBytes: 3608633,
    expectedSha256: '3ce2f873f3a8371e82a85c204fcfae1635e01b5796be26df0610e6916cb54cf0',
    expectedRawSha256: '31eebac751c78e5ebd14340f694806c78852c37f24ce489d1f6dd4572ff2ab3e',
    bundled: false,
  },
  {
    code: 'tam',
    name: 'Tamil',
    script: 'Tamil',
    approxBytes: 1446167,
    rawBytes: 3353494,
    expectedSha256: '2c4b255ede87931cb56c20a5b2b8e2cda4913e34fb3e4957f9b9e04ea069ff21',
    expectedRawSha256: '84bd618771f88ac6611f257949b4807a1527563a499d79e38b921674465ae22e',
    bundled: false,
  },
  {
    code: 'tel',
    name: 'Telugu',
    script: 'Telugu',
    approxBytes: 1735518,
    rawBytes: 3315613,
    expectedSha256: '8b478895dfc1f5d6baee6f8e6cf84a873793dd8948124315437ff2dc38d49fe4',
    expectedRawSha256: 'eb4be5d1b62cc4be1669a7cda89855ec097a4cb698469aa176c0c9e44d2f6c72',
    bundled: false,
  },
  {
    code: 'mal',
    name: 'Malayalam',
    script: 'Malayalam',
    approxBytes: 2794667,
    rawBytes: 5953545,
    expectedSha256: 'a4a5b24474889dbbe9943bb3cb7b24819c1cd594f2f371340bba83c30fd81bf0',
    expectedRawSha256: '5d1177f46381dcb3b245d65c59a0bb299638b2ef43b857b34eef971fbc7f1f87',
    bundled: false,
  },
  {
    code: 'ben',
    name: 'Bengali',
    script: 'Bengali',
    approxBytes: 1373429,
    rawBytes: 1789844,
    expectedSha256: 'a7c1fd170b796d6b8d01b401d4bfcc54409f47b313a200e9e3756ce20d742725',
    expectedRawSha256: '0b3319da916ce374b1863955d1d61e2aebdebe37bf4e0dbfa59c8596f6d2e57f',
    bundled: false,
  },
  {
    code: 'mar',
    name: 'Marathi',
    script: 'Devanagari',
    approxBytes: 1966154,
    rawBytes: 3193203,
    expectedSha256: 'e4c20d649ab646e1d46da35f45d357eea25b7f28af4b0a7af3e205abaf6be788',
    expectedRawSha256: '7c1ad6bcd414d47f22445adf878509d57a9d1dd3565779b1db8d50fcd7db648d',
    bundled: false,
  },
  {
    code: 'guj',
    name: 'Gujarati',
    script: 'Gujarati',
    approxBytes: 1219824,
    rawBytes: 1963204,
    expectedSha256: 'f23bec3f02feca371fb37fe1733fca94881af376dc06ede6168ca54068f20efc',
    expectedRawSha256: 'e01a404f73030a18cfdfd08dc0c714f64dfb7c4bc1c5a84743b66d7fe4060b9b',
    bundled: false,
  },
  {
    code: 'pan',
    name: 'Punjabi',
    script: 'Gurmukhi',
    approxBytes: 1396216,
    rawBytes: 1698833,
    expectedSha256: '10624ae040eb967316fcb1a1843421786a48542b22ef2fdd50afc00de58d27b5',
    expectedRawSha256: '6c685b3dfff4f3b52c11b7db867302091a7c06f11d1f3495670d176638cb8149',
    bundled: false,
  },
  {
    code: 'urd',
    name: 'Urdu',
    script: 'Arabic',
    approxBytes: 1023740,
    rawBytes: 1398774,
    expectedSha256: '9e1860440339543c935fca7cee2ce5ac742b1d1249c4ba5982385ce19d23096f',
    expectedRawSha256: '18bf5caf8d79fdd0c2448e2516b8a2a4161d6bf704e62479f8a56f449e763471',
    bundled: false,
  },
  {
    code: 'ara',
    name: 'Arabic',
    script: 'Arabic',
    approxBytes: 1661906,
    rawBytes: 2495395,
    expectedSha256: 'f4746c44b02342dd5b3d4f0198000f47d7c49f1a229e63e0f436c0592dcd9639',
    expectedRawSha256: 'e7d6494e2ef249ee97ad151eb01e0e6ae3aaf429256442ad6af534862a2a8c0f',
    bundled: false,
  },
  {
    code: 'fra',
    name: 'French',
    script: 'Latin',
    approxBytes: 707406,
    rawBytes: 1248107,
    expectedSha256: 'd611139672b3752c7097e671e4a1d9209dfd37f2aeb081ef6487fba3351e9255',
    expectedRawSha256: 'bf83833fa957ff0076f6aa93f69e3bdf7b014dea829ea0c0d6be6b48a3ceef6d',
    bundled: false,
  },
  {
    code: 'deu',
    name: 'German',
    script: 'Latin',
    approxBytes: 1333102,
    rawBytes: 2070514,
    expectedSha256: '306c4280d0cbed46fbff727486bd43b92730181bae80f56941a091f363bdf28b',
    expectedRawSha256: 'a1b72cc25753eac167edfef5af4448a8dc34973503a2265c34c84520f896eb03',
    bundled: false,
  },
  {
    code: 'spa',
    name: 'Spanish',
    script: 'Latin',
    approxBytes: 2100190,
    rawBytes: 3379457,
    expectedSha256: '40be52f97b5d4eb7460073dc1f94cd546b27150333c0bf854ed7e7132db6bceb',
    expectedRawSha256: '0062377729b81cc268b1822f09eb1c08c09f3f7f1c6b422540b51555a7eeea70',
    bundled: false,
  },
  {
    code: 'por',
    name: 'Portuguese',
    script: 'Latin',
    approxBytes: 1392239,
    rawBytes: 2422444,
    expectedSha256: 'dacebc1386ddaaf8389f81094236cca0d690897cde693d48cbdaa881c86e2b4c',
    expectedRawSha256: '42fab1f017aedab69b92bdecc01bbb11166cd3b177575612ee860f8e2825ece0',
    bundled: false,
  },
  {
    code: 'rus',
    name: 'Russian',
    script: 'Cyrillic',
    approxBytes: 2679598,
    rawBytes: 5053706,
    expectedSha256: 'f51f5edc992249ff9b70a227b22f242dfa47b2b1bbc7ae0ea74908640c101f6a',
    expectedRawSha256: 'eb9be824435f6bb0f993925acb85fd842c8418d6db7613c818e749e619a1ad6d',
    bundled: false,
  },
  {
    code: 'chi_sim',
    name: 'Chinese Simplified',
    script: 'Han (Simplified)',
    approxBytes: 1718768,
    rawBytes: 2471033,
    expectedSha256: 'b8a23f10c7de500891eb458a8adc9cc58ab7f242f08b7d149f5e9aea4ad5db7c',
    expectedRawSha256: '9784f7c917c546424b690fcde708ce1f604a4393d08bb51ddab146d7d7c794e6',
    bundled: false,
  },
  {
    code: 'chi_tra',
    name: 'Chinese Traditional',
    script: 'Han (Traditional)',
    approxBytes: 1656239,
    rawBytes: 2368636,
    expectedSha256: '11fe2610dab05d8a880d02f193ce70203f4c4bbe061b987d5529a2c038a22743',
    expectedRawSha256: '6abfb87cce5db0d09624f16eedd8a0b24173718856121f721b6d1214193d4dab',
    bundled: false,
  },
  {
    code: 'jpn',
    name: 'Japanese',
    script: 'Japanese',
    approxBytes: 2030256,
    rawBytes: 3039374,
    expectedSha256: '2b63ebfbf1484de4a08ce53b29ef98a1c17658a93cbd38acb665d7d316d0be88',
    expectedRawSha256: '1a0175291ea145d4a66be681d1084496f10af938aacab247c5d40b31359a604e',
    bundled: false,
  },
  {
    code: 'kor',
    name: 'Korean',
    script: 'Hangul',
    approxBytes: 1572336,
    rawBytes: 2208378,
    expectedSha256: '78c21276ab14c9bb734d83be1055d9fe5469a4e7e977c51ad385be5737e61126',
    expectedRawSha256: 'ec1749377d49ac38fb3d3cd05dd5e2a53359d329f359762bc638a81132109992',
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
