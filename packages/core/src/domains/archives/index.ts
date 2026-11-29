import { gunzipSync, gzipSync, unzipSync, zipSync } from 'fflate';
import { detectFileType } from '../../detection/detect';
import type { ScratchStorage } from '../../storage/opfs';
import {
  createDomainEngineApi,
  getInputBytes,
  toArrayBuffer,
  type LocalToolHandler,
} from '../../tools/runner';
import type { ArchiveEntryInfo, WorkerOutputArtifact } from '../../worker/protocol';

interface UnpackedMap {
  entries: ArchiveEntryInfo[];
  dataByPath: Map<string, Uint8Array>;
}

function readArchive(name: string, mime: string, rawBytes: Uint8Array): UnpackedMap {
  const isGzip =
    mime === 'application/gzip' ||
    name.toLowerCase().endsWith('.gz') ||
    (rawBytes[0] === 0x1f && rawBytes[1] === 0x8b);

  if (isGzip) {
    const decompressed = gunzipSync(rawBytes);
    const innerName = name.replace(/\.gz$/i, '') || 'extracted.bin';
    const dataByPath = new Map<string, Uint8Array>([[innerName, decompressed]]);
    return {
      entries: [
        {
          path: innerName,
          size: decompressed.byteLength,
          compressedSize: rawBytes.byteLength,
          isDirectory: false,
        },
      ],
      dataByPath,
    };
  }

  const unpacked = unzipSync(rawBytes);
  const entries: ArchiveEntryInfo[] = [];
  const dataByPath = new Map<string, Uint8Array>();

  for (const [entryPath, data] of Object.entries(unpacked)) {
    const isDirectory = entryPath.endsWith('/');
    entries.push({
      path: entryPath,
      size: data.byteLength,
      compressedSize: data.byteLength,
      isDirectory,
    });
    if (!isDirectory) {
      dataByPath.set(entryPath, data);
    }
  }

  entries.sort((a, b) => a.path.localeCompare(b.path));
  return { entries, dataByPath };
}

function matchesFilter(path: string, filter: string): boolean {
  if (!filter) return true;
  const normalizedFilter = filter.trim().toLowerCase();
  return path.toLowerCase().includes(normalizedFilter);
}

function sanitizeZipEntryName(name: string, used: Set<string>): string {
  const base = name.replace(/^[\\/]+/, '') || 'file';
  if (!used.has(base)) {
    used.add(base);
    return base;
  }
  const dot = base.lastIndexOf('.');
  const stem = dot > 0 ? base.slice(0, dot) : base;
  const ext = dot > 0 ? base.slice(dot) : '';
  let idx = 2;
  while (used.has(`${stem}-${idx}${ext}`)) idx += 1;
  const candidate = `${stem}-${idx}${ext}`;
  used.add(candidate);
  return candidate;
}

export const runArchiveInspector: LocalToolHandler = async (
  jobId,
  inputs,
  rawParams,
  onProgress,
) => {
  const input = inputs[0];
  if (!input) throw new Error('Archive Inspector requires one .zip or .gz file.');

  onProgress?.({ jobId, stage: 'reading', percent: 25, message: 'Reading archive directory' });
  const rawBytes = getInputBytes(input);
  const unpacked = readArchive(input.name, input.mime, rawBytes);
  const filter = typeof rawParams.filterPattern === 'string' ? rawParams.filterPattern : '';

  const filtered = unpacked.entries.filter((entry) => matchesFilter(entry.path, filter));
  const totalUncompressedBytes = filtered.reduce((sum, e) => sum + e.size, 0);

  const manifestText = `${JSON.stringify(
    {
      archive: input.name,
      totalEntries: filtered.length,
      totalUncompressedBytes,
      entries: filtered,
    },
    null,
    2,
  )}\n`;
  const manifestBytes = new TextEncoder().encode(manifestText);

  onProgress?.({ jobId, stage: 'writing', percent: 95, message: 'Building archive tree' });

  return [
    {
      id: `${jobId}-manifest`,
      filename: `${input.name.replace(/\.[^.]+$/, '')}-index.json`,
      mime: 'application/json',
      bytes: toArrayBuffer(manifestBytes),
      previewKind: 'archive',
      previewData: {
        operation: 'inspect',
        totalEntries: filtered.length,
        totalUncompressedBytes,
        totalCompressedBytes: rawBytes.byteLength,
        entries: filtered,
      },
    },
  ];
};

