import { Inflate } from 'fflate';
import { DOCUMENT_LIMITS } from './limits.js';

const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  for (let bit = 0; bit < 8; bit++) {
    index = (index >>> 1) ^ (index & 1 ? 0xedb88320 : 0);
  }
  return index;
});

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
  return (crc ^ 0xffffffff) >>> 0;
}

function inflateEntry(input, size) {
  const output = new Uint8Array(size);
  let offset = 0;
  const stream = new Inflate((chunk) => {
    if (chunk.length > output.length - offset)
      throw new Error('ZIP entry exceeds its declared size.');
    output.set(chunk, offset);
    offset += chunk.length;
  });
  // A dishonest size must fail before the entire expanded stream is allocated.
  for (let pos = 0; pos < input.length; pos += 1024) {
    const end = Math.min(input.length, pos + 1024);
    stream.push(input.subarray(pos, end), end === input.length);
  }
  if (offset !== size) throw new Error('ZIP entry does not match its declared size.');
  return output;
}

export function unpackDocxEntries(bytes, isUnsafePath) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (offset) => view.getUint16(offset, true);
  const u32 = (offset) => view.getUint32(offset, true);
  const invalid = () => new Error('Corrupted or unsupported DOCX ZIP archive.');
  let end = bytes.length - 22;
  const lower = Math.max(0, end - 65535);
  for (; end >= lower; end--) {
    if (u32(end) === 0x06054b50 && end + 22 + u16(end + 20) === bytes.length) break;
  }
  if (end < lower || u16(end + 4) || u16(end + 6) || u16(end + 8) !== u16(end + 10)) {
    throw invalid();
  }
  const count = u16(end + 10);
  const start = u32(end + 16);
  if (start + u32(end + 12) !== end) throw invalid();
  if (count > DOCUMENT_LIMITS.maxDocxEntries)
    throw new Error('DOCX package exceeds maximum entry count.');

  const decoder = new TextDecoder('utf-8', { fatal: true });
  const names = new Set();
  const metadata = [];
  let cursor = start;
  let totalSize = 0;
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > end || u32(cursor) !== 0x02014b50) throw invalid();
    const flags = u16(cursor + 8);
    const method = u16(cursor + 10);
    const crc = u32(cursor + 16);
    const stored = u32(cursor + 20);
    const size = u32(cursor + 24);
    const nameSize = u16(cursor + 28);
    const local = u32(cursor + 42);
    const next = cursor + 46 + nameSize + u16(cursor + 30) + u16(cursor + 32);
    if (
      next > end ||
      u16(cursor + 34) ||
      flags & ~0x080e ||
      (method !== 0 && method !== 8) ||
      (method === 0 && stored !== size)
    )
      throw invalid();
    const nameBytes = bytes.subarray(cursor + 46, cursor + 46 + nameSize);
    const name = decoder.decode(nameBytes);
    if (isUnsafePath(name)) throw new Error('Unsafe ZIP entry path rejected.');
    if (names.has(name.toLowerCase())) throw new Error('Duplicate ZIP entry rejected.');
    names.add(name.toLowerCase());

    totalSize += size;
    if (totalSize > DOCUMENT_LIMITS.maxDocxUncompressedBytes) {
      throw new Error('DOCX package exceeds total uncompressed size limit.');
    }
    if (size > stored * DOCUMENT_LIMITS.maxZipCompressionRatio) {
      throw new Error('DOCX entry rejected due to excessive ZIP compression ratio.');
    }
    if (/\.(xml|rels)$/i.test(name) && size > DOCUMENT_LIMITS.maxDocxXmlBytes) {
      throw new Error('DOCX XML entry exceeds size limit.');
    }
    if (
      local + 30 > start ||
      u32(local) !== 0x04034b50 ||
      u16(local + 6) !== flags ||
      u16(local + 8) !== method ||
      u16(local + 26) !== nameSize
    )
      throw invalid();
    const data = local + 30 + nameSize + u16(local + 28);
    let dataEnd = data + stored;
    if (
      dataEnd > start ||
      nameBytes.some((byte, index) => byte !== bytes[local + 30 + index])
    ) {
      throw invalid();
    }
    if (flags & 8) {
      if (dataEnd + 4 <= start && u32(dataEnd) === 0x08074b50) dataEnd += 4;
      if (
        dataEnd + 12 > start ||
        u32(dataEnd) !== crc ||
        u32(dataEnd + 4) !== stored ||
        u32(dataEnd + 8) !== size
      )
        throw invalid();
      dataEnd += 12;
    } else if (
      u32(local + 14) !== crc ||
      u32(local + 18) !== stored ||
      u32(local + 22) !== size
    ) {
      throw invalid();
    }
    metadata.push({ name, local, data, dataEnd, stored, size, method, crc });
    cursor = next;
  }
  if (cursor !== end) throw invalid();

  let previousEnd = 0;
  const entries = Object.create(null);
  for (const item of metadata.sort((a, b) => a.local - b.local)) {
    if (item.local < previousEnd)
      throw new Error('Overlapping DOCX ZIP entries rejected.');
    previousEnd = item.dataEnd;
    const input = bytes.subarray(item.data, item.data + item.stored);
    const output = item.method === 0 ? input : inflateEntry(input, item.size);
    if (crc32(output) !== item.crc) throw new Error('DOCX ZIP checksum mismatch.');
    entries[item.name] = output;
  }
  return entries;
}
