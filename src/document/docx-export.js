import {
  AlignmentType,
  BorderStyle,
  Document,
  ExternalHyperlink,
  Footer,
  Header,
  HeadingLevel,
  ImageRun,
  Packer,
  PageBreak,
  PageNumber,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  UnderlineType,
  WidthType,
} from 'docx';
import {
  DEFAULT_HEADER_FOOTER,
  DEFAULT_PAGE_SETTINGS,
  getPageDimensionsPt,
  normalizePageSettings,
} from './layout.js';
import { DOCUMENT_LIMITS } from './limits.js';
import { sanitizeSafeUrl } from './security.js';
import { resolveDocumentExportFilename } from './session.js';

export const DOCX_MIME =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

function ptToTwips(pt) {
  return Math.max(0, Math.round((Number(pt) || 0) * 20));
}

function alignToDocx(align) {
  if (align === 'center') return AlignmentType.CENTER;
  if (align === 'right') return AlignmentType.RIGHT;
  if (align === 'justify') return AlignmentType.JUSTIFIED;
  return AlignmentType.LEFT;
}

function headingLevelToDocx(level) {
  const map = [
    HeadingLevel.HEADING_1,
    HeadingLevel.HEADING_2,
    HeadingLevel.HEADING_3,
    HeadingLevel.HEADING_4,
    HeadingLevel.HEADING_5,
    HeadingLevel.HEADING_6,
  ];
  return map[Math.max(0, Math.min(5, (Number(level) || 1) - 1))];
}

function pxToHalfPoints(pxStr) {
  const n = parseFloat(String(pxStr || ''));
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return Math.round(((n * 72) / 96) * 2);
}

function buildTextRuns(node) {
  const runs = [];
  node.forEach((child) => {
    if (child.type.name === 'hard_break') {
      runs.push(new TextRun({ break: 1 }));
      return;
    }
    if (!child.isText) return;

    let bold = false;
    let italics = false;
    let underline;
    let strike = false;
    let superScript = false;
    let subScript = false;
    let font;
    let size;
    let color;
    let shading;
    let linkHref = null;

    for (const mark of child.marks) {
      if (mark.type.name === 'strong') bold = true;
      else if (mark.type.name === 'em') italics = true;
      else if (mark.type.name === 'underline') underline = { type: UnderlineType.SINGLE };
      else if (mark.type.name === 'strike') strike = true;
      else if (mark.type.name === 'superscript') superScript = true;
      else if (mark.type.name === 'subscript') subScript = true;
      else if (mark.type.name === 'font_family') {
        font = String(mark.attrs.family || '')
          .split(',')[0]
          .replace(/["']/g, '')
          .trim();
      } else if (mark.type.name === 'font_size') {
        size = pxToHalfPoints(mark.attrs.size);
      } else if (mark.type.name === 'text_color') {
        color = String(mark.attrs.color || '').replace('#', '');
      } else if (mark.type.name === 'highlight') {
        const fill = String(mark.attrs.color || '#ffc93c').replace('#', '');
        shading = { type: ShadingType.CLEAR, fill };
      } else if (mark.type.name === 'link') {
        linkHref = sanitizeSafeUrl(mark.attrs.href);
      }
    }

    const tr = new TextRun({
      text: child.text,
      bold,
      italics,
      underline,
      strike,
      superScript,
      subScript,
      font,
      size,
      color,
      shading,
    });

    if (linkHref) {
      runs.push(new ExternalHyperlink({ link: linkHref, children: [tr] }));
    } else {
      runs.push(tr);
    }
  });
  return runs;
}

async function convertWebpToPngBytes(bytes) {
  if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') {
    return null;
  }
  try {
    const blob = new Blob([bytes], { type: 'image/webp' });
    const bmp = await createImageBitmap(blob);
    const canvas = document.createElement('canvas');
    canvas.width = bmp.width;
    canvas.height = bmp.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bmp, 0, 0);
    bmp.close();
    const pngBlob = await new Promise((res) => canvas.toBlob(res, 'image/png'));
    if (!pngBlob) return null;
    return new Uint8Array(await pngBlob.arrayBuffer());
  } catch {
    return null;
  }
}

function buildHeaderFooterChildren(
  text,
  align,
  fontSizePt,
  colorHex,
  showNumbers,
  format,
) {
  const runs = [];
  if (text) {
    runs.push(
      new TextRun({
        text: showNumbers ? `${text}  ·  ` : text,
        size: Math.round((Number(fontSizePt) || 10) * 2),
        color: String(colorHex || '#57606a').replace('#', ''),
      }),
    );
  }
  if (showNumbers) {
    const sz = Math.round((Number(fontSizePt) || 10) * 2);
    const clr = String(colorHex || '#57606a').replace('#', '');
    runs.push(new TextRun({ text: 'Page ', size: sz, color: clr }));
    runs.push(new TextRun({ children: [PageNumber.CURRENT], size: sz, color: clr }));
    if (format !== 'pageOnly') {
      runs.push(new TextRun({ text: ' of ', size: sz, color: clr }));
      runs.push(
        new TextRun({ children: [PageNumber.TOTAL_PAGES], size: sz, color: clr }),
      );
    }
  }
  return [
    new Paragraph({
      alignment: alignToDocx(align),
      children: runs.length ? runs : [new TextRun('')],
    }),
  ];
}