export const runArchiveCreate: LocalToolHandler = async (
  jobId,
  inputs,
  rawParams,
  onProgress,
) => {
  if (inputs.length === 0) {
    throw new Error('Create ZIP requires at least one staged file.');
  }

  const rawName = typeof rawParams.archiveName === 'string' ? rawParams.archiveName.trim() : '';
  const archiveName = rawName
    ? rawName.toLowerCase().endsWith('.zip')
      ? rawName
      : `${rawName}.zip`
    : 'bundle.zip';
  const level = Math.max(
    0,
    Math.min(9, typeof rawParams.level === 'number' ? Math.round(rawParams.level) : 6),
  ) as 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;

  onProgress?.({ jobId, stage: 'processing', percent: 45, message: 'Compressing files into ZIP' });

  const used = new Set<string>();
  const filesMap: Record<string, Uint8Array> = {};
  const entries: ArchiveEntryInfo[] = [];
  let totalUncompressedBytes = 0;

  for (const input of inputs) {
    const entryName = sanitizeZipEntryName(input.name, used);
    const bytes = getInputBytes(input);
    filesMap[entryName] = bytes;
    totalUncompressedBytes += bytes.byteLength;
    entries.push({
      path: entryName,
      size: bytes.byteLength,
      compressedSize: bytes.byteLength,
      isDirectory: false,
    });
  }

  const zipped = zipSync(filesMap, { level });
  onProgress?.({ jobId, stage: 'writing', percent: 95, message: 'Finalizing archive' });

  return [
    {
      id: `${jobId}-zip`,
      filename: archiveName,
      mime: 'application/zip',
      bytes: toArrayBuffer(zipped),
      previewKind: 'archive',
      previewData: {
        operation: 'create',
        totalEntries: entries.length,
        totalUncompressedBytes,
        totalCompressedBytes: zipped.byteLength,
        entries,
      },
    },
  ];
};

export const runArchiveExtract: LocalToolHandler = async (
  jobId,
  inputs,
  rawParams,
  onProgress,
) => {
  const input = inputs[0];
  if (!input) throw new Error('Extract Archive requires one .zip or .gz file.');

  onProgress?.({ jobId, stage: 'reading', percent: 25, message: 'Decompressing archive' });
  const rawBytes = getInputBytes(input);
  const unpacked = readArchive(input.name, input.mime, rawBytes);
  const filter = typeof rawParams.filterPattern === 'string' ? rawParams.filterPattern.trim() : '';

  const outputs: WorkerOutputArtifact[] = [];
  let index = 0;

  for (const [entryPath, data] of unpacked.dataByPath.entries()) {
    if (filter && entryPath !== filter && !matchesFilter(entryPath, filter)) continue;
    const filename = entryPath.split('/').pop() || `entry-${index}`;
    const detected = detectFileType(data, filename);
    const isTextLike =
      (detected.mime.startsWith('text/') ||
        detected.mime === 'application/json' ||
        detected.mime === 'application/xml' ||
        detected.mime === 'image/svg+xml') &&
      data.byteLength <= 512 * 1024;

    if (isTextLike) {
      const text = new TextDecoder('utf-8', { fatal: false }).decode(data);
      outputs.push({
        id: `${jobId}-ext-${index}`,
        filename,
        mime: detected.mime,
        bytes: toArrayBuffer(data),
        previewKind: 'code',
        previewData: {
          text,
          sourceFormat: detected.extension,
          targetFormat: detected.extension,
          mode: 'extracted',
          lineCount: text.split(/\r?\n/).length,
          byteSize: data.byteLength,
        },
      });
    } else {
      outputs.push({
        id: `${jobId}-ext-${index}`,
        filename,
        mime: detected.mime,
        bytes: toArrayBuffer(data),
        previewKind: 'file',
        previewData: {
          byteSize: data.byteLength,
          summaryText: `Extracted from ${input.name} (${entryPath})`,
        },
      });
    }
    index += 1;
  }

  if (outputs.length === 0) {
    throw new Error(
      filter
        ? `No archive entries matched filter "${filter}".`
        : 'Archive contains no extractable files.',
    );
  }

  onProgress?.({ jobId, stage: 'writing', percent: 95, message: 'Preparing extracted files' });
  return outputs;
};

import {
  runArchiveDiffClean,
  runGzipZlibCodec,
  runTarGzipToolkit,
} from './tar-ops';

export const ARCHIVES_HANDLERS: Record<string, LocalToolHandler> = {
  'archive-inspector': runArchiveInspector,
  'archive-create': runArchiveCreate,
  'archive-extract': runArchiveExtract,
  'tar-gzip-toolkit': runTarGzipToolkit,
  'gzip-zlib-codec': runGzipZlibCodec,
  'archive-diff-clean': runArchiveDiffClean,
};

export function createArchivesEngineApi(scratch?: ScratchStorage) {
  return createDomainEngineApi(ARCHIVES_HANDLERS, scratch);
}

export { gzipSync };
