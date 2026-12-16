import DOMPurify from 'dompurify';
import { DOCUMENT_LIMITS } from './limits.js';

const SAFE_LINK_PROTOCOLS = new Set(['http:', 'https:', 'mailto:', 'tel:']);
const SAFE_DATA_IMAGE_RE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/i;

const ALLOWED_TAGS = [
  'p',
  'br',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'strong',
  'b',
  'em',
  'i',
  'u',
  's',
  'del',
  'strike',
  'sup',
  'sub',
  'span',
  'mark',
  'blockquote',
  'pre',
  'code',
  'hr',
  'ul',
  'ol',
  'li',
  'a',
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'th',
  'td',
  'colgroup',
  'col',
  'figure',
  'figcaption',
  'img',
  'input',
];

const ALLOWED_ATTR = [
  'href',
  'title',
  'style',
  'class',
  'colspan',
  'rowspan',
  'colwidth',
  'start',
  'data-type',
  'data-checked',
  'data-revix-image',
  'data-asset-id',
  'data-align',
  'src',
  'alt',
  'width',
  'height',
  'type',
  'checked',
];

function decodeBasicEntities(str) {
  return String(str || '')
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(Number(dec)))
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&colon;/gi, ':');
}

/**
 * Validates and normalizes hyperlink URLs using an explicit protocol allowlist.
 * Returns null if the URL is unsafe or obfuscated.
 */
