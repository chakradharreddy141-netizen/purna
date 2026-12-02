import { zipSync, zlibSync } from 'fflate';
import type { WorkerOutputArtifact } from '../worker/protocol';
import { toArrayBuffer } from './runner';

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

/** Compute standard IEEE 802.3 CRC-32 checksum over raw bytes. */
export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC_TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false);
  return out;
}

/** Encode raw RGBA pixels into a valid PNG container without relying on browser DOM. */
export function encodeRgbaPng(rgba: Uint8Array, width: number, height: number): Uint8Array {
  const stride = width * 4 + 1;
  const raw = new Uint8Array(stride * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * stride] = 0;
    raw.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * stride + 1);
  }

  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 8;
  ihdr[9] = 6; // RGBA

  const idat = zlibSync(raw, { level: 6 });
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const chunks = [sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', new Uint8Array(0))];
  const totalLen = chunks.reduce((s, c) => s + c.length, 0);
  const png = new Uint8Array(totalLen);
  let offset = 0;
  for (const chunk of chunks) {
    png.set(chunk, offset);
    offset += chunk.length;
  }
  return png;
}

/** Pack multiple PNG images (16/32/48/64/etc.) into a standards-compliant Windows .ico binary. */
export function encodeMultiIco(
  entries: Array<{ width: number; height: number; png: Uint8Array }>,
): Uint8Array {
  const headerSize = 6 + entries.length * 16;
  const payloadSize = entries.reduce((sum, entry) => sum + entry.png.length, 0);
  const out = new Uint8Array(headerSize + payloadSize);
  const view = new DataView(out.buffer);

  view.setUint16(0, 0, true); // reserved
  view.setUint16(2, 1, true); // type = 1 (ICO)
  view.setUint16(4, entries.length, true);

  let dataOffset = headerSize;
  entries.forEach((entry, idx) => {
    const dirOffset = 6 + idx * 16;
    out[dirOffset] = entry.width >= 256 ? 0 : entry.width;
    out[dirOffset + 1] = entry.height >= 256 ? 0 : entry.height;
    out[dirOffset + 2] = 0; // palette count
    out[dirOffset + 3] = 0; // reserved
    view.setUint16(dirOffset + 4, 1, true); // color planes
    view.setUint16(dirOffset + 6, 32, true); // bits per pixel
    view.setUint32(dirOffset + 8, entry.png.length, true);
    view.setUint32(dirOffset + 12, dataOffset, true);
    out.set(entry.png, dataOffset);
    dataOffset += entry.png.length;
  });

  return out;
}

/** Normalize smart quotes/dashes and strip characters unsupported by pdf-lib WinAnsi StandardFonts. */
export function toWinAnsiSafe(text: string): string {
  return text
    .replace(/[\u2018\u2019\u201A]/g, "'")
    .replace(/[\u201C\u201D\u201E]/g, '"')
    .replace(/\u2014/g, '--')
    .replace(/[\u2013\u2212]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/[\u2022\u25CF\u25AA]/g, '*')
    .replace(/\u00A0/g, ' ')
    .replace(/[^\x20-\x7E\xA1-\xFF\r\n\t]/g, '?');
}

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** Package a filename->Uint8Array map into a WorkerOutputArtifact with archive tree preview. */
export function buildZipOutputArtifact(
  id: string,
  filename: string,
  zipMap: Record<string, Uint8Array>,
  level: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 = 6,
): WorkerOutputArtifact {
  const zipped = zipSync(zipMap, { level });
  const entries = Object.entries(zipMap)
    .map(([path, buf]) => ({
      path,
      size: buf.byteLength,
      compressedSize: buf.byteLength,
      isDirectory: false,
    }))
    .sort((a, b) => a.path.localeCompare(b.path));

  return {
    id,
    filename,
    mime: 'application/zip',
    bytes: toArrayBuffer(zipped),
    previewKind: 'archive',
    previewData: {
      operation: 'create',
      totalEntries: entries.length,
      totalUncompressedBytes: entries.reduce((sum, e) => sum + e.size, 0),
      totalCompressedBytes: zipped.byteLength,
      entries,
    },
  };
}

/** Decode a WebP image into lossless PNG bytes via OffscreenCanvas for libraries without native WebP support. */
export async function normalizeWebPToPng(bytes: Uint8Array): Promise<Uint8Array> {
  if (typeof createImageBitmap === 'undefined' || typeof OffscreenCanvas === 'undefined') {
    throw new Error('Decoding WebP images requires OffscreenCanvas in the browser.');
  }
  const bitmap = await createImageBitmap(new Blob([toArrayBuffer(bytes)], { type: 'image/webp' }));
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Unable to acquire 2D canvas for WebP conversion.');
    ctx.drawImage(bitmap, 0, 0);
    const pngBlob = await canvas.convertToBlob({ type: 'image/png' });
    return new Uint8Array(await pngBlob.arrayBuffer());
  } finally {
    bitmap.close();
  }
}
