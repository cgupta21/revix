import { DOMSerializer } from 'prosemirror-model';
import { sanitizeSafeUrl } from './security.js';

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function docToPlainText(doc) {
  if (!doc) return '';
  const blocks = [];

  function serializeBlock(node, indentLevel = 0) {
    const pad = '  '.repeat(indentLevel);
    if (node.type.name === 'paragraph' || node.type.name === 'heading') {
      blocks.push(pad + node.textContent);
    } else if (node.type.name === 'code_block') {
      blocks.push(node.textContent);
    } else if (node.type.name === 'horizontal_rule') {
      blocks.push('---');
    } else if (node.type.name === 'blockquote') {
      node.forEach((child) => {
        blocks.push(`${pad}> ${child.textContent}`);
      });
    } else if (node.type.name === 'bullet_list') {
      node.forEach((li) => {
        li.forEach((child, _off, idx) => {
          if (idx === 0) {
            blocks.push(`${pad}- ${child.textContent}`);
          } else {
            serializeBlock(child, indentLevel + 1);
          }
        });
      });
    } else if (node.type.name === 'ordered_list') {
      let num = node.attrs.order || 1;
      node.forEach((li) => {
        li.forEach((child, _off, idx) => {
          if (idx === 0) {
            blocks.push(`${pad}${num++}. ${child.textContent}`);
          } else {
            serializeBlock(child, indentLevel + 1);
          }
        });
      });
    } else if (node.type.name === 'task_list') {
      node.forEach((ti) => {
        const mark = ti.attrs.checked ? '[x]' : '[ ]';
        ti.forEach((child, _off, idx) => {
          if (idx === 0) {
            blocks.push(`${pad}${mark} ${child.textContent}`);
          } else {
            serializeBlock(child, indentLevel + 1);
          }
        });
      });
    } else if (node.type.name === 'table') {
      node.forEach((row) => {
        const cells = [];
        row.forEach((cell) => {
          cells.push(cell.textContent.replace(/\s+/g, ' ').trim());
        });
        blocks.push(pad + cells.join('\t'));
      });
    } else if (node.type.name === 'doc_image') {
      const cap = node.attrs.caption || node.attrs.alt;
      if (cap) {
        blocks.push(`${pad}[Image: ${cap}]`);
      }
    }
  }

  doc.forEach((child) => serializeBlock(child, 0));
  return blocks.join('\n');
}

