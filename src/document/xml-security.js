import { strFromU8 } from 'fflate';
import { unpackDocxEntries } from './docx-zip.js';
import { DOCUMENT_LIMITS } from './limits.js';

const OLE2_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

function hasOle2Magic(bytes) {
  if (bytes.length < 8) return false;
  for (let i = 0; i < 8; i++) {
    if (bytes[i] !== OLE2_MAGIC[i]) return false;
  }
  return true;
}

function hasZipMagic(bytes) {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07) &&
    (bytes[3] === 0x04 || bytes[3] === 0x06 || bytes[3] === 0x08)
  );
}

function isUnsafeZipPath(name) {
  if (!name || typeof name !== 'string') return true;
  if (name.startsWith('/') || name.startsWith('\\') || /^[a-zA-Z]:/.test(name)) {
    return true;
  }
  if (/[\u0000-\u001f\u007f]/.test(name)) return true;
  const normalized = name.replace(/\\/g, '/');
  const parts = normalized.split('/');
  return parts.some((p) => p === '..');
}

/**
 * Validates a DOCX ZIP package against ZIP bombs, path traversal, macros,
 * legacy binary .doc, encryption, and XXE payloads, returning extracted entries.
 */
export function validateAndUnpackDocxZip(bytes, fileName = '') {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) {
    return { ok: false, error: 'DOCX input is empty or invalid.' };
  }
  const lowerName = String(fileName || '').toLowerCase();
  if (lowerName.endsWith('.docm')) {
    return {
      ok: false,
      error: 'Macro-enabled .docm files are not supported for security reasons.',
    };
  }
  if (lowerName.endsWith('.doc') || hasOle2Magic(bytes)) {
    return {
      ok: false,
      error:
        'Legacy binary .doc and encrypted OLE2 files are not supported. Save as .docx instead.',
    };
  }
  if (bytes.length > DOCUMENT_LIMITS.maxDocxCompressedBytes) {
    const mb = Math.round(DOCUMENT_LIMITS.maxDocxCompressedBytes / (1024 * 1024));
    return {
      ok: false,
      error: `DOCX package exceeds the ${mb} MiB compressed size limit.`,
    };
  }
  if (!hasZipMagic(bytes)) {
    return { ok: false, error: 'Invalid DOCX file: missing ZIP package signature.' };
  }

  let entries;
  try {
    entries = unpackDocxEntries(bytes, isUnsafeZipPath);
  } catch (err) {
    return {
      ok: false,
      error: err?.message || 'Corrupted or unreadable DOCX ZIP archive.',
    };
  }

  for (const [name, data] of Object.entries(entries)) {
    const lower = name.toLowerCase();
    if (lower.includes('vbaproject.bin') || lower.endsWith('.bin')) {
      if (lower.includes('vba')) {
        return { ok: false, error: 'Macro-enabled DOCX packages (VBA) are rejected.' };
      }
    }
    if (lower === 'encryptioninfo' || lower === 'encryptedpackage') {
      return { ok: false, error: 'Encrypted DOCX documents are not supported.' };
    }
    if (lower.endsWith('.xml') || lower.endsWith('.rels')) {
      if (data.length > DOCUMENT_LIMITS.maxDocxXmlBytes) {
        return { ok: false, error: `XML entry ${name} exceeds size limit.` };
      }
      const xmlText = strFromU8(data);
      if (/<!\s*(DOCTYPE|ENTITY)\b/i.test(xmlText)) {
        return {
          ok: false,
          error: `Unsafe XML DTD/ENTITY declaration rejected in ${name}.`,
        };
      }
    }
  }

  if (
    !entries['[Content_Types].xml'] ||
    !entries['_rels/.rels'] ||
    !entries['word/document.xml']
  ) {
    return {
      ok: false,
      error:
        'Invalid DOCX package: missing required [Content_Types].xml, _rels/.rels, or word/document.xml.',
    };
  }

  const contentTypesXml = strFromU8(entries['[Content_Types].xml']);
  if (/macroEnabled/i.test(contentTypesXml)) {
    return { ok: false, error: 'Macro-enabled DOCX content types are rejected.' };
  }

  return { ok: true, entries };
}

function decodeXmlCodePoint(value, radix) {
  const point = parseInt(value, radix);
  if (
    point === 9 ||
    point === 10 ||
    point === 13 ||
    (point >= 0x20 && point <= 0xd7ff) ||
    (point >= 0xe000 && point <= 0xfffd) ||
    (point >= 0x10000 && point <= 0x10ffff)
  )
    return String.fromCodePoint(point);
  throw new Error('Invalid XML numeric character reference.');
}

function decodeXmlEntities(str) {
  return String(str || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => decodeXmlCodePoint(d, 10))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => decodeXmlCodePoint(h, 16))
    .replace(/&amp;/g, '&');
}

function parseXmlAttrs(attrStr) {
  const attrs = Object.create(null);
  const re = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(attrStr)) !== null) {
    attrs[m[1]] = decodeXmlEntities(m[2] ?? m[3] ?? '');
  }
  return attrs;
}

/**
 * Deterministic bounded-depth XML parser (no DTD/XXE, no eval).
 */
export function parseXmlBounded(xmlString, maxDepth = DOCUMENT_LIMITS.maxXmlDepth) {
  const src = String(xmlString || '');
  const root = { tag: '#root', attrs: {}, children: [], text: '' };
  const stack = [root];
  const tokenRe =
    /<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\/([^\s>]+)\s*>|<([^\s/>]+)([^>]*?)(\/?)>|([^<]+)/g;

  let m;
  let tokenCount = 0;
  while ((m = tokenRe.exec(src)) !== null) {
    if (++tokenCount > DOCUMENT_LIMITS.maxNodeCount * 10) {
      throw new Error('XML exceeds token count limit.');
    }
    const parent = stack[stack.length - 1];
    if (m[1] !== undefined) {
      // CDATA
      parent.children.push({ tag: '#text', attrs: {}, children: [], text: m[1] });
    } else if (m[2] !== undefined) {
      // Closing tag
      const closeTag = m[2];
      if (stack.length > 1 && parent.tag === closeTag) {
        stack.pop();
      } else {
        // Unwind to matching tag if slightly mismatched
        for (let i = stack.length - 1; i >= 1; i--) {
          if (stack[i].tag === closeTag) {
            stack.length = i;
            break;
          }
        }
      }
    } else if (m[3] !== undefined) {
      // Opening or self-closing tag
      if (stack.length >= maxDepth) {
        throw new Error(`XML exceeds maximum nesting depth (${maxDepth}).`);
      }
      const node = {
        tag: m[3],
        attrs: parseXmlAttrs(m[4] || ''),
        children: [],
        text: '',
      };
      parent.children.push(node);
      if (!m[5]) {
        stack.push(node);
      }
    } else if (m[6] !== undefined) {
      // Text node
      const decoded = decodeXmlEntities(m[6]);
      if (decoded) {
        parent.children.push({ tag: '#text', attrs: {}, children: [], text: decoded });
      }
    }
  }
  return root.children.find((c) => c.tag !== '#text') || root;
}

export function findXmlChild(node, localName) {
  if (!node?.children) return null;
  return (
    node.children.find((c) => c.tag === localName || c.tag.endsWith(`:${localName}`)) ||
    null
  );
}

export function findXmlChildren(node, localName) {
  if (!node?.children) return [];
  return node.children.filter(
    (c) => c.tag === localName || c.tag.endsWith(`:${localName}`),
  );
}

export function getXmlText(node) {
  if (!node) return '';
  if (node.tag === '#text') return node.text || '';
  return (node.children || []).map(getXmlText).join('');
}
