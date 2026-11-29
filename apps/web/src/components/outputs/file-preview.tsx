'use client';

import type { FilePreviewData } from '@purna/core';
import { FileCheck } from 'lucide-react';
import { formatBytes } from '@/lib/worker-client';

export function FilePreview({ data }: { data: FilePreviewData }) {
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
          <FileCheck className="h-5 w-5" />
        </div>
        <div className="space-y-1">
          <p className="text-sm font-medium" style={{ color: 'var(--ink-primary)' }}>
            {data.summaryText}
          </p>
          <p className="font-mono text-xs tabular-nums" style={{ color: 'var(--ink-muted)' }}>
            Size: {formatBytes(data.byteSize)}
          </p>
        </div>
      </div>

      {data.textSnippet && (
        <pre
          className="max-h-48 overflow-auto rounded border p-3 font-mono text-xs leading-relaxed"
          style={{
            backgroundColor: 'var(--bg-canvas)',
            borderColor: 'var(--border)',
            color: 'var(--ink-secondary)',
          }}
        >
          {data.textSnippet}
        </pre>
      )}
    </div>
  );
}
