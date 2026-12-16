import { readFile, readdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

export async function writeThirdPartyNotices(root, outDir) {
  const { packages } = JSON.parse(
    await readFile(resolve(root, 'package-lock.json'), 'utf8'),
  );
  const sections = [
    'REVIX third-party notices',
    'The notices below cover the locked production packages and the codec, font, and model assets distributed with REVIX.',
    'The bundled traineddata is derived from Tesseract tessdata_best, which uses Apache-2.0. See https://github.com/tesseract-ocr/tessdata_best for source and license. The Apache-2.0 terms are reproduced under tesseract.js-core.',
    'REVIX adds a local bootstrap before the Tesseract worker to supply verified model bytes and initialize their language codes.',
  ];
  for (const [path, record] of Object.entries(packages)) {
    if (!path || record.dev || record.optional) continue;
    const title = path.split('node_modules/').at(-1) + '@' + record.version;
    const folder = resolve(root, path);
    const metadata = JSON.parse(await readFile(resolve(folder, 'package.json'), 'utf8'));
    const entries = await readdir(folder, { withFileTypes: true });
    const names = entries
      .filter(
        (entry) =>
          entry.isFile() &&
          /^(licen[sc]e|copying|notice|copyright)([._-].*)?$/i.test(entry.name),
      )
      .map((entry) => entry.name)
      .sort();
    if (metadata.name === '@jsquash/webp') names.push('codec/LICENSE.codec.md');
    if (metadata.name === 'pdfjs-dist') {
      for (const dir of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
        for (const name of (await readdir(resolve(folder, dir))).sort()) {
          if (/^(license|notice)/i.test(name)) names.push(dir + '/' + name);
        }
      }
    }
    const licenses = await Promise.all(
      names.map(
        async (name) =>
          name + '\n\n' + (await readFile(resolve(folder, name), 'utf8')).trim(),
      ),
    );
    sections.push(
      [
        title + ' (' + (metadata.license || 'see package notices') + ')',
        ...licenses,
      ].join('\n\n'),
    );
  }
  await writeFile(
    resolve(outDir, 'third-party-notices.txt'),
    sections.join('\n\n' + '-'.repeat(72) + '\n\n') + '\n',
  );
}
