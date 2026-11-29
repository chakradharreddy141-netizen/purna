'use client';

import type { PdfPreviewData } from '@purna/core';
import { FileCheck2 } from 'lucide-react';
import { formatBytes } from '@/lib/worker-client';

export function PdfPreview({ data }: { data: PdfPreviewData }) {
  const delta = data.originalByteSize > 0
    ? Math.round(((data.outputByteSize - data.originalByteSize) / data.originalByteSize) * 100)
    : 0;

  return (
    <div
      className="rounded-lg border p-4 space-y-3"
      style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border)' }}
    >
      <div className="flex items-start gap-3">
        <div
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md border"
          style={{
            backgroundColor: 'var(--bg-muted)',
            borderColor: 'var(--border)',
            color: 'var(--accent)',
          }}
        >
          <FileCheck2 className="h-5 w-5" />
        </div>
        <div className="space-y-1">
          <p className="text-sm font-medium" style={{ color: 'var(--ink-primary)' }}>
            {data.summaryText}
          </p>
          <div className="flex flex-wrap items-center gap-3 font-mono text-xs tabular-nums" style={{ color: 'var(--ink-muted)' }}>
            <span>Pages: {data.pageCount}</span>
            <span>Input: {formatBytes(data.originalByteSize)}</span>
            <span>Output: {formatBytes(data.outputByteSize)}</span>
            {delta !== 0 && (
              <span style={{ color: delta < 0 ? 'var(--status-local-ink)' : 'var(--ink-secondary)' }}>
                ({delta > 0 ? `+${delta}%` : `${delta}%`})
              </span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
