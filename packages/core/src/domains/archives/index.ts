import { gzipSync, unzipSync, zipSync } from 'fflate';
import { detectFileType } from '../../detection/detect';
import type { ScratchStorage } from '../../storage/opfs';
import {
  createDomainEngineApi,
  getInputBytes,
  toArrayBuffer,
  type LocalToolHandler,
} from '../../tools/runner';
import type { ArchiveEntryInfo, WorkerOutputArtifact } from '../../worker/protocol';
import {
  boundedGunzip,
  MAX_BROWSER_ARCHIVE_BYTES,
  MAX_BROWSER_ARCHIVE_ENTRIES,
  parseCompressionLevel,
  runArchiveDiffClean,
  runGzipZlibCodec,
  runTarGzipToolkit,
} from './tar-ops';

function isGzipInput(name: string, mime: string, rawBytes: Uint8Array): boolean {
  return (
    mime === 'application/gzip' ||
    name.toLowerCase().endsWith('.gz') ||
    (rawBytes[0] === 0x1f && rawBytes[1] === 0x8b)
  );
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
  const filter = typeof rawParams.filterPattern === 'string' ? rawParams.filterPattern : '';
  const entries: ArchiveEntryInfo[] = [];

  if (isGzipInput(input.name, input.mime, rawBytes)) {
    const decompressed = boundedGunzip(rawBytes);
    const innerName = input.name.replace(/\.gz$/i, '') || 'extracted.bin';
    entries.push({
      path: innerName,
      size: decompressed.byteLength,
      compressedSize: rawBytes.byteLength,
      isDirectory: false,
    });
  } else {
    let entryCount = 0;
    let totalArchiveBytes = 0;
    unzipSync(rawBytes, {
      filter: (file) => {
        entryCount += 1;
        if (entryCount > MAX_BROWSER_ARCHIVE_ENTRIES) {
          throw new Error(
            `Archive exceeds maximum browser entry limit (${MAX_BROWSER_ARCHIVE_ENTRIES}).`,
          );
        }
        totalArchiveBytes += file.originalSize;
        if (totalArchiveBytes > MAX_BROWSER_ARCHIVE_BYTES) {
          throw new Error(
            `Archive exceeds maximum browser uncompressed size (${Math.round(MAX_BROWSER_ARCHIVE_BYTES / (1024 * 1024))} MB).`,
          );
        }
        entries.push({
          path: file.name,
          size: file.originalSize,
          compressedSize: file.size,
          isDirectory: file.name.endsWith('/'),
        });
        // Metadata inspection only; avoid retaining decompressed buffers in memory.
        return false;
      },
    });
    entries.sort((a, b) => a.path.localeCompare(b.path));
  }

  const filtered = entries.filter((entry) => matchesFilter(entry.path, filter));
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
  const level = parseCompressionLevel(rawParams.level);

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
  const compressedByPath = new Map<string, number>();
  unzipSync(zipped, {
    filter: (file) => {
      compressedByPath.set(file.name, file.size);
      return false;
    },
  });
  for (const entry of entries) {
    entry.compressedSize = compressedByPath.get(entry.path) ?? entry.size;
  }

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
  const filter = typeof rawParams.filterPattern === 'string' ? rawParams.filterPattern.trim() : '';
  let extractedEntries: Array<[string, Uint8Array]>;

  if (isGzipInput(input.name, input.mime, rawBytes)) {
    const decompressed = boundedGunzip(rawBytes);
    const innerName = input.name.replace(/\.gz$/i, '') || 'extracted.bin';
    extractedEntries =
      !filter || innerName === filter || matchesFilter(innerName, filter)
        ? [[innerName, decompressed]]
        : [];
  } else {
    let entryCount = 0;
    let selectedUncompressedBytes = 0;
    const unpacked = unzipSync(rawBytes, {
      filter: (file) => {
        entryCount += 1;
        if (entryCount > MAX_BROWSER_ARCHIVE_ENTRIES) {
          throw new Error(
            `Archive exceeds maximum browser entry limit (${MAX_BROWSER_ARCHIVE_ENTRIES}).`,
          );
        }
        if (file.name.endsWith('/')) return false;
        if (filter && file.name !== filter && !matchesFilter(file.name, filter)) {
          return false;
        }
        selectedUncompressedBytes += file.originalSize;
        if (selectedUncompressedBytes > MAX_BROWSER_ARCHIVE_BYTES) {
          throw new Error(
            `Archive exceeds maximum browser uncompressed size (${Math.round(MAX_BROWSER_ARCHIVE_BYTES / (1024 * 1024))} MB).`,
          );
        }
        return true;
      },
    });
    let actualTotal = 0;
    for (const buf of Object.values(unpacked)) {
      actualTotal += buf.byteLength;
      if (actualTotal > MAX_BROWSER_ARCHIVE_BYTES) {
        throw new Error(
          `Archive exceeds maximum browser uncompressed size (${Math.round(MAX_BROWSER_ARCHIVE_BYTES / (1024 * 1024))} MB).`,
        );
      }
    }
    extractedEntries = Object.entries(unpacked).sort(([a], [b]) => a.localeCompare(b));
  }

  const outputs: WorkerOutputArtifact[] = [];
  const usedBasenames = new Set<string>();
  let index = 0;

  for (const [entryPath, data] of extractedEntries) {
    const rawBase = entryPath.split('/').pop() || `entry-${index}`;
    const filename = sanitizeZipEntryName(rawBase, usedBasenames);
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

export { gzipSync, MAX_BROWSER_ARCHIVE_BYTES, MAX_BROWSER_ARCHIVE_ENTRIES };
