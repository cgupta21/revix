import { Schema } from 'prosemirror-model';
import { tableNodes } from 'prosemirror-tables';
import { sanitizeSafeUrl } from './security.js';

export const DOCUMENT_FONTS = Object.freeze([
  { label: 'System Sans', value: 'system-ui, -apple-system, sans-serif' },
  { label: 'Georgia Serif', value: 'Georgia, serif' },
  { label: 'Times New Roman', value: '"Times New Roman", serif' },
  { label: 'Arial', value: 'Arial, sans-serif' },
  { label: 'Courier Mono', value: '"Courier New", monospace' },
]);

export const DOCUMENT_FONT_SIZES = Object.freeze([
  '12px',
  '14px',
  '16px',
  '18px',
  '20px',
  '24px',
  '28px',
  '32px',
]);

const VALID_ALIGNS = new Set(['left', 'center', 'right', 'justify']);

function parseBlockStyleAttrs(dom) {
  const align = VALID_ALIGNS.has(dom.style?.textAlign) ? dom.style.textAlign : 'left';
  const ml = parseInt(dom.style?.marginLeft || '0', 10);
  const indent = Number.isFinite(ml) ? Math.max(0, Math.min(8, Math.round(ml / 24))) : 0;
  const lh = parseFloat(dom.style?.lineHeight || '1.5');
  const lineHeight = Number.isFinite(lh) && lh >= 1 && lh <= 3 ? lh : 1.5;
  const mt = parseInt(dom.style?.marginTop || '0', 10);
  const spaceBefore = Number.isFinite(mt) && mt >= 0 && mt <= 48 ? mt : 0;
  const mb = parseInt(dom.style?.marginBottom || '8', 10);
  const spaceAfter = Number.isFinite(mb) && mb >= 0 && mb <= 48 ? mb : 8;
  const shading = dom.style?.backgroundColor
    ? String(dom.style.backgroundColor).trim()
    : '';
  const border = dom.style?.border ? String(dom.style.border).trim() : '';
  return { align, indent, lineHeight, spaceBefore, spaceAfter, shading, border };
}

function buildBlockStyleString(attrs) {
  const parts = [];
  if (attrs.align && attrs.align !== 'left') parts.push(`text-align: ${attrs.align}`);
  if (attrs.indent > 0) parts.push(`margin-left: ${attrs.indent * 24}px`);
  if (attrs.lineHeight && attrs.lineHeight !== 1.5) {
    parts.push(`line-height: ${attrs.lineHeight}`);
  }
  if (attrs.spaceBefore > 0) {
    parts.push(`margin-top: ${attrs.spaceBefore}px`);
  }
  if (attrs.spaceAfter !== undefined && attrs.spaceAfter !== 8) {
    parts.push(`margin-bottom: ${attrs.spaceAfter}px`);
  }
  if (attrs.shading) {
    parts.push(`background-color: ${attrs.shading}`);
  }
  if (attrs.border) {
    parts.push(`border: ${attrs.border}; padding: 6px 10px`);
  }
  return parts.length ? parts.join('; ') : null;
}

const baseTableNodes = tableNodes({
  tableGroup: 'block',
  cellContent: 'block+',
  cellAttributes: {
    background: {
      default: null,
      getFromDOM: (dom) => dom.style?.backgroundColor || null,
      setDOMAttr: (val, attrs) => {
        if (val) {
          attrs.style = `${attrs.style ? `${attrs.style}; ` : ''}background-color: ${val}`;
        }
      },
    },
    textAlign: {
      default: null,
      getFromDOM: (dom) => dom.style?.textAlign || null,
      setDOMAttr: (val, attrs) => {
        if (val) {
          attrs.style = `${attrs.style ? `${attrs.style}; ` : ''}text-align: ${val}`;
        }
      },
    },
    borderColor: {
      default: null,
      getFromDOM: (dom) => dom.style?.borderColor || null,
      setDOMAttr: (val, attrs) => {
        if (val) {
          attrs.style = `${attrs.style ? `${attrs.style}; ` : ''}border-color: ${val}`;
        }
      },
    },
  },
});

