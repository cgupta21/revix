import { strToU8, zipSync } from 'fflate';
import { collectDocumentAssetIds } from './assets.js';
import { DOCUMENT_LIMITS } from './limits.js';
import { sanitizeSafeUrl } from './security.js';
import { resolveDocumentExportFilename } from './session.js';

function serializeInlineMarkdown(node) {
  let out = '';
  node.forEach((child) => {
    if (child.type.name === 'hard_break') {
      out += '  \n';
      return;
    }
    if (!child.isText) return;
    let txt = child.text;
    for (const m of child.marks) {
      if (m.type.name === 'strong') txt = `**${txt}**`;
      else if (m.type.name === 'em') txt = `*${txt}*`;
      else if (m.type.name === 'strike') txt = `~~${txt}~~`;
      else if (m.type.name === 'link') {
        const safe = sanitizeSafeUrl(m.attrs.href) || '#';
        txt = `[${txt}](${safe})`;
      }
    }
    out += txt;
  });
  return out;
}

export function docToMarkdownPackage(
  doc,
  { fileName = 'Document.md', assetStore = null } = {},
) {
  if (!doc) return { ok: false, error: 'No active document.' };

  const warnings = [
    'Markdown does not represent page layout, margins, headers/footers, fonts, colors, or cell spans.',
  ];
  const warningSet = new Set(warnings);
  const lines = [];
  const referencedIds = collectDocumentAssetIds(doc);
  const assetFiles = {};

  const extFromMime = (mime) =>
    mime === 'image/jpeg' ? 'jpg' : mime === 'image/webp' ? 'webp' : 'png';

  function serializeBlock(node, indent = 0) {
    const pad = '  '.repeat(indent);
    const type = node.type.name;

    if (type === 'page_break') {
      lines.push('---');
      lines.push('');
      return;
    }
    if (type === 'horizontal_rule') {
      lines.push('---');
      lines.push('');
      return;
    }
    if (type === 'heading') {
      const prefix = '#'.repeat(Math.max(1, Math.min(6, Number(node.attrs.level) || 1)));
      lines.push(`${prefix} ${serializeInlineMarkdown(node)}`);
      lines.push('');
      return;
    }
    if (type === 'paragraph') {
      lines.push(`${pad}${serializeInlineMarkdown(node)}`);
      if (indent === 0) lines.push('');
      return;
    }
    if (type === 'code_block') {
      lines.push('```');
      lines.push(node.textContent);
      lines.push('```');
      lines.push('');
      return;
    }
    if (type === 'blockquote') {
      node.forEach((ch) => {
        lines.push(`> ${serializeInlineMarkdown(ch)}`);
      });
      lines.push('');
      return;
    }
    if (type === 'bullet_list' || type === 'ordered_list' || type === 'task_list') {
      let num = node.attrs.order || 1;
      node.forEach((item) => {
        const marker =
          type === 'ordered_list'
            ? `${num++}. `
            : type === 'task_list'
              ? item.attrs.checked
                ? '- [x] '
                : '- [ ] '
              : '- ';
        item.forEach((ch, _off, idx) => {
          if (idx === 0 && ch.type.name === 'paragraph') {
            lines.push(`${pad}${marker}${serializeInlineMarkdown(ch)}`);
          } else {
            serializeBlock(ch, indent + 1);
          }
        });
      });
      if (indent === 0) lines.push('');
      return;
    }
    if (type === 'doc_image') {
      const asset = assetStore?.get(node.attrs.assetId);
      if (asset) {
        const relPath = `assets/${asset.assetId}.${extFromMime(asset.mime)}`;
        assetFiles[relPath] = asset.bytes;
        const alt = node.attrs.alt || node.attrs.caption || 'image';
        lines.push(`![${alt}](${relPath})`);
        if (node.attrs.caption) lines.push(`*${node.attrs.caption}*`);
        lines.push('');
      }
      return;
    }
    if (type === 'table') {
      let hasSpans = false;
      const rows = [];
      node.forEach((row) => {
        const cells = [];
        row.forEach((cell) => {
          if ((cell.attrs.colspan || 1) > 1 || (cell.attrs.rowspan || 1) > 1) {
            hasSpans = true;
          }
          cells.push(cell.textContent.replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim());
        });
        rows.push(cells);
      });
      if (hasSpans) {
        warningSet.add(
          'Merged table cells were flattened to standard Markdown table columns.',
        );
      }
      if (rows.length > 0) {
        lines.push(`| ${rows[0].join(' | ')} |`);
        lines.push(`| ${rows[0].map(() => '---').join(' | ')} |`);
        for (let r = 1; r < rows.length; r++) {
          lines.push(`| ${rows[r].join(' | ')} |`);
        }
        lines.push('');
      }
    }
  }

  doc.forEach((child) => serializeBlock(child, 0));
  const markdown = lines.join('\n').trimEnd() + '\n';
  const mdBytes = strToU8(markdown);

  if (referencedIds.size > 0 && Object.keys(assetFiles).length > 0) {
    const mdName = resolveDocumentExportFilename(fileName, 'md');
    const zipEntries = {
      [mdName]: mdBytes,
      ...assetFiles,
    };
    const zipBytes = zipSync(zipEntries, { level: 6 });
    if (zipBytes.length > DOCUMENT_LIMITS.maxExportBytes) {
      return {
        ok: false,
        error: 'Exported Markdown archive exceeds maximum export size limit.',
      };
    }
    const zipName = resolveDocumentExportFilename(fileName, 'zip');
    return {
      ok: true,
      format: 'markdown-zip',
      fileName: zipName,
      mime: 'application/zip',
      bytes: zipBytes,
      blob: new Blob([zipBytes], { type: 'application/zip' }),
      markdown,
      warnings: Array.from(warningSet),
    };
  }

  const outName = resolveDocumentExportFilename(fileName, 'md');
  return {
    ok: true,
    format: 'markdown',
    fileName: outName,
    mime: 'text/markdown;charset=utf-8',
    bytes: mdBytes,
    blob: new Blob([mdBytes], { type: 'text/markdown;charset=utf-8' }),
    markdown,
    warnings: Array.from(warningSet),
  };
}