export async function exportDocToDocx(
  doc,
  {
    fileName = 'Document.docx',
    pageSettings = DEFAULT_PAGE_SETTINGS,
    headerFooter = DEFAULT_HEADER_FOOTER,
    assetStore = null,
  } = {},
) {
  if (!doc) return { ok: false, error: 'No active document.' };

  const warnings = [];
  const normPage = normalizePageSettings(pageSettings);
  const { widthPt, heightPt } = getPageDimensionsPt(normPage);
  const children = [];

  async function convertNode(node, listContext = null) {
    const type = node.type.name;

    if (type === 'page_break') {
      children.push(new Paragraph({ children: [new PageBreak()] }));
      return;
    }

    if (type === 'horizontal_rule') {
      children.push(
        new Paragraph({
          border: {
            bottom: { color: 'D0D7DE', space: 1, style: BorderStyle.SINGLE, size: 6 },
          },
          children: [],
        }),
      );
      return;
    }

    if (type === 'paragraph' || type === 'heading') {
      const a = node.attrs || {};
      const opts = {
        alignment: alignToDocx(a.align),
        indent: a.indent > 0 ? { left: a.indent * 360 } : undefined,
        spacing: {
          before: ptToTwips((a.spaceBefore || 0) * 0.75),
          after: ptToTwips((a.spaceAfter ?? 8) * 0.75),
          line: Math.round((Number(a.lineHeight) || 1.5) * 240),
        },
        children: buildTextRuns(node),
      };
      if (type === 'heading') {
        opts.heading = headingLevelToDocx(a.level);
      }
      if (a.shading) {
        opts.shading = {
          type: ShadingType.CLEAR,
          fill: String(a.shading).replace('#', ''),
        };
      }
      if (listContext) {
        if (listContext.ordered) {
          opts.numbering = {
            reference: 'revix-ordered',
            level: Math.min(4, listContext.level),
          };
        } else {
          opts.bullet = { level: Math.min(4, listContext.level) };
        }
      }
      children.push(new Paragraph(opts));
      return;
    }

    if (type === 'code_block') {
      children.push(
        new Paragraph({
          shading: { type: ShadingType.CLEAR, fill: 'F4F5F6' },
          children: [
            new TextRun({ text: node.textContent, font: 'Courier New', size: 20 }),
          ],
        }),
      );
      return;
    }

    if (type === 'blockquote') {
      for (let i = 0; i < node.childCount; i++) {
        const ch = node.child(i);
        children.push(
          new Paragraph({
            indent: { left: 480 },
            border: {
              left: { color: 'FFC93C', space: 8, style: BorderStyle.SINGLE, size: 12 },
            },
            children: buildTextRuns(ch),
          }),
        );
      }
      return;
    }

    if (type === 'bullet_list' || type === 'ordered_list' || type === 'task_list') {
      const ordered = type === 'ordered_list';
      const level = listContext ? listContext.level + 1 : 0;
      for (let i = 0; i < node.childCount; i++) {
        const item = node.child(i);
        for (let j = 0; j < item.childCount; j++) {
          const sub = item.child(j);
          if (type === 'task_list' && j === 0 && sub.type.name === 'paragraph') {
            const prefix = item.attrs.checked ? '☑ ' : '☐ ';
            children.push(
              new Paragraph({
                indent: { left: (level + 1) * 360 },
                children: [new TextRun(prefix), ...buildTextRuns(sub)],
              }),
            );
          } else {
            await convertNode(sub, { ordered, level });
          }
        }
      }
      return;
    }

    if (type === 'doc_image') {
      const asset = assetStore?.get(node.attrs.assetId);
      if (!asset) {
        warnings.push('An image asset could not be resolved during DOCX export.');
        return;
      }
      let imgBytes = asset.bytes;
      let imgType = asset.mime === 'image/jpeg' ? 'jpg' : 'png';
      if (asset.mime === 'image/webp') {
        const converted = await convertWebpToPngBytes(asset.bytes);
        if (converted) {
          imgBytes = converted;
          imgType = 'png';
        } else {
          warnings.push(
            'WebP image could not be transcoded to PNG in this environment; skipped.',
          );
          return;
        }
      }
      children.push(
        new Paragraph({
          alignment: alignToDocx(node.attrs.align || 'center'),
          children: [
            new ImageRun({
              type: imgType,
              data: imgBytes,
              transformation: {
                width: Number(node.attrs.width) || 320,
                height: Number(node.attrs.height) || 240,
              },
              altText: {
                title: node.attrs.alt || 'Image',
                description: node.attrs.alt || '',
                name: asset.fileName || 'image',
              },
            }),
          ],
        }),
      );
      if (node.attrs.caption) {
        children.push(
          new Paragraph({
            alignment: alignToDocx(node.attrs.align || 'center'),
            children: [
              new TextRun({
                text: node.attrs.caption,
                italics: true,
                size: 18,
                color: '57606A',
              }),
            ],
          }),
        );
      }
      return;
    }

    if (type === 'table') {
      const rows = [];
      for (let r = 0; r < node.childCount; r++) {
        const rowNode = node.child(r);
        const cells = [];
        let isHdr = false;
        for (let c = 0; c < rowNode.childCount; c++) {
          const cellNode = rowNode.child(c);
          if (cellNode.type.name === 'table_header') isHdr = true;
          const cellChildren = [];
          cellNode.forEach((p) => {
            if (p.type.name === 'paragraph' || p.type.name === 'heading') {
              cellChildren.push(
                new Paragraph({
                  alignment: alignToDocx(cellNode.attrs.textAlign || p.attrs.align),
                  children: buildTextRuns(p),
                }),
              );
            }
          });
          cells.push(
            new TableCell({
              columnSpan: Number(cellNode.attrs.colspan) || 1,
              rowSpan: Number(cellNode.attrs.rowspan) || 1,
              shading: cellNode.attrs.background
                ? {
                    type: ShadingType.CLEAR,
                    fill: String(cellNode.attrs.background).replace('#', ''),
                  }
                : undefined,
              children: cellChildren.length ? cellChildren : [new Paragraph('')],
            }),
          );
        }
        rows.push(new TableRow({ tableHeader: isHdr, children: cells }));
      }
      children.push(
        new Table({
          width: { size: 100, type: WidthType.PERCENTAGE },
          rows,
        }),
      );
    }
  }

  for (let i = 0; i < doc.childCount; i++) {
    await convertNode(doc.child(i));
  }

  const hf = { ...DEFAULT_HEADER_FOOTER, ...headerFooter };
  const docxDoc = new Document({
    numbering: {
      config: [
        {
          reference: 'revix-ordered',
          levels: [0, 1, 2, 3, 4].map((lvl) => ({
            level: lvl,
            format: 'decimal',
            text: `%${lvl + 1}.`,
            alignment: AlignmentType.START,
          })),
        },
      ],
    },
    sections: [
      {
        properties: {
          titlePage: Boolean(hf.differentFirstPage),
          page: {
            size: {
              width: ptToTwips(widthPt),
              height: ptToTwips(heightPt),
            },
            margin: {
              top: ptToTwips(normPage.marginTopPt),
              bottom: ptToTwips(normPage.marginBottomPt),
              left: ptToTwips(normPage.marginLeftPt),
              right: ptToTwips(normPage.marginRightPt),
              header: ptToTwips(hf.headerSpacingPt),
              footer: ptToTwips(hf.footerSpacingPt),
            },
          },
        },
        headers: hf.headerText
          ? {
              default: new Header({
                children: buildHeaderFooterChildren(
                  hf.headerText,
                  hf.headerAlign,
                  hf.fontSizePt,
                  hf.color,
                  false,
                ),
              }),
            }
          : undefined,
        footers:
          hf.footerText || hf.showPageNumbers
            ? {
                default: new Footer({
                  children: buildHeaderFooterChildren(
                    hf.footerText,
                    hf.footerAlign,
                    hf.fontSizePt,
                    hf.color,
                    hf.showPageNumbers,
                    hf.pageNumberFormat,
                  ),
                }),
              }
            : undefined,
        children: children.length ? children : [new Paragraph('')],
      },
    ],
  });

  let bytes;
  if (typeof Packer.toBlob === 'function') {
    const rawBlob = await Packer.toBlob(docxDoc);
    bytes = new Uint8Array(await rawBlob.arrayBuffer());
  } else {
    bytes = new Uint8Array(await Packer.toBuffer(docxDoc));
  }
  if (bytes.length > DOCUMENT_LIMITS.maxExportBytes) {
    return { ok: false, error: 'Exported DOCX exceeds maximum export size limit.' };
  }
  const outName = resolveDocumentExportFilename(fileName, 'docx');
  const blob = new Blob([bytes], { type: DOCX_MIME });

  return {
    ok: true,
    format: 'docx',
    fileName: outName,
    mime: DOCX_MIME,
    bytes,
    blob,
    warnings,
  };
}