export const documentSchema = new Schema({
  nodes: {
    doc: {
      content: 'block+',
    },
    paragraph: {
      attrs: {
        align: { default: 'left' },
        indent: { default: 0 },
        lineHeight: { default: 1.5 },
        spaceBefore: { default: 0 },
        spaceAfter: { default: 8 },
        shading: { default: '' },
        border: { default: '' },
      },
      content: 'inline*',
      group: 'block',
      parseDOM: [{ tag: 'p', getAttrs: parseBlockStyleAttrs }],
      toDOM(node) {
        const style = buildBlockStyleString(node.attrs);
        return style ? ['p', { style }, 0] : ['p', 0];
      },
    },
    heading: {
      attrs: {
        level: { default: 1 },
        align: { default: 'left' },
        indent: { default: 0 },
        lineHeight: { default: 1.3 },
        spaceAfter: { default: 10 },
      },
      content: 'inline*',
      group: 'block',
      defining: true,
      parseDOM: [1, 2, 3, 4, 5, 6].map((level) => ({
        tag: `h${level}`,
        getAttrs: (dom) => ({ level, ...parseBlockStyleAttrs(dom) }),
      })),
      toDOM(node) {
        const lvl = Math.max(1, Math.min(6, Number(node.attrs.level) || 1));
        const style = buildBlockStyleString(node.attrs);
        return style ? [`h${lvl}`, { style }, 0] : [`h${lvl}`, 0];
      },
    },
    blockquote: {
      content: 'block+',
      group: 'block',
      defining: true,
      parseDOM: [{ tag: 'blockquote' }],
      toDOM() {
        return ['blockquote', 0];
      },
    },
    code_block: {
      content: 'text*',
      marks: '',
      group: 'block',
      code: true,
      defining: true,
      parseDOM: [{ tag: 'pre', preserveWhitespace: 'full' }],
      toDOM() {
        return ['pre', ['code', 0]];
      },
    },
    horizontal_rule: {
      group: 'block',
      parseDOM: [{ tag: 'hr' }],
      toDOM() {
        return ['hr'];
      },
    },
    page_break: {
      group: 'block',
      atom: true,
      selectable: true,
      parseDOM: [{ tag: 'div[data-page-break="true"]' }],
      toDOM() {
        return [
          'div',
          { 'data-page-break': 'true', class: 'revix-page-break' },
          ['span', 'Page Break'],
        ];
      },
    },
    bullet_list: {
      content: 'list_item+',
      group: 'block',
      parseDOM: [{ tag: 'ul' }],
      toDOM() {
        return ['ul', 0];
      },
    },
    ordered_list: {
      attrs: { order: { default: 1 } },
      content: 'list_item+',
      group: 'block',
      parseDOM: [
        {
          tag: 'ol',
          getAttrs: (dom) => ({
            order: dom.hasAttribute('start')
              ? Math.max(1, Number(dom.getAttribute('start')) || 1)
              : 1,
          }),
        },
      ],
      toDOM(node) {
        return node.attrs.order === 1
          ? ['ol', 0]
          : ['ol', { start: node.attrs.order }, 0];
      },
    },
    list_item: {
      content: 'paragraph block*',
      defining: true,
      parseDOM: [{ tag: 'li:not([data-type="task-item"])' }],
      toDOM() {
        return ['li', 0];
      },
    },
    task_list: {
      content: 'task_item+',
      group: 'block',
      parseDOM: [{ tag: 'ul[data-type="task-list"]' }],
      toDOM() {
        return ['ul', { 'data-type': 'task-list', class: 'revix-task-list' }, 0];
      },
    },
    task_item: {
      attrs: { checked: { default: false } },
      content: 'paragraph block*',
      defining: true,
      parseDOM: [
        {
          tag: 'li[data-type="task-item"]',
          getAttrs: (dom) => ({
            checked: dom.getAttribute('data-checked') === 'true',
          }),
        },
      ],
      toDOM(node) {
        return [
          'li',
          {
            'data-type': 'task-item',
            'data-checked': node.attrs.checked ? 'true' : 'false',
            class: node.attrs.checked ? 'revix-task-item is-checked' : 'revix-task-item',
          },
          0,
        ];
      },
    },
    doc_image: {
      attrs: {
        assetId: { default: '' },
        width: { default: 320 },
        height: { default: 240 },
        naturalWidth: { default: 320 },
        naturalHeight: { default: 240 },
        aspectLocked: { default: true },
        align: { default: 'center' },
        alt: { default: '' },
        caption: { default: '' },
      },
      group: 'block',
      atom: true,
      selectable: true,
      draggable: true,
      parseDOM: [
        {
          tag: 'figure[data-revix-image="true"]',
          getAttrs: (dom) => {
            const img = dom.querySelector('img');
            const cap = dom.querySelector('figcaption');
            return {
              assetId: dom.getAttribute('data-asset-id') || '',
              width: Math.max(24, Number(img?.getAttribute('width')) || 320),
              height: Math.max(24, Number(img?.getAttribute('height')) || 240),
              naturalWidth: Math.max(24, Number(img?.getAttribute('width')) || 320),
              naturalHeight: Math.max(24, Number(img?.getAttribute('height')) || 240),
              aspectLocked: true,
              align: dom.getAttribute('data-align') || 'center',
              alt: img?.getAttribute('alt') || '',
              caption: cap?.textContent || '',
            };
          },
        },
      ],
      toDOM(node) {
        const attrs = node.attrs;
        const figureAttrs = {
          'data-revix-image': 'true',
          'data-asset-id': attrs.assetId || '',
          'data-align': attrs.align || 'center',
          class: `revix-doc-figure align-${attrs.align || 'center'}`,
        };
        const imgAttrs = {
          width: String(attrs.width),
          height: String(attrs.height),
          alt: attrs.alt || '',
        };
        if (attrs.caption) {
          return [
            'figure',
            figureAttrs,
            ['img', imgAttrs],
            ['figcaption', attrs.caption],
          ];
        }
        return ['figure', figureAttrs, ['img', imgAttrs]];
      },
    },
    ...baseTableNodes,
    hard_break: {
      inline: true,
      group: 'inline',
      selectable: false,
      parseDOM: [{ tag: 'br' }],
      toDOM() {
        return ['br'];
      },
    },
    text: {
      group: 'inline',
    },
  },
  marks: {
    strong: {
      parseDOM: [
        { tag: 'strong' },
        { tag: 'b', getAttrs: (dom) => dom.style?.fontWeight !== 'normal' && null },
        { style: 'font-weight=bold' },
        { style: 'font-weight=700' },
      ],
      toDOM() {
        return ['strong', 0];
      },
    },
    em: {
      parseDOM: [{ tag: 'em' }, { tag: 'i' }, { style: 'font-style=italic' }],
      toDOM() {
        return ['em', 0];
      },
    },
    underline: {
      parseDOM: [{ tag: 'u' }, { style: 'text-decoration=underline' }],
      toDOM() {
        return ['u', 0];
      },
    },
    strike: {
      parseDOM: [
        { tag: 's' },
        { tag: 'del' },
        { tag: 'strike' },
        { style: 'text-decoration=line-through' },
      ],
      toDOM() {
        return ['s', 0];
      },
    },
    superscript: {
      excludes: 'subscript',
      parseDOM: [{ tag: 'sup' }],
      toDOM() {
        return ['sup', 0];
      },
    },
    subscript: {
      excludes: 'superscript',
      parseDOM: [{ tag: 'sub' }],
      toDOM() {
        return ['sub', 0];
      },
    },
    font_family: {
      attrs: { family: { default: DOCUMENT_FONTS[0].value } },
      parseDOM: [
        {
          style: 'font-family',
          getAttrs: (val) => (val ? { family: String(val).trim() } : false),
        },
      ],
      toDOM(mark) {
        return ['span', { style: `font-family: ${mark.attrs.family}` }, 0];
      },
    },
    font_size: {
      attrs: { size: { default: '16px' } },
      parseDOM: [
        {
          style: 'font-size',
          getAttrs: (val) =>
            /^\d+(px|pt|em|rem)$/.test(String(val).trim())
              ? { size: String(val).trim() }
              : false,
        },
      ],
      toDOM(mark) {
        return ['span', { style: `font-size: ${mark.attrs.size}` }, 0];
      },
    },
    text_color: {
      attrs: { color: { default: '#1f2328' } },
      parseDOM: [
        {
          style: 'color',
          getAttrs: (val) => (val ? { color: String(val).trim() } : false),
        },
      ],
      toDOM(mark) {
        return ['span', { style: `color: ${mark.attrs.color}` }, 0];
      },
    },
    highlight: {
      attrs: { color: { default: '#ffc93c' } },
      parseDOM: [
        {
          tag: 'mark',
          getAttrs: (dom) => ({ color: dom.style?.backgroundColor || '#ffc93c' }),
        },
        {
          style: 'background-color',
          getAttrs: (val) =>
            val && val !== 'transparent' ? { color: String(val).trim() } : false,
        },
      ],
      toDOM(mark) {
        return ['mark', { style: `background-color: ${mark.attrs.color}` }, 0];
      },
    },
    link: {
      attrs: {
        href: {},
        title: { default: '' },
      },
      inclusive: false,
      parseDOM: [
        {
          tag: 'a[href]',
          getAttrs: (dom) => {
            const safe = sanitizeSafeUrl(dom.getAttribute('href') || '');
            return safe ? { href: safe, title: dom.getAttribute('title') || '' } : false;
          },
        },
      ],
      toDOM(mark) {
        const safe = sanitizeSafeUrl(mark.attrs.href) || '#';
        const attrs = {
          href: safe,
          rel: 'noopener noreferrer',
          target: '_blank',
          class: 'revix-doc-link',
        };
        if (mark.attrs.title) {
          attrs.title = mark.attrs.title;
        }
        return ['a', attrs, 0];
      },
    },
  },
});
