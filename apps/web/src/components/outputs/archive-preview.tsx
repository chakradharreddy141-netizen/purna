'use client';

import type { ArchivePreviewData } from '@purna/core';
import { Download, File, Folder } from 'lucide-react';
import { useState } from 'react';
import { formatBytes } from '@/lib/worker-client';

export function ArchivePreview({
  data,
  onExtractEntry,
}: {
  data: ArchivePreviewData;
  onExtractEntry?: (entryPath: string) => Promise<void>;
}) {
  const [extractingPath, setExtractingPath] = useState<string | null>(null);

  const handleExtract = async (entryPath: string) => {
    if (!onExtractEntry) return;
    setExtractingPath(entryPath);
    try {
      await onExtractEntry(entryPath);
    } finally {
      setExtractingPath(null);
    }
  };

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
          {data.operation === 'create' ? 'Packed ZIP contents' : 'Archive entries'} ({data.totalEntries})
        </span>
        <span className="font-mono tabular-nums" style={{ color: 'var(--ink-muted)' }}>
          Uncompressed: {formatBytes(data.totalUncompressedBytes)} · Archive: {formatBytes(data.totalCompressedBytes)}
        </span>
      </div>

      <div className="max-h-[380px] divide-y overflow-auto" style={{ borderColor: 'var(--border)' }}>
        {data.entries.map((entry) => (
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

            <div className="flex shrink-0 items-center gap-2.5">
              <span className="font-mono tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                {entry.isDirectory ? 'dir' : formatBytes(entry.size)}
              </span>
              {!entry.isDirectory && data.operation === 'inspect' && onExtractEntry && (
                <button
                  type="button"
                  disabled={extractingPath === entry.path}
                  onClick={() => void handleExtract(entry.path)}
                  className="inline-flex min-h-[40px] items-center gap-1 rounded border px-2.5 text-[11px] font-medium whitespace-nowrap hover:border-[var(--accent)] sm:min-h-[32px] sm:px-2"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    borderColor: 'var(--border)',
                    color: 'var(--ink-primary)',
                  }}
                >
                  <Download className="h-3 w-3" />
                  <span>{extractingPath === entry.path ? 'Extracting...' : 'Extract'}</span>
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