function serializeNodeToHtmlString(node, assetStore = null) {
  if (node.isText) {
    let out = escapeHtml(node.text);
    for (const mark of node.marks) {
      if (mark.type.name === 'strong') out = `<strong>${out}</strong>`;
      else if (mark.type.name === 'em') out = `<em>${out}</em>`;
      else if (mark.type.name === 'underline') out = `<u>${out}</u>`;
      else if (mark.type.name === 'strike') out = `<s>${out}</s>`;
      else if (mark.type.name === 'superscript') out = `<sup>${out}</sup>`;
      else if (mark.type.name === 'subscript') out = `<sub>${out}</sub>`;
      else if (mark.type.name === 'font_family') {
        out = `<span style="font-family: ${escapeHtml(mark.attrs.family)}">${out}</span>`;
      } else if (mark.type.name === 'font_size') {
        out = `<span style="font-size: ${escapeHtml(mark.attrs.size)}">${out}</span>`;
      } else if (mark.type.name === 'text_color') {
        out = `<span style="color: ${escapeHtml(mark.attrs.color)}">${out}</span>`;
      } else if (mark.type.name === 'highlight') {
        out = `<mark style="background-color: ${escapeHtml(mark.attrs.color)}">${out}</mark>`;
      } else if (mark.type.name === 'link') {
        const safe = sanitizeSafeUrl(mark.attrs.href) || '#';
        const title = mark.attrs.title ? ` title="${escapeHtml(mark.attrs.title)}"` : '';
        out = `<a href="${escapeHtml(safe)}"${title} rel="noopener noreferrer" target="_blank">${out}</a>`;
      }
    }
    return out;
  }
  if (node.type.name === 'hard_break') return '<br>';
  if (node.type.name === 'horizontal_rule') return '<hr>';
  if (node.type.name === 'doc_image') {
    const a = node.attrs;
    const dataUrl = assetStore?.getDataUrl(a.assetId) || '';
    const srcAttr = dataUrl ? ` src="${escapeHtml(dataUrl)}"` : '';
    const cap = a.caption ? `<figcaption>${escapeHtml(a.caption)}</figcaption>` : '';
    return `<figure class="revix-doc-figure align-${escapeHtml(a.align || 'center')}"><img${srcAttr} width="${Number(a.width) || 320}" height="${Number(a.height) || 240}" alt="${escapeHtml(a.alt || '')}">${cap}</figure>`;
  }

  let inner = '';
  node.forEach((child) => {
    inner += serializeNodeToHtmlString(child, assetStore);
  });

  if (node.type.name === 'doc') return inner;
  if (node.type.name === 'code_block') return `<pre><code>${inner}</code></pre>`;
  if (node.type.name === 'blockquote') return `<blockquote>${inner}</blockquote>`;
  if (node.type.name === 'bullet_list') return `<ul>${inner}</ul>`;
  if (node.type.name === 'ordered_list') {
    const start = node.attrs.order > 1 ? ` start="${node.attrs.order}"` : '';
    return `<ol${start}>${inner}</ol>`;
  }
  if (node.type.name === 'list_item') return `<li>${inner}</li>`;
  if (node.type.name === 'task_list')
    return `<ul data-type="task-list" class="revix-task-list">${inner}</ul>`;
  if (node.type.name === 'task_item') {
    const chk = node.attrs.checked ? ' checked' : '';
    return `<li data-type="task-item" data-checked="${node.attrs.checked ? 'true' : 'false'}"><input type="checkbox" disabled${chk}> ${inner}</li>`;
  }
  if (node.type.name === 'table') return `<table><tbody>${inner}</tbody></table>`;
  if (node.type.name === 'table_row') return `<tr>${inner}</tr>`;
  if (node.type.name === 'table_cell' || node.type.name === 'table_header') {
    const tag = node.type.name === 'table_header' ? 'th' : 'td';
    const attrs = [];
    if (node.attrs.colspan > 1) attrs.push(`colspan="${node.attrs.colspan}"`);
    if (node.attrs.rowspan > 1) attrs.push(`rowspan="${node.attrs.rowspan}"`);
    const cellStyles = [];
    if (node.attrs.background)
      cellStyles.push(`background-color: ${escapeHtml(node.attrs.background)}`);
    if (node.attrs.textAlign)
      cellStyles.push(`text-align: ${escapeHtml(node.attrs.textAlign)}`);
    if (node.attrs.borderColor)
      cellStyles.push(`border-color: ${escapeHtml(node.attrs.borderColor)}`);
    if (cellStyles.length) attrs.push(`style="${cellStyles.join('; ')}"`);
    const attrStr = attrs.length ? ` ${attrs.join(' ')}` : '';
    return `<${tag}${attrStr}>${inner}</${tag}>`;
  }

  const styles = [];
  if (node.attrs?.align && node.attrs.align !== 'left') {
    styles.push(`text-align: ${escapeHtml(node.attrs.align)}`);
  }
  if (node.attrs?.indent > 0) {
    styles.push(`margin-left: ${node.attrs.indent * 24}px`);
  }
  if (node.attrs?.lineHeight && node.attrs.lineHeight !== 1.5) {
    styles.push(`line-height: ${node.attrs.lineHeight}`);
  }
  if (node.attrs?.spaceBefore > 0) {
    styles.push(`margin-top: ${node.attrs.spaceBefore}px`);
  }
  if (node.attrs?.spaceAfter !== undefined && node.attrs.spaceAfter !== 8) {
    styles.push(`margin-bottom: ${node.attrs.spaceAfter}px`);
  }
  if (node.attrs?.shading) {
    styles.push(`background-color: ${escapeHtml(node.attrs.shading)}`);
  }
  if (node.attrs?.border) {
    styles.push(`border: ${escapeHtml(node.attrs.border)}; padding: 6px 10px`);
  }
  const styleAttr = styles.length ? ` style="${styles.join('; ')}"` : '';
  if (node.type.name === 'heading') {
    const lvl = Math.max(1, Math.min(6, Number(node.attrs.level) || 1));
    return `<h${lvl}${styleAttr}>${inner}</h${lvl}>`;
  }
  return `<p${styleAttr}>${inner}</p>`;
}

