'use client';

import { extractZipPreviewFiles, type ArchivePreviewData } from '@purna/core';
import { ChevronLeft, ChevronRight, Download, Eye, File, Folder, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { PdfPreview } from '@/components/outputs/pdf-preview';
import { formatBytes } from '@/lib/worker-client';

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  svg: 'image/svg+xml',
  avif: 'image/avif',
  ico: 'image/x-icon',
};

const TEXT_EXTS = new Set([
  'txt',
  'json',
  'md',
  'csv',
  'tsv',
  'html',
  'htm',
  'xml',
  'yaml',
  'yml',
  'toml',
  'svg',
  'css',
  'srt',
  'vtt',
  'ini',
  'log',
]);

function extOf(filePath: string): string {
  const dot = filePath.lastIndexOf('.');
  return dot >= 0 ? filePath.slice(dot + 1).toLowerCase() : '';
}

function downloadRawEntry(entryPath: string, bytes: Uint8Array, mime: string): void {
  const copy = bytes.slice();
  const blob = new Blob([copy], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = entryPath.split('/').pop() || 'file';
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

interface GalleryItem {
  path: string;
  size: number;
  mime: string;
  bytes: Uint8Array;
  url: string;
}

export function ArchivePreview({
  data,
  archiveBytes,
  onExtractEntry,
}: {
  data: ArchivePreviewData;
  archiveBytes?: ArrayBuffer;
  onExtractEntry?: (entryPath: string) => Promise<void>;
}) {
  const [extractingPath, setExtractingPath] = useState<string | null>(null);
  const [gallery, setGallery] = useState<GalleryItem[]>([]);
  const [selectedGalleryIdx, setSelectedGalleryIdx] = useState<number>(0);
  const [inspectedPath, setInspectedPath] = useState<string | null>(null);

  const unpacked = useMemo(() => {
    if (!archiveBytes || archiveBytes.byteLength === 0) return {};
    return extractZipPreviewFiles(new Uint8Array(archiveBytes), {
      maxFiles: 24,
      maxTotalBytes: 25 * 1024 * 1024,
    });
  }, [archiveBytes]);

  useEffect(() => {
    let cancelled = false;
    const items: GalleryItem[] = [];
    for (const entry of data.entries) {
      if (entry.isDirectory) continue;
      const mime = IMAGE_MIME_BY_EXT[extOf(entry.path)];
      const bytes = unpacked[entry.path];
      if (mime && bytes) {
        items.push({
          path: entry.path,
          size: bytes.byteLength,
          mime,
          bytes,
          url: URL.createObjectURL(new Blob([bytes.slice()], { type: mime })),
        });
      }
    }

    queueMicrotask(() => {
      if (!cancelled) {
        setGallery(items);
        setSelectedGalleryIdx(0);
      }
    });

    return () => {
      cancelled = true;
      for (const item of items) {
        URL.revokeObjectURL(item.url);
      }
    };
  }, [data.entries, unpacked]);

  const handleExtract = async (entryPath: string) => {
    const directBytes = unpacked[entryPath];
    if (directBytes && !onExtractEntry) {
      const mime = IMAGE_MIME_BY_EXT[extOf(entryPath)] || 'application/octet-stream';
      downloadRawEntry(entryPath, directBytes, mime);
      return;
    }
    if (!onExtractEntry) return;
    setExtractingPath(entryPath);
    try {
      await onExtractEntry(entryPath);
    } finally {
      setExtractingPath(null);
    }
  };

  const activeImage = gallery[selectedGalleryIdx] ?? null;
  const inspectedBytes = inspectedPath ? unpacked[inspectedPath] : undefined;
  const inspectedExt = inspectedPath ? extOf(inspectedPath) : '';

  const previewablePdfBuffer = useMemo(() => {
    if (!inspectedBytes || inspectedExt !== 'pdf') return undefined;
    const copy = inspectedBytes.slice();
    return copy.buffer;
  }, [inspectedBytes, inspectedExt]);

  const previewableTextSnippet = useMemo(() => {
    if (!inspectedBytes || !TEXT_EXTS.has(inspectedExt)) return null;
    const limit = Math.min(inspectedBytes.byteLength, 32 * 1024);
    return new TextDecoder('utf-8', { fatal: false }).decode(inspectedBytes.subarray(0, limit));
  }, [inspectedBytes, inspectedExt]);

  return (
    <div
      className="overflow-hidden rounded-lg border"
      style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border)' }}
      data-testid="archive-preview"
    >
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5 text-xs"
        style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-muted)' }}
      >
        <span className="font-medium" style={{ color: 'var(--ink-primary)' }}>
          {gallery.length > 0
            ? `Preview (${gallery.length} ${gallery.length === 1 ? 'image' : 'images'}${data.totalEntries > gallery.length ? ` of ${data.totalEntries} files` : ''})`
            : `${data.operation === 'create' ? 'Packed ZIP contents' : 'Archive entries'} (${data.totalEntries})`}
        </span>
        <span className="font-mono tabular-nums" style={{ color: 'var(--ink-muted)' }}>
          {formatBytes(data.totalUncompressedBytes)} unpacked · {formatBytes(data.totalCompressedBytes)} ZIP
        </span>
      </div>

      {gallery.length > 0 && (
        <div className="space-y-4 border-b p-4" style={{ borderColor: 'var(--border)' }} data-testid="archive-image-gallery">
          {activeImage && (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0 flex items-center gap-2 text-xs">
                  <span className="truncate font-medium" style={{ color: 'var(--ink-primary)' }}>
                    {activeImage.path.split('/').pop()}
                  </span>
                  <span className="font-mono tabular-nums shrink-0" style={{ color: 'var(--ink-muted)' }}>
                    {selectedGalleryIdx + 1} / {gallery.length} · {formatBytes(activeImage.size)}
                  </span>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => downloadRawEntry(activeImage.path, activeImage.bytes, activeImage.mime)}
                    className="inline-flex h-9 items-center gap-1.5 rounded border px-2.5 text-xs font-medium sm:h-8"
                    style={{
                      backgroundColor: 'var(--bg-canvas)',
                      borderColor: 'var(--border)',
                      color: 'var(--ink-primary)',
                    }}
                  >
                    <Download className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} aria-hidden="true" />
                    <span>Save image</span>
                  </button>
                  {gallery.length > 1 && (
                    <>
                      <button
                        type="button"
                        disabled={selectedGalleryIdx <= 0}
                        onClick={() => setSelectedGalleryIdx((idx) => Math.max(0, idx - 1))}
                        className="inline-flex h-9 w-9 items-center justify-center rounded border disabled:opacity-35 sm:h-8 sm:w-8"
                        style={{
                          backgroundColor: 'var(--bg-canvas)',
                          borderColor: 'var(--border)',
                          color: 'var(--ink-primary)',
                        }}
                        aria-label="Previous image"
                      >
                        <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        disabled={selectedGalleryIdx >= gallery.length - 1}
                        onClick={() => setSelectedGalleryIdx((idx) => Math.min(gallery.length - 1, idx + 1))}
                        className="inline-flex h-9 w-9 items-center justify-center rounded border disabled:opacity-35 sm:h-8 sm:w-8"
                        style={{
                          backgroundColor: 'var(--bg-canvas)',
                          borderColor: 'var(--border)',
                          color: 'var(--ink-primary)',
                        }}
                        aria-label="Next image"
                      >
                        <ChevronRight className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </>
                  )}
                </div>
              </div>

              <div
                className="flex max-h-[380px] items-center justify-center overflow-auto rounded-md border p-3"
                style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border)' }}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={activeImage.url}
                  alt={activeImage.path}
                  className="max-h-[340px] w-auto rounded object-contain"
                />
              </div>
            </div>
          )}

          {gallery.length > 1 && (
            <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-6">
              {gallery.map((item, idx) => {
                const selected = idx === selectedGalleryIdx;
                return (
                  <button
                    key={item.path}
                    type="button"
                    onClick={() => setSelectedGalleryIdx(idx)}
                    aria-pressed={selected}
                    aria-label={`Preview ${item.path}`}
                    className="flex flex-col items-center gap-1 rounded border p-1.5 text-left transition-colors"
                    style={{
                      backgroundColor: selected ? 'var(--accent-soft)' : 'var(--bg-canvas)',
                      borderColor: selected ? 'var(--accent)' : 'var(--border)',
                    }}
                  >
                    <div className="flex aspect-square w-full items-center justify-center overflow-hidden rounded bg-white">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={item.url} alt={item.path} className="h-full w-full object-contain" />
                    </div>
                    <span className="w-full truncate font-mono text-[10px]" style={{ color: selected ? 'var(--accent)' : 'var(--ink-muted)' }}>
                      {item.path.split('/').pop()}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {inspectedPath && (previewablePdfBuffer || previewableTextSnippet !== null) && (
        <div className="space-y-3 border-b p-4" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-canvas)' }}>
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="truncate font-mono font-medium" style={{ color: 'var(--ink-primary)' }}>
              {inspectedPath}
            </span>
            <button
              type="button"
              onClick={() => setInspectedPath(null)}
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded border"
              style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-surface)', color: 'var(--ink-muted)' }}
              aria-label="Close entry preview"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
          {previewablePdfBuffer && (
            <PdfPreview
              outputBytes={previewablePdfBuffer}
              data={{
                pageCount: 1,
                originalByteSize: previewablePdfBuffer.byteLength,
                outputByteSize: previewablePdfBuffer.byteLength,
                summaryText: inspectedPath,
              }}
            />
          )}
          {previewableTextSnippet !== null && (
            <pre
              className="max-h-64 overflow-auto rounded border p-3 font-mono text-xs leading-relaxed"
              style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-surface)', color: 'var(--ink-primary)' }}
            >
              {previewableTextSnippet}
            </pre>
          )}
        </div>
      )}

      <div className="max-h-[300px] divide-y overflow-auto" style={{ borderColor: 'var(--border)' }}>
        {data.entries.map((entry) => {
          const entryBytes = unpacked[entry.path];
          const entryExt = extOf(entry.path);
          const isImg = Boolean(IMAGE_MIME_BY_EXT[entryExt]);
          const isInlinePreviewable = Boolean(entryBytes && (entryExt === 'pdf' || TEXT_EXTS.has(entryExt)));
          const galleryIndex = isImg ? gallery.findIndex((g) => g.path === entry.path) : -1;

          return (
            <div
              key={entry.path}
              className="flex items-center justify-between gap-3 px-4 py-2 text-xs"
              style={{ borderColor: 'var(--border)' }}
            >
              <div className="min-w-0 flex items-center gap-2">
                {entry.isDirectory ? (
                  <Folder className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--ink-muted)' }} />
                ) : (
                  <File className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--accent)' }} />
                )}
                <span className="truncate font-mono" style={{ color: 'var(--ink-primary)' }}>
                  {entry.path}
                </span>
              </div>

              <div className="flex shrink-0 items-center gap-2">
                <span className="font-mono tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                  {entry.isDirectory ? 'dir' : formatBytes(entry.size)}
                </span>
                {galleryIndex >= 0 && (
                  <button
                    type="button"
                    onClick={() => setSelectedGalleryIdx(galleryIndex)}
                    className="inline-flex min-h-[36px] items-center gap-1 rounded border px-2 text-[11px] font-medium whitespace-nowrap hover:border-[var(--accent)] sm:min-h-[30px]"
                    style={{
                      backgroundColor: 'var(--bg-canvas)',
                      borderColor: 'var(--border)',
                      color: 'var(--ink-primary)',
                    }}
                  >
                    <Eye className="h-3 w-3" aria-hidden="true" />
                    <span>View</span>
                  </button>
                )}
                {!isImg && isInlinePreviewable && (
                  <button
                    type="button"
                    onClick={() => setInspectedPath((curr) => (curr === entry.path ? null : entry.path))}
                    className="inline-flex min-h-[36px] items-center gap-1 rounded border px-2 text-[11px] font-medium whitespace-nowrap hover:border-[var(--accent)] sm:min-h-[30px]"
                    style={{
                      backgroundColor: 'var(--bg-canvas)',
                      borderColor: 'var(--border)',
                      color: 'var(--ink-primary)',
                    }}
                  >
                    <Eye className="h-3 w-3" aria-hidden="true" />
                    <span>{inspectedPath === entry.path ? 'Hide' : 'Preview'}</span>
                  </button>
                )}
                {!entry.isDirectory && (onExtractEntry || entryBytes) && (
                  <button
                    type="button"
                    disabled={extractingPath === entry.path}
                    onClick={() => void handleExtract(entry.path)}
                    className="inline-flex min-h-[36px] items-center gap-1 rounded border px-2.5 text-[11px] font-medium whitespace-nowrap hover:border-[var(--accent)] sm:min-h-[30px] sm:px-2"
                    style={{
                      backgroundColor: 'var(--bg-canvas)',
                      borderColor: 'var(--border)',
                      color: 'var(--ink-primary)',
                    }}
                  >
                    <Download className="h-3 w-3" />
                    <span>{extractingPath === entry.path ? 'Saving...' : 'Save'}</span>
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
