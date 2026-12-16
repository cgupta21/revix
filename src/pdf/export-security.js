import { PDFArray, PDFDict, PDFName, PDFStream } from 'pdf-lib';

const ACTION = PDFName.of('A');
const ACTION_TYPE = PDFName.of('S');
const ADDITIONAL_ACTIONS = PDFName.of('AA');
const NEXT = PDFName.of('Next');
const ACTIVE_ANNOTATIONS = new Set(['/3D', '/RichMedia', '/Screen', '/Movie', '/Sound']);

export function removeActivePdfContent(doc) {
  doc.catalog.delete(PDFName.of('OpenAction'));
  const names = doc.catalog.lookup(PDFName.of('Names'));
  if (names instanceof PDFDict) names.delete(PDFName.of('JavaScript'));
  const form = doc.catalog.lookup(PDFName.of('AcroForm'));
  if (form instanceof PDFDict) form.delete(PDFName.of('XFA'));

  const seen = new Set();
  const pending = doc.context.enumerateIndirectObjects().map(([, object]) => object);
  while (pending.length) {
    const value = pending.pop();
    if (seen.has(value)) continue;
    seen.add(value);
    if (value instanceof PDFDict) {
      value.delete(ADDITIONAL_ACTIONS);
      if (value.has(ACTION)) {
        const action = value.lookup(ACTION);
        const type =
          action instanceof PDFDict ? action.lookup(ACTION_TYPE)?.toString() : null;
        if (type === '/GoTo') action.delete(NEXT);
        else if (type === '/URI') {
          const uri = action.lookup(PDFName.of('URI'))?.decodeText?.();
          if (typeof uri === 'string' && /^(?:https?:\/\/|mailto:|tel:)/i.test(uri)) {
            action.delete(NEXT);
          } else {
            value.delete(ACTION);
          }
        } else if (action instanceof PDFDict || value.has(PDFName.of('Subtype'))) {
          value.delete(ACTION);
        }
      }
      for (const child of value.values()) pending.push(child);
    } else if (value instanceof PDFArray) {
      for (const child of value.asArray()) pending.push(child);
    } else if (value instanceof PDFStream) {
      pending.push(value.dict);
    }
  }
  for (const page of doc.getPages()) {
    const annotations = page.node.Annots();
    for (let index = (annotations?.size() || 0) - 1; index >= 0; index--) {
      const annotation = annotations.lookup(index);
      if (
        annotation instanceof PDFDict &&
        ACTIVE_ANNOTATIONS.has(annotation.lookup(PDFName.of('Subtype'))?.toString())
      ) {
        annotations.remove(index);
      }
    }
  }
}
