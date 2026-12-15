export const EDITOR_LIMITS = {
  maxObjectsPerPage: 200,
  maxObjectsPerDocument: 1000,
  maxTextLength: 10_000,
  maxImageFileBytes: 20 * 1024 * 1024,
  maxImageDimension: 4096,
  maxImagePixels: 16_000_000,
  maxAssetsAggregateBytes: 64 * 1024 * 1024,
  minObjectSizePt: 8,
};

export const EDITOR_TOOLS = [
  'select',
  'text',
  'image',
  'rect',
  'rounded-rect',
  'ellipse',
  'line',
  'arrow',
];

export const FONT_FAMILIES = {
  helvetica: {
    label: 'Helvetica',
    cssFamily: 'Helvetica, Arial, sans-serif',
  },
  times: {
    label: 'Times',
    cssFamily: '"Times New Roman", Times, serif',
  },
  courier: {
    label: 'Courier',
    cssFamily: '"Courier New", Courier, monospace',
  },
};

export function clampOpacity(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    return 1;
  }
  return Math.max(0.05, Math.min(1, numeric));
}

export function hexToRgb01(hex) {
  const cleaned = String(hex || '#000000')
    .replace('#', '')
    .trim();
  const full =
    cleaned.length === 3
      ? cleaned
          .split('')
          .map((ch) => ch + ch)
          .join('')
      : cleaned.padEnd(6, '0').slice(0, 6);
  const intVal = Number.parseInt(full, 16);
  if (!Number.isFinite(intVal)) {
    return { r: 0, g: 0, b: 0 };
  }
  return {
    r: ((intVal >> 16) & 255) / 255,
    g: ((intVal >> 8) & 255) / 255,
    b: (intVal & 255) / 255,
  };
}

// WinAnsi (CP1252) check for PDF Standard 14 fonts so unsupported glyphs are flagged.
const WIN_ANSI_EXTRAS = new Set([
  0x20ac, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160, 0x2039,
  0x0152, 0x017d, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x02dc, 0x2122,
  0x0161, 0x203a, 0x0153, 0x017e, 0x0178,
]);

export function findUnsupportedWinAnsiChars(text) {
  const unsupported = [];
  for (const ch of String(text || '')) {
    const code = ch.codePointAt(0);
    if (code === 0x09 || code === 0x0a || code === 0x0d) {
      continue;
    }
    if ((code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff)) {
      continue;
    }
    if (WIN_ANSI_EXTRAS.has(code)) {
      continue;
    }
    if (!unsupported.includes(ch)) {
      unsupported.push(ch);
    }
  }
  return unsupported;
}

export function wrapTextLines(text, maxWidthPt, fontSizePt, fontFamily = 'helvetica') {
  const avgCharFactor =
    fontFamily === 'courier' ? 0.6 : fontFamily === 'times' ? 0.48 : 0.52;
  const maxChars = Math.max(
    1,
    Math.floor(Math.max(12, maxWidthPt) / Math.max(4, fontSizePt * avgCharFactor)),
  );
  const paragraphs = String(text || '').split(/\r?\n/);
  const lines = [];

  for (const paragraph of paragraphs) {
    if (!paragraph.length) {
      lines.push('');
      continue;
    }
    const words = paragraph.split(/(\s+)/);
    let current = '';
    for (const token of words) {
      if ((current + token).length <= maxChars) {
        current += token;
      } else {
        if (current.trimEnd().length > 0) {
          lines.push(current.trimEnd());
          current = token.trimStart();
        } else {
          // Single word longer than line width: split cleanly by maxChars.
          let rest = token;
          while (rest.length > maxChars) {
            lines.push(rest.slice(0, maxChars));
            rest = rest.slice(maxChars);
          }
          current = rest;
        }
      }
    }
    lines.push(current.trimEnd());
  }

  return lines.length ? lines : [''];
}
