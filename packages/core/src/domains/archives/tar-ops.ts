import {
  Gunzip,
  Unzip,
  UnzipInflate,
  UnzipPassThrough,
  Unzlib,
  gunzipSync,
  gzipSync,
  zipSync,
  zlibSync,
  type UnzipFile,
  type Unzipped,
} from 'fflate';
import { detectFileType } from '../../detection/detect';
import { buildZipOutputArtifact, toWinAnsiSafe } from '../../tools/binary-helpers';
import {
  getInputBytes,
  replaceExtension,
  toArrayBuffer,
  type LocalToolHandler,
} from '../../tools/runner';
import type { ArchiveEntryInfo } from '../../worker/protocol';

export const MAX_BROWSER_ARCHIVE_ENTRIES = 2000;
export const MAX_BROWSER_ARCHIVE_BYTES = 256 * 1024 * 1024;

const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: false });
const STREAM_CHUNK_BYTES = 65536;

export function parseCompressionLevel(raw: unknown): 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 {
  const parsed =
    typeof raw === 'number'
      ? raw
      : typeof raw === 'string' && raw.trim() !== ''
        ? Number(raw)
        : NaN;
  const clamped = Number.isFinite(parsed) ? Math.max(0, Math.min(9, Math.round(parsed))) : 6;
  return clamped as 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
}