export function docToStandaloneHtml(
  doc,
  { title = 'REVIX Document', assetStore = null } = {},
) {
  let bodyHtml = '';
  if (typeof document !== 'undefined') {
    const wrapper = document.createElement('div');
    const frag = DOMSerializer.fromSchema(doc.type.schema).serializeFragment(doc.content);
    wrapper.append(frag);
    for (const fig of wrapper.querySelectorAll('figure[data-revix-image="true"]')) {
      const assetId = fig.getAttribute('data-asset-id');
      const img = fig.querySelector('img');
      if (img && assetId && assetStore) {
        const dataUrl = assetStore.getDataUrl(assetId);
        if (dataUrl) img.setAttribute('src', dataUrl);
      }
    }
    for (const li of wrapper.querySelectorAll('li[data-type="task-item"]')) {
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.disabled = true;
      if (li.getAttribute('data-checked') === 'true') cb.setAttribute('checked', '');
      li.prepend(cb, ' ');
    }
    bodyHtml = wrapper.innerHTML;
  } else {
    bodyHtml = serializeNodeToHtmlString(doc, assetStore);
  }
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; max-width: 760px; margin: 40px auto; padding: 0 20px; line-height: 1.5; color: #1f2328; }
  blockquote { border-left: 3px solid #ffc93c; margin: 12px 0; padding: 4px 12px; color: #555; }
  pre { background: #f4f4f2; padding: 12px; border-radius: 6px; overflow-x: auto; }
  hr { border: 0; border-top: 1px solid #d9dadc; margin: 16px 0; }
  table { border-collapse: collapse; width: 100%; margin: 12px 0; }
  th, td { border: 1px solid #c9cdd2; padding: 6px 10px; vertical-align: top; }
  th { background: #f3f4f6; font-weight: 600; }
  ul[data-type="task-list"] { list-style: none; padding-left: 4px; }
  figure.revix-doc-figure { margin: 14px 0; }
  figure.revix-doc-figure.align-center { text-align: center; }
  figure.revix-doc-figure.align-right { text-align: right; }
  figure.revix-doc-figure img { max-width: 100%; height: auto; }
  figcaption { font-size: 0.85em; color: #555; margin-top: 4px; }
</style>
</head>
<body>
${bodyHtml}
</body>
</html>`;
}

export function extractDocumentOutline(doc) {
  const outline = [];
  if (!doc) return outline;
  doc.descendants((node, pos) => {
    if (node.type.name === 'heading') {
      outline.push({
        level: node.attrs.level,
        text: node.textContent.trim() || `Heading ${node.attrs.level}`,
        pos,
      });
    } else if (node.type.name === 'task_list') {
      node.forEach((ti) => {
        const mark = ti.attrs.checked ? '[x]' : '[ ]';
        ti.forEach((child, _off, idx) => {
          if (idx === 0) {
            blocks.push(`${pad}${mark} ${child.textContent}`);
          } else {
            serializeBlock(child, indentLevel + 1);
          }
        });
      });
    } else if (node.type.name === 'table') {
      node.forEach((row) => {
        const cells = [];
        row.forEach((cell) => {
          cells.push(cell.textContent.replace(/\s+/g, ' ').trim());
        });
        blocks.push(pad + cells.join('\t'));
      });
    } else if (node.type.name === 'doc_image') {
      const cap = node.attrs.caption || node.attrs.alt;
      if (cap) {
        blocks.push(`${pad}[Image: ${cap}]`);
      }
    }
  });
  return outline;
}

export function computeDocumentStats(doc) {
  if (!doc) {
    return { words: 0, characters: 0, paragraphs: 0 };
  }
  let paragraphs = 0;
  let characters = 0;
  let words = 0;

  doc.descendants((node) => {
    if (
      node.type.name === 'paragraph' ||
      node.type.name === 'heading' ||
      node.type.name === 'code_block'
    ) {
      paragraphs++;
      const txt = node.textContent;
      characters += txt.length;
      const trimmed = txt.trim();
      if (trimmed) {
        words += trimmed.split(/\s+/).length;
      }
    }
  });

  return { words, characters, paragraphs };
}
