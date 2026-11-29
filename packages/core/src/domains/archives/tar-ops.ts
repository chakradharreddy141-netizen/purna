import { gunzipSync, gzipSync, inflateSync, unzipSync, zipSync, zlibSync } from 'fflate';
import { detectFileType } from '../../detection/detect';
import { buildZipOutputArtifact, toWinAnsiSafe } from '../../tools/binary-helpers';
import {
  getInputBytes,
  replaceExtension,
  toArrayBuffer,
  type LocalToolHandler,
} from '../../tools/runner';
import type { ArchiveEntryInfo } from '../../worker/protocol';

const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: false });

function writeOctal(buf: Uint8Array, offset: number, length: number, value: number) {
  const oct = value.toString(8).padStart(length - 1, '0');
  for (let i = 0; i < length - 1; i += 1) {
    buf[offset + i] = oct.charCodeAt(i);
  }
  buf[offset + length - 1] = 0;
}

/** Pure-TS POSIX USTAR serializer for .tar and .tar.gz creation without Node dependencies. */
export function buildTarArchive(files: Array<{ path: string; data: Uint8Array }>): Uint8Array {
  const blocks: Uint8Array[] = [];
  const nowSec = Math.floor(Date.now() / 1000);

  for (const file of files) {
    const cleanPath = toWinAnsiSafe(file.path).slice(0, 99);
    const header = new Uint8Array(512);
    header.set(UTF8_ENCODER.encode(cleanPath), 0);
    writeOctal(header, 100, 8, 0o644);
    writeOctal(header, 108, 8, 0);
    writeOctal(header, 116, 8, 0);
    writeOctal(header, 124, 12, file.data.byteLength);
    writeOctal(header, 136, 12, nowSec);
    header.fill(0x20, 148, 156); // checksum placeholder
    header[156] = 0x30; // regular file '0'
    header.set(UTF8_ENCODER.encode('ustar\0'), 257);
    header.set(UTF8_ENCODER.encode('00'), 263);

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

    if (Number.isFinite(size) && size >= 0) {
      if ((typeFlag === 0 || typeFlag === 0x30) && fullPath) {
        entries.set(fullPath, bytes.slice(offset, offset + size));
      }
      offset += Math.ceil(size / 512) * 512;
    } else {
      break;
    }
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
  const tarBytes = raw[0] === 0x1f && raw[1] === 0x8b ? gunzipSync(raw) : raw;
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
        ? gunzipSync(bytes)
        : bytes[0] === 0x78
          ? inflateSync(bytes)
          : gunzipSync(bytes);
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

  const level = Math.max(0, Math.min(9, Number(rawParams.level ?? 6) || 6)) as 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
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

export const runArchiveDiffClean: LocalToolHandler = async (jobId, inputs, _rawParams, onProgress) => {
  if (inputs.length === 0) throw new Error('Archive Diff & Cleaner requires 1 ZIP (clean) or 2 ZIPs (diff).');

  if (inputs.length >= 2) {
    onProgress?.({ jobId, stage: 'processing', percent: 50, message: 'Comparing archive entry manifests' });
    const leftMap = unzipSync(getInputBytes(inputs[0]!));
    const rightMap = unzipSync(getInputBytes(inputs[1]!));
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
  const raw = unzipSync(getInputBytes(first));
  const cleanMap: Record<string, Uint8Array> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (k.startsWith('__MACOSX/') || /(?:^|\/)(?:\.DS_Store|Thumbs\.db|desktop\.ini)$/i.test(k) || k.endsWith('/')) {
      continue;
    }
    cleanMap[k] = v;
  }
  return [
    buildZipOutputArtifact(`${jobId}-zip-clean`, `${first.name.replace(/\.zip$/i, '')}-cleaned.zip`, cleanMap),
  ];
};