function concatChunks(chunks: Uint8Array[], totalBytes: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(totalBytes));
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export function boundedGunzip(bytes: Uint8Array, maxBytes = MAX_BROWSER_ARCHIVE_BYTES): Uint8Array {
  if (bytes.byteLength < 18 || bytes[0] !== 0x1f || bytes[1] !== 0x8b) {
    return gunzipSync(bytes);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const isize = view.getUint32(bytes.byteLength - 4, true);
  if (isize > maxBytes) {
    throw new Error(`Archive exceeds maximum browser uncompressed size (${Math.round(maxBytes / (1024 * 1024))} MB).`);
  }

  let total = 0;
  let members = 0;
  const chunks: Uint8Array[] = [];
  const gunzip = new Gunzip((chunk) => {
    total += chunk.byteLength;
    if (total > maxBytes) {
      throw new Error(`Archive exceeds maximum browser uncompressed size (${Math.round(maxBytes / (1024 * 1024))} MB).`);
    }
    if (chunk.byteLength > 0) chunks.push(chunk);
  });
  gunzip.onmember = () => {
    members += 1;
  };

  for (let off = 0; off < bytes.byteLength; off += STREAM_CHUNK_BYTES) {
    const end = Math.min(bytes.byteLength, off + STREAM_CHUNK_BYTES);
    gunzip.push(bytes.subarray(off, end), end === bytes.byteLength);
  }
  if (members === 0 && total !== isize) {
    throw new Error('Corrupt or truncated GZIP stream.');
  }
  return concatChunks(chunks, total);
}

export function boundedUnzlib(bytes: Uint8Array, maxBytes = MAX_BROWSER_ARCHIVE_BYTES): Uint8Array {
  let total = 0;
  const chunks: Uint8Array[] = [];
  const unzlib = new Unzlib((chunk) => {
    total += chunk.byteLength;
    if (total > maxBytes) {
      throw new Error(`Archive exceeds maximum browser uncompressed size (${Math.round(maxBytes / (1024 * 1024))} MB).`);
    }
    if (chunk.byteLength > 0) chunks.push(chunk);
  });

  for (let off = 0; off < bytes.byteLength; off += STREAM_CHUNK_BYTES) {
    const end = Math.min(bytes.byteLength, off + STREAM_CHUNK_BYTES);
    unzlib.push(bytes.subarray(off, end), end === bytes.byteLength);
  }
  return concatChunks(chunks, total);
}

export function boundedUnzipSync(
  rawBytes: Uint8Array,
  userFilter?: (file: Pick<UnzipFile, 'name' | 'size' | 'originalSize'>) => boolean,
): Unzipped {
  const unpacked: Unzipped = {};
  let entryCount = 0;
  let declaredBytes = 0;
  let streamedBytes = 0;
  let streamErr: Error | null = null;

  const unzip = new Unzip();
  unzip.register(UnzipInflate);
  unzip.register(UnzipPassThrough);

  unzip.onfile = (file) => {
    if (streamErr) return;
    entryCount += 1;
    if (entryCount > MAX_BROWSER_ARCHIVE_ENTRIES) {
      streamErr = new Error(`Archive exceeds maximum browser entry limit (${MAX_BROWSER_ARCHIVE_ENTRIES}).`);
      file.terminate();
      return;
    }
    if (userFilter && !userFilter(file)) {
      return;
    }
    if (file.originalSize !== undefined) {
      declaredBytes += file.originalSize;
      if (declaredBytes > MAX_BROWSER_ARCHIVE_BYTES) {
        streamErr = new Error(
          `Archive exceeds maximum browser uncompressed size (${Math.round(MAX_BROWSER_ARCHIVE_BYTES / (1024 * 1024))} MB).`,
        );
        file.terminate();
        return;
      }
    }
    const chunks: Uint8Array[] = [];
    let fileBytes = 0;
    file.ondata = (err, chunk, final) => {
      if (streamErr) return;
      if (err) {
        streamErr = err instanceof Error ? err : new Error(String(err));
        file.terminate();
        return;
      }
      if (chunk && chunk.byteLength > 0) {
        streamedBytes += chunk.byteLength;
        fileBytes += chunk.byteLength;
        if (streamedBytes > MAX_BROWSER_ARCHIVE_BYTES) {
          streamErr = new Error(
            `Archive exceeds maximum browser uncompressed size (${Math.round(MAX_BROWSER_ARCHIVE_BYTES / (1024 * 1024))} MB).`,
          );
          file.terminate();
          return;
        }
        chunks.push(chunk);
      }
      if (final) {
        unpacked[file.name] = concatChunks(chunks, fileBytes);
      }
    };
    file.start();
  };

  for (let off = 0; off < rawBytes.byteLength; off += STREAM_CHUNK_BYTES) {
    const end = Math.min(rawBytes.byteLength, off + STREAM_CHUNK_BYTES);
    unzip.push(rawBytes.subarray(off, end), end === rawBytes.byteLength);
    if (streamErr) throw streamErr;
  }
  if (streamErr) throw streamErr;
  return unpacked;
}

function isSafeArchivePreviewPath(entryPath: string): boolean {
  if (!entryPath || entryPath.endsWith('/') || entryPath.includes('..') || entryPath.startsWith('/')) {
    return false;
  }
  return !entryPath.startsWith('__MACOSX/') && !entryPath.endsWith('.DS_Store');
}

/**
 * Safely unpack a bounded set of previewable entries from a ZIP buffer for inline browser preview.
 * Prevents decompression bombs and path traversal while reusing streaming Zip limits.
 */
export function extractZipPreviewFiles(
  rawBytes: Uint8Array,
  options: { maxFiles?: number; maxTotalBytes?: number; maxSingleFileBytes?: number } = {},
): Record<string, Uint8Array> {
  const maxFiles = options.maxFiles ?? 24;
  const maxTotalBytes = options.maxTotalBytes ?? 25 * 1024 * 1024;
  const maxSingleFileBytes = options.maxSingleFileBytes ?? 10 * 1024 * 1024;

  let takenFiles = 0;
  let takenBytes = 0;

  try {
    return boundedUnzipSync(rawBytes, (file) => {
      if (!isSafeArchivePreviewPath(file.name)) return false;
      if (takenFiles >= maxFiles) return false;
      const expected = file.originalSize ?? 0;
      if (expected > maxSingleFileBytes || takenBytes + expected > maxTotalBytes) {
        return false;
      }
      takenFiles += 1;
      takenBytes += expected;
      return true;
    });
  } catch {
    return {};
  }
}

function writeOctal(buf: Uint8Array, offset: number, length: number, value: number) {
  const oct = value.toString(8).padStart(length - 1, '0');
  for (let i = 0; i < length - 1; i += 1) {
    buf[offset + i] = oct.charCodeAt(i);
  }
  buf[offset + length - 1] = 0;
}

function encodeTarUstarPath(rawPath: string): { name: Uint8Array; prefix: Uint8Array } {
  const clean = toWinAnsiSafe(rawPath);
  const fullBytes = UTF8_ENCODER.encode(clean);
  if (fullBytes.byteLength <= 99) {
    return { name: fullBytes, prefix: new Uint8Array(0) };
  }
  for (let idx = clean.lastIndexOf('/'); idx > 0; idx = clean.lastIndexOf('/', idx - 1)) {
    const prefixStr = clean.slice(0, idx);
    const nameStr = clean.slice(idx + 1);
    if (!nameStr) continue;
    const prefixBytes = UTF8_ENCODER.encode(prefixStr);
    const nameBytes = UTF8_ENCODER.encode(nameStr);
    if (prefixBytes.byteLength <= 155 && nameBytes.byteLength <= 99) {
      return { name: nameBytes, prefix: prefixBytes };
    }
  }
  throw new Error(
    `TAR path "${rawPath}" exceeds POSIX USTAR limits (max 255 chars with <=155 prefix and <=99 name).`,
  );
}

/** Pure-TS POSIX USTAR serializer for .tar and .tar.gz creation without Node dependencies. */
export function buildTarArchive(files: Array<{ path: string; data: Uint8Array }>): Uint8Array {
  const blocks: Uint8Array[] = [];
  const nowSec = Math.floor(Date.now() / 1000);

  for (const file of files) {
    const { name: nameBytes, prefix: prefixBytes } = encodeTarUstarPath(file.path);
    const header = new Uint8Array(512);
    header.set(nameBytes, 0);
    writeOctal(header, 100, 8, 0o644);
    writeOctal(header, 108, 8, 0);
    writeOctal(header, 116, 8, 0);
    writeOctal(header, 124, 12, file.data.byteLength);
    writeOctal(header, 136, 12, nowSec);
    header.fill(0x20, 148, 156); // checksum placeholder
    header[156] = 0x30; // regular file '0'
    header.set(UTF8_ENCODER.encode('ustar\0'), 257);
    header.set(UTF8_ENCODER.encode('00'), 263);
    if (prefixBytes.byteLength > 0) {
      header.set(prefixBytes, 345);
    }

    let sum = 0;
    for (let i = 0; i < 512; i += 1) sum += header[i]!;
    const chk = sum.toString(8).padStart(6, '0');
    for (let i = 0; i < 6; i += 1) header[148 + i] = chk.charCodeAt(i);
    header[154] = 0;
    header[155] = 0x20;
    blocks.push(header);

    if (file.data.byteLength > 0) {
      const paddedSize = Math.ceil(file.data.byteLength / 512) * 512;
      const body = new Uint8Array(paddedSize);
      body.set(file.data, 0);
      blocks.push(body);
    }
  }

  blocks.push(new Uint8Array(1024)); // EOF two zero blocks
  const totalLen = blocks.reduce((s, b) => s + b.length, 0);
  const out = new Uint8Array(totalLen);
  let pos = 0;
  for (const b of blocks) {
    out.set(b, pos);
    pos += b.length;
  }
  return out;
}

export function parseTarArchive(bytes: Uint8Array): Map<string, Uint8Array> {
  const entries = new Map<string, Uint8Array>();
  let offset = 0;
  let totalUncompressed = 0;
  while (offset + 512 <= bytes.length) {
    const header = bytes.subarray(offset, offset + 512);
    if (header.every((b) => b === 0)) break;

    const readStr = (start: number, len: number) =>
      UTF8_DECODER.decode(header.subarray(start, start + len)).replace(/\0[\s\S]*$/, '');
    const name = readStr(0, 100);
    const prefix = readStr(345, 155);
    const fullPath = prefix ? `${prefix}/${name}` : name;
    const sizeOct = readStr(124, 12).trim();
    const size = sizeOct ? parseInt(sizeOct, 8) : 0;
    const typeFlag = header[156];
    offset += 512;

    if (!Number.isFinite(size) || size < 0 || offset + size > bytes.length) {
      throw new Error('Corrupt or truncated TAR archive.');
    }
    if ((typeFlag === 0 || typeFlag === 0x30) && fullPath) {
      const normalized = fullPath.replace(/\\/g, '/').replace(/^\.\//, '');
      const segs = normalized.split('/');
      if (
        normalized.startsWith('/') ||
        (segs[0] && segs[0].includes(':')) ||
        segs.some((seg) => seg === '..')
      ) {
        throw new Error(`Unsafe TAR archive entry path rejected: ${fullPath}`);
      }
      if (entries.size >= MAX_BROWSER_ARCHIVE_ENTRIES) {
        throw new Error(`Archive exceeds maximum browser entry limit (${MAX_BROWSER_ARCHIVE_ENTRIES}).`);
      }
      totalUncompressed += size;
      if (totalUncompressed > MAX_BROWSER_ARCHIVE_BYTES) {
        throw new Error(
          `Archive exceeds maximum browser uncompressed size (${Math.round(MAX_BROWSER_ARCHIVE_BYTES / (1024 * 1024))} MB).`,
        );
      }
      entries.set(normalized, bytes.slice(offset, offset + size));
    }
    offset += Math.ceil(size / 512) * 512;
  }
  return entries;
}

export const runTarGzipToolkit: LocalToolHandler = async (jobId, inputs, rawParams, onProgress) => {
  const mode =
    rawParams.mode === 'create-tgz' || rawParams.mode === 'create-tar' || rawParams.mode === 'convert-to-zip'
      ? rawParams.mode
      : 'inspect';

  if (mode === 'create-tgz' || mode === 'create-tar') {
    if (inputs.length === 0) throw new Error('Create TAR/TGZ requires at least one input file.');
    onProgress?.({ jobId, stage: 'processing', percent: 50, message: 'Packing POSIX USTAR archive' });
    const files = inputs.map((item) => ({ path: item.name, data: getInputBytes(item) }));
    const tarBytes = buildTarArchive(files);
    const finalBytes = mode === 'create-tgz' ? gzipSync(tarBytes) : tarBytes;
    const ext = mode === 'create-tgz' ? 'tar.gz' : 'tar';
    const mime = mode === 'create-tgz' ? 'application/gzip' : 'application/x-tar';
    const entries: ArchiveEntryInfo[] = files.map((f) => ({
      path: f.path,
      size: f.data.byteLength,
      compressedSize: f.data.byteLength,
      isDirectory: false,
    }));
    return [
      {
        id: `${jobId}-tar`,
        filename: `bundle.${ext}`,
        mime,
        bytes: toArrayBuffer(finalBytes),
        previewKind: 'archive',
        previewData: {
          operation: 'create',
          totalEntries: entries.length,
          totalUncompressedBytes: entries.reduce((s, e) => s + e.size, 0),
          totalCompressedBytes: finalBytes.byteLength,
          entries,
        },
      },
    ];
  }

  const input = inputs[0];
  if (!input) throw new Error('TAR Toolkit requires a .tar or .tar.gz file.');
  const raw = getInputBytes(input);
  const tarBytes = raw[0] === 0x1f && raw[1] === 0x8b ? boundedGunzip(raw) : raw;
  const parsed = parseTarArchive(tarBytes);

  if (mode === 'convert-to-zip') {
    const zipMap: Record<string, Uint8Array> = {};
    for (const [k, v] of parsed.entries()) zipMap[k] = v;
    return [
      buildZipOutputArtifact(
        `${jobId}-tar-zip`,
        `${input.name.replace(/\.(?:tar\.gz|tgz|tar)$/i, '')}.zip`,
        zipMap,
      ),
    ];
  }

  const entries: ArchiveEntryInfo[] = Array.from(parsed.entries()).map(([path, buf]) => ({
    path,
    size: buf.byteLength,
    compressedSize: buf.byteLength,
    isDirectory: false,
  }));
  const json = `${JSON.stringify({ archive: input.name, entries }, null, 2)}\n`;
  const encoded = UTF8_ENCODER.encode(json);
  return [
    {
      id: `${jobId}-tar-inspect`,
      filename: replaceExtension(input.name, 'json'),
      mime: 'application/json',
      bytes: toArrayBuffer(encoded),
      previewKind: 'archive',
      previewData: {
        operation: 'inspect',
        totalEntries: entries.length,
        totalUncompressedBytes: entries.reduce((s, e) => s + e.size, 0),
        totalCompressedBytes: raw.byteLength,
        entries,
      },
    },
  ];
};

export const runGzipZlibCodec: LocalToolHandler = async (jobId, inputs, rawParams, onProgress) => {
  const input = inputs[0];
  if (!input) throw new Error('Gzip & Zlib Codec requires one file.');
  const bytes = getInputBytes(input);
  const mode = rawParams.mode === 'decompress' ? 'decompress' : rawParams.mode === 'compress-zlib' ? 'compress-zlib' : 'compress-gzip';
  onProgress?.({ jobId, stage: 'processing', percent: 55, message: 'Running stream codec' });

  if (mode === 'decompress') {
    const out =
      bytes[0] === 0x1f && bytes[1] === 0x8b
        ? boundedGunzip(bytes)
        : bytes[0] === 0x78
          ? boundedUnzlib(bytes)
          : boundedGunzip(bytes);
    const outName = input.name.replace(/\.(?:gz|zlib)$/i, '') || 'decompressed.bin';
    const detected = detectFileType(out, outName);
    return [
      {
        id: `${jobId}-gunzip`,
        filename: outName,
        mime: detected.mime,
        bytes: toArrayBuffer(out),
        previewKind: 'file',
        previewData: {
          byteSize: out.byteLength,
          summaryText: `Decompressed ${bytes.byteLength} B -> ${out.byteLength} B (${detected.mime}).`,
        },
      },
    ];
  }

  const level = parseCompressionLevel(rawParams.level);
  const out = mode === 'compress-zlib' ? zlibSync(bytes, { level }) : gzipSync(bytes, { level });
  const ext = mode === 'compress-zlib' ? 'zlib' : 'gz';
  return [
    {
      id: `${jobId}-gzip`,
      filename: `${input.name}.${ext}`,
      mime: mode === 'compress-zlib' ? 'application/zlib' : 'application/gzip',
      bytes: toArrayBuffer(out),
      previewKind: 'file',
      previewData: {
        byteSize: out.byteLength,
        summaryText: `Compressed ${bytes.byteLength} B -> ${out.byteLength} B (${ext.toUpperCase()} level ${level}).`,
      },
    },
  ];
};

function isArchiveJunkPath(entryPath: string): boolean {
  return (
    entryPath.startsWith('__MACOSX/') ||
    /(?:^|\/)(?:\.DS_Store|Thumbs\.db|desktop\.ini)$/i.test(entryPath) ||
    entryPath.endsWith('/')
  );
}

export const runArchiveDiffClean: LocalToolHandler = async (jobId, inputs, _rawParams, onProgress) => {
  if (inputs.length === 0) throw new Error('Archive Diff & Cleaner requires 1 ZIP (clean) or 2 ZIPs (diff).');

  if (inputs.length >= 2) {
    onProgress?.({ jobId, stage: 'processing', percent: 50, message: 'Comparing archive entry manifests' });
    const leftMap = boundedUnzipSync(getInputBytes(inputs[0]!));
    const rightMap = boundedUnzipSync(getInputBytes(inputs[1]!));
    const allPaths = Array.from(new Set([...Object.keys(leftMap), ...Object.keys(rightMap)])).sort();

    const added: string[] = [];
    const removed: string[] = [];
    const modified: Array<{ path: string; leftBytes: number; rightBytes: number }> = [];
    let unchangedCount = 0;

    for (const p of allPaths) {
      const a = leftMap[p];
      const b = rightMap[p];
      if (!a) added.push(p);
      else if (!b) removed.push(p);
      else if (a.byteLength !== b.byteLength || a.some((v, idx) => v !== b[idx])) {
        modified.push({ path: p, leftBytes: a.byteLength, rightBytes: b.byteLength });
      } else {
        unchangedCount += 1;
      }
    }

    const report = {
      leftArchive: inputs[0]!.name,
      rightArchive: inputs[1]!.name,
      summary: { added: added.length, removed: removed.length, modified: modified.length, unchanged: unchangedCount },
      added,
      removed,
      modified,
    };
    const json = `${JSON.stringify(report, null, 2)}\n`;
    const encoded = UTF8_ENCODER.encode(json);
    return [
      {
        id: `${jobId}-arch-diff`,
        filename: `${inputs[0]!.name.replace(/\.zip$/i, '')}-diff.json`,
        mime: 'application/json',
        bytes: toArrayBuffer(encoded),
        previewKind: 'code',
        previewData: {
          text: json,
          sourceFormat: 'zip',
          targetFormat: 'json',
          mode: 'archive-diff',
          lineCount: json.split(/\r?\n/).length,
          byteSize: encoded.byteLength,
        },
      },
    ];
  }

  // Single archive: strip __MACOSX / .DS_Store / Thumbs.db junk and recompress cleanly
  const first = inputs[0]!;
  const cleanMap = boundedUnzipSync(getInputBytes(first), (file) => !isArchiveJunkPath(file.name));
  return [
    buildZipOutputArtifact(`${jobId}-zip-clean`, `${first.name.replace(/\.zip$/i, '')}-cleaned.zip`, cleanMap),
  ];
};