export function sanitizeSafeUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return null;
  const decoded = decodeBasicEntities(rawUrl)
    // Strip ASCII control characters and whitespace used in obfuscation (e.g., java\tscript:)
    .replace(/[\u0000-\u0020\u007f]/g, '')
    .trim();

  if (!decoded) return null;
  if (
    decoded.startsWith('#') ||
    (decoded.startsWith('/') && !decoded.startsWith('//') && !decoded.includes('\\'))
  ) {
    return decoded;
  }

  try {
    const parsed = new URL(decoded);
    if (!SAFE_LINK_PROTOCOLS.has(parsed.protocol.toLowerCase())) {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

/**
 * Validates an image src attribute: only local safe data:image/(png|jpeg|webp) URIs
 * are permitted during HTML import/paste; remote http/https URLs are rejected.
 */
export function isSafeEmbeddedImageSrc(src) {
  if (typeof src !== 'string') return false;
  const trimmed = src.trim();
  return SAFE_DATA_IMAGE_RE.test(trimmed);
}

/**
 * Filters inline CSS to safe typography, spacing, alignment, border, and color declarations.
 */
export function sanitizeInlineStyle(rawStyle) {
  if (typeof rawStyle !== 'string' || !rawStyle.trim()) return '';
  if (/url\s*\(|expression\s*\(|@import|javascript:|vbscript:/i.test(rawStyle)) {
    return '';
  }
  const safeProps = new Set([
    'color',
    'background-color',
    'font-family',
    'font-size',
    'font-weight',
    'font-style',
    'text-decoration',
    'text-align',
    'margin-left',
    'margin-top',
    'margin-bottom',
    'line-height',
    'border',
    'border-color',
    'width',
  ]);
  const out = [];
  for (const decl of rawStyle.split(';')) {
    const colon = decl.indexOf(':');
    if (colon <= 0) continue;
    const prop = decl.slice(0, colon).trim().toLowerCase();
    const val = decl.slice(colon + 1).trim();
    if (!safeProps.has(prop) || !val) continue;
    out.push(`${prop}: ${val}`);
  }
  return out.join('; ');
}

let purifierHooked = false;

function ensurePurifierHooks() {
  if (purifierHooked || typeof window === 'undefined' || !DOMPurify.addHook) {
    return;
  }
  purifierHooked = true;
  DOMPurify.addHook('afterSanitizeAttributes', (node) => {
    if (node.tagName === 'A') {
      const safe = sanitizeSafeUrl(node.getAttribute('href') || '');
      if (safe) {
        node.setAttribute('href', safe);
        node.setAttribute('rel', 'noopener noreferrer');
        node.setAttribute('target', '_blank');
      } else {
        node.removeAttribute('href');
      }
    }
    if (node.tagName === 'IMG') {
      const src = node.getAttribute('src') || '';
      const hasAssetId = Boolean(node.getAttribute('data-asset-id'));
      if (!isSafeEmbeddedImageSrc(src)) {
        node.removeAttribute('src');
        if (!hasAssetId && !node.parentElement?.hasAttribute('data-asset-id'))
          node.remove();
      }
    }
    if (node.tagName === 'INPUT') {
      if ((node.getAttribute('type') || '').toLowerCase() !== 'checkbox') {
        node.remove();
        return;
      }
    }
    if (node.hasAttribute('style')) {
      const safeStyle = sanitizeInlineStyle(node.getAttribute('style'));
      if (safeStyle) {
        node.setAttribute('style', safeStyle);
      } else {
        node.removeAttribute('style');
      }
    }
  });
}

const NODE_ALLOWED_TAG_SET = new Set(ALLOWED_TAGS);

function sanitizeHtmlInNode(rawHtml) {
  let cleaned = String(rawHtml || '');
  cleaned = cleaned.replace(/<!--[\s\S]*?-->/g, '');
  // Remove forbidden container blocks completely
  cleaned = cleaned.replace(
    /<(script|style|iframe|object|embed|svg|math|noscript|template)[\s\S]*?<\/\1>/gi,
    '',
  );
  // Strip any tag not in ALLOWED_TAGS, and strip unsafe attributes on allowed tags
  cleaned = cleaned.replace(/<\/?([a-z0-9-]+)([^>]*)>/gi, (full, tag, attrs) => {
    const lowerTag = tag.toLowerCase();
    if (!NODE_ALLOWED_TAG_SET.has(lowerTag)) {
      return '';
    }
    if (full.startsWith('</')) {
      return `</${lowerTag}>`;
    }
    const keptAttrs = [];
    const attrRe = /([a-z0-9-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
    let m;
    while ((m = attrRe.exec(attrs)) !== null) {
      const attrName = m[1].toLowerCase();
      const attrVal = m[2] ?? m[3] ?? m[4] ?? '';
      if (attrName.startsWith('on') || !ALLOWED_ATTR.includes(attrName)) {
        continue;
      }
      if (attrName === 'href') {
        const safe = sanitizeSafeUrl(attrVal);
        if (!safe) continue;
        keptAttrs.push(`href="${safe.replace(/"/g, '&quot;')}"`);
      } else if (attrName === 'src') {
        if (!isSafeEmbeddedImageSrc(attrVal)) continue;
        keptAttrs.push(`src="${attrVal.replace(/"/g, '&quot;')}"`);
      } else if (attrName === 'style') {
        const safeStyle = sanitizeInlineStyle(attrVal);
        if (safeStyle) keptAttrs.push(`style="${safeStyle.replace(/"/g, '&quot;')}"`);
      } else {
        keptAttrs.push(`${attrName}="${String(attrVal).replace(/"/g, '&quot;')}"`);
      }
    }
    if (
      lowerTag === 'img' &&
      !keptAttrs.some((a) => a.startsWith('src=') || a.startsWith('data-asset-id='))
    ) {
      return '';
    }
    return keptAttrs.length ? `<${lowerTag} ${keptAttrs.join(' ')}>` : `<${lowerTag}>`;
  });
  return cleaned;
}

/**
 * Sanitizes imported or pasted HTML using DOMPurify allowlists in browsers
 * and an allowlist sanitizer fallback in Node.js.
 */
export function sanitizeHtmlAllowlist(rawHtml) {
  const input = String(rawHtml || '');
  if (input.length > DOCUMENT_LIMITS.maxClipboardBytes) {
    throw new Error('HTML payload exceeds clipboard size limit.');
  }
  if (typeof window !== 'undefined' && typeof DOMPurify.sanitize === 'function') {
    ensurePurifierHooks();
    const template = document.createElement('template');
    template.innerHTML = input;
    const pending = [[template.content, 0]];
    let count = 0;
    while (pending.length) {
      const [node, depth] = pending.pop();
      if (++count > DOCUMENT_LIMITS.maxNodeCount || depth > DOCUMENT_LIMITS.maxXmlDepth) {
        throw new Error('HTML payload exceeds document size or nesting limits.');
      }
      for (let child = node.lastChild; child; child = child.previousSibling) {
        pending.push([child, depth + 1]);
      }
      if (node.nodeName === 'TEMPLATE') pending.push([node.content, depth + 1]);
    }
    const result = DOMPurify.sanitize(template.content, {
      RETURN_DOM_FRAGMENT: true,
      ALLOWED_TAGS,
      ALLOWED_ATTR,
      ALLOW_DATA_ATTR: false,
      FORBID_TAGS: [
        'script',
        'style',
        'iframe',
        'object',
        'embed',
        'svg',
        'math',
        'form',
      ],
      FORBID_ATTR: ['onerror', 'onload', 'onclick', 'onmouseover', 'srcset'],
    });
    template.content.replaceChildren(result);
    return template.innerHTML;
  }
  return sanitizeHtmlInNode(input);
}
