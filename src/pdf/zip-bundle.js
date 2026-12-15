import { zipSync } from 'fflate';
import { sanitizeFilename } from './limits.js';

export function createZipArchive(files) {
  const archiveEntries = {};
  const usedNames = new Set();

  for (const file of files) {
    let candidate = sanitizeFilename(file.filename, '.pdf');
    let counter = 2;
    while (usedNames.has(candidate)) {
      const stem = candidate.replace(/\.pdf$/i, '');
      candidate = `${stem}-${counter}.pdf`;
      counter++;
    }
    usedNames.add(candidate);
    archiveEntries[candidate] =
      file.bytes instanceof Uint8Array ? file.bytes : new Uint8Array(file.bytes);
  }

  return zipSync(archiveEntries, { level: 1 });
}
