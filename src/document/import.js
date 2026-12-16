import { DOMParser as PmDOMParser } from 'prosemirror-model';
import { DOCUMENT_LIMITS, validateDocumentTree } from './limits.js';
import { documentSchema } from './schema.js';
import { isSafeEmbeddedImageSrc, sanitizeHtmlAllowlist } from './security.js';

export function sanitizeHtmlString(rawHtml) {
  return sanitizeHtmlAllowlist(rawHtml);
}

export function parseTxtToDoc(text, schema = documentSchema) {
  const str = String(text || '');
  if (str.length > DOCUMENT_LIMITS.maxTextLength) {
    throw new Error(
      `Text exceeds maximum length (${DOCUMENT_LIMITS.maxTextLength} characters).`,
    );
  }
  const lines = str.split(/\r?\n/);
  if (lines.length > DOCUMENT_LIMITS.maxImportLines) {
    throw new Error(
      `Document exceeds maximum line limit (${DOCUMENT_LIMITS.maxImportLines}).`,
    );
  }
  const blocks = lines.map((line) =>
    line.length > 0
      ? schema.nodes.paragraph.create(null, schema.text(line))
      : schema.nodes.paragraph.create(),
  );
  const doc = schema.nodes.doc.create(
    null,
    blocks.length ? blocks : [schema.nodes.paragraph.create()],
  );
  const check = validateDocumentTree(doc);
  if (!check.valid) throw new Error(check.error);
  return doc;
}

function parseInlineMarkdown(line, schema) {
  const nodes = [];
  // Simple single-pass linear scanner (no backtracking ReDoS)
  let i = 0;
  let plain = '';

  const flushPlain = () => {
    if (plain) {
      nodes.push(schema.text(plain));
      plain = '';
    }
  };

  while (i < line.length) {
    if (line.startsWith('**', i)) {
      const end = line.indexOf('**', i + 2);
      if (end > i + 2) {
        flushPlain();
        nodes.push(schema.text(line.slice(i + 2, end), [schema.marks.strong.create()]));
        i = end + 2;
        continue;
      }
    }
    if (line[i] === '*' && line[i + 1] !== '*') {
      const end = line.indexOf('*', i + 1);
      if (end > i + 1) {
        flushPlain();
        nodes.push(schema.text(line.slice(i + 1, end), [schema.marks.em.create()]));
        i = end + 1;
        continue;
      }
    }
    if (line.startsWith('~~', i)) {
      const end = line.indexOf('~~', i + 2);
      if (end > i + 2) {
        flushPlain();
        nodes.push(schema.text(line.slice(i + 2, end), [schema.marks.strike.create()]));
        i = end + 2;
        continue;
      }
    }
    if (line[i] === '`') {
      const end = line.indexOf('`', i + 1);
      if (end > i + 1) {
        flushPlain();
        nodes.push(
          schema.text(line.slice(i + 1, end), [
            schema.marks.font_family.create({ family: '"Courier New", monospace' }),
          ]),
        );
        i = end + 1;
        continue;
      }
    }
    plain += line[i];
    i++;
  }
  flushPlain();
  return nodes;
}

