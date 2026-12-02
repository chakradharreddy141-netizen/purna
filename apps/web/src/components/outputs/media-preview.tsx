'use client';

import type { MediaPreviewData } from '@purna/core';
import { AudioLines, Film } from 'lucide-react';
import { useEffect, useState } from 'react';
import { formatBytes } from '@/lib/worker-client';

export function MediaPreview({
  data,
  outputBytes,
  outputMime,
}: {
  data: MediaPreviewData;
  outputBytes?: ArrayBuffer;
  outputMime: string;
}) {
  const [mediaUrl, setMediaUrl] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (!outputBytes) {
      queueMicrotask(() => {
        if (!cancelled) setMediaUrl(null);
      });
      return () => {
        cancelled = true;
      };
    }
    const created = URL.createObjectURL(new Blob([new Uint8Array(outputBytes)], { type: outputMime }));
    queueMicrotask(() => {
      if (!cancelled) setMediaUrl(created);
    });
    return () => {
      cancelled = true;
      URL.revokeObjectURL(created);
    };
  }, [outputBytes, outputMime]);

  return (
    <div
      className="overflow-hidden rounded-lg border"
      style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border)' }}
      data-testid="media-preview"
    >
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5 text-xs"
        style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-muted)' }}
      >
        <div className="flex items-center gap-2">
          {data.kind === 'video' ? (
            <Film className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
          ) : (
            <AudioLines className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
          )}
          <span className="font-medium" style={{ color: 'var(--ink-secondary)' }}>
            {data.kind === 'video' ? 'Video preview' : 'Audio preview'}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-3 font-mono tabular-nums" style={{ color: 'var(--ink-muted)' }}>
          {data.durationSec !== undefined && <span>{data.durationSec}s</span>}
          {data.width && data.height && <span>{data.width}x{data.height}</span>}
          {data.sampleRate && <span>{data.sampleRate} Hz</span>}
          <span>
            {formatBytes(data.originalByteSize)} -&gt; {formatBytes(data.outputByteSize)}
          </span>
        </div>
      </div>

      <div className="p-4 space-y-3">
        <p className="text-xs" style={{ color: 'var(--ink-secondary)' }}>
          {data.summaryText}
        </p>

        {mediaUrl && data.kind === 'audio' && (
          <audio controls src={mediaUrl} className="w-full" />
        )}

        {mediaUrl && data.kind === 'video' && (
          <div
            className="overflow-hidden rounded-md border"
            style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-canvas)' }}
          >
            <video controls playsInline src={mediaUrl} className="mx-auto max-h-[360px] w-full object-contain" />
          </div>
        )}
      </div>
    </div>
  );
}