export function parseMarkdownToDoc(mdText, schema = documentSchema) {
  const str = String(mdText || '');
  if (str.length > DOCUMENT_LIMITS.maxTextLength) {
    throw new Error(
      `Markdown exceeds maximum length (${DOCUMENT_LIMITS.maxTextLength} characters).`,
    );
  }
  const lines = str.split(/\r?\n/);
  if (lines.length > DOCUMENT_LIMITS.maxImportLines) {
    throw new Error(
      `Document exceeds maximum line limit (${DOCUMENT_LIMITS.maxImportLines}).`,
    );
  }

  const blocks = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block
    if (line.trimStart().startsWith('```')) {
      const codeLines = [];
      i++;
      while (i < lines.length && !lines[i].trimStart().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      i++; // skip closing ```
      const codeText = codeLines.join('\n');
      blocks.push(
        schema.nodes.code_block.create(null, codeText ? schema.text(codeText) : null),
      );
      continue;
    }

    // Horizontal rule
    if (/^\s*(?:---|\*\*\*|___)\s*$/.test(line)) {
      blocks.push(schema.nodes.horizontal_rule.create());
      i++;
      continue;
    }

    // Heading H1-H6
    const hMatch = line.match(/^(#{1,6})\s+(.*)$/);
    if (hMatch) {
      const level = hMatch[1].length;
      const inline = parseInlineMarkdown(hMatch[2].trim(), schema);
      blocks.push(schema.nodes.heading.create({ level }, inline));
      i++;
      continue;
    }

    // Blockquote
    if (line.startsWith('> ')) {
      const quoteLines = [];
      while (i < lines.length && lines[i].startsWith('> ')) {
        quoteLines.push(lines[i].slice(2));
        i++;
      }
      const qParas = quoteLines.map((ql) =>
        schema.nodes.paragraph.create(null, parseInlineMarkdown(ql, schema)),
      );
      blocks.push(schema.nodes.blockquote.create(null, qParas));
      continue;
    }

    // Bulleted list
    if (/^\s*[-*+]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        const content = lines[i].replace(/^\s*[-*+]\s+/, '');
        items.push(
          schema.nodes.list_item.create(
            null,
            schema.nodes.paragraph.create(null, parseInlineMarkdown(content, schema)),
          ),
        );
        i++;
      }
      blocks.push(schema.nodes.bullet_list.create(null, items));
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        const content = lines[i].replace(/^\s*\d+\.\s+/, '');
        items.push(
          schema.nodes.list_item.create(
            null,
            schema.nodes.paragraph.create(null, parseInlineMarkdown(content, schema)),
          ),
        );
        i++;
      }
      blocks.push(schema.nodes.ordered_list.create(null, items));
      continue;
    }

    // Paragraph (skip empty line unless document is otherwise empty)
    if (line.trim() === '') {
      i++;
      continue;
    }
    blocks.push(schema.nodes.paragraph.create(null, parseInlineMarkdown(line, schema)));
    i++;
  }

  const doc = schema.nodes.doc.create(
    null,
    blocks.length ? blocks : [schema.nodes.paragraph.create()],
  );
  const check = validateDocumentTree(doc);
  if (!check.valid) throw new Error(check.error);
  return doc;
}

export function parseHtmlToDoc(rawHtml, schema = documentSchema, assetStore = null) {
  const safeHtml = sanitizeHtmlAllowlist(rawHtml);
  if (typeof document !== 'undefined') {
    const template = document.createElement('template');
    template.innerHTML = safeHtml;
    const parsed = template.content;
    // Remove any forbidden elements that survived
    for (const el of parsed.querySelectorAll(
      'script, style, iframe, object, embed, svg, math, link, meta, base',
    )) {
      el.remove();
    }
    for (const img of parsed.querySelectorAll('img')) {
      const src = img.getAttribute('src') || '';
      const existingId = img.closest('figure')?.getAttribute('data-asset-id') || '';
      if (existingId && assetStore?.get(existingId)) {
        continue;
      }
      if (assetStore && isSafeEmbeddedImageSrc(src)) {
        const res = assetStore.addDataUrl(
          src,
          img.getAttribute('alt') || 'imported-image',
        );
        if (res.ok) {
          const fig = parsed.ownerDocument.createElement('figure');
          fig.setAttribute('data-revix-image', 'true');
          fig.setAttribute('data-asset-id', res.assetId);
          fig.setAttribute('data-align', 'center');
          const cloned = img.cloneNode(false);
          cloned.removeAttribute('src');
          cloned.setAttribute(
            'width',
            String(img.getAttribute('width') || Math.min(480, res.width)),
          );
          cloned.setAttribute(
            'height',
            String(img.getAttribute('height') || Math.min(360, res.height)),
          );
          fig.appendChild(cloned);
          img.replaceWith(fig);
          continue;
        }
      }
      img.remove();
    }
    for (const el of parsed.querySelectorAll('*')) {
      for (const attr of Array.from(el.attributes)) {
        if (attr.name.toLowerCase().startsWith('on')) {
          el.removeAttribute(attr.name);
        }
      }
    }
    const doc = PmDOMParser.fromSchema(schema).parse(parsed);
    const check = validateDocumentTree(doc);
    if (!check.valid) throw new Error(check.error);
    return doc;
  }

  // Node.js fallback: strip tags cleanly into plain paragraphs/headings
  const textOnly = safeHtml
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|h[1-6]|div|li|blockquote|pre)>/gi, '\n')
    .replace(/<[^>]+>/g, '');
  return parseTxtToDoc(textOnly, schema);
}
