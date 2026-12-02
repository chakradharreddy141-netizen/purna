'use client';

import { AudioLines, Film } from 'lucide-react';
import { useEffect, useState } from 'react';
import { formatBytes } from '@/lib/worker-client';

interface SourceMediaStageProps {
  name: string;
  mime: string;
  bytes: ArrayBuffer;
}

/** Immediate playback preview for staged audio/video inputs before running heavy conversions. */
export function SourceMediaStage({ name, mime, bytes }: SourceMediaStageProps) {
  const [url, setUrl] = useState<string | null>(null);
  const isVideo = mime.startsWith('video/');

  useEffect(() => {
    let cancelled = false;
    const objectUrl = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: mime }));
    queueMicrotask(() => {
      if (!cancelled) setUrl(objectUrl);
    });
    return () => {
      cancelled = true;
      URL.revokeObjectURL(objectUrl);
    };
  }, [bytes, mime]);

  if (!url) return null;

  return (
    <section
      className="overflow-hidden rounded-lg border"
      style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border)' }}
      data-testid="source-media-stage"
    >
      <div
        className="flex items-center justify-between gap-2 border-b px-4 py-2.5 text-xs"
        style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-muted)' }}
      >
        <div className="flex min-w-0 items-center gap-2">
          {isVideo ? (
            <Film className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--accent)' }} aria-hidden="true" />
          ) : (
            <AudioLines className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--accent)' }} aria-hidden="true" />
          )}
          <span className="truncate font-medium" style={{ color: 'var(--ink-primary)' }}>
            Input preview · {name}
          </span>
        </div>
        <span className="font-mono tabular-nums shrink-0" style={{ color: 'var(--ink-muted)' }}>
          {formatBytes(bytes.byteLength)}
        </span>
      </div>
      <div className="p-4">
        {isVideo ? (
          <div
            className="overflow-hidden rounded-md border"
            style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-canvas)' }}
          >
            <video controls playsInline src={url} className="mx-auto max-h-[320px] w-full object-contain" />
          </div>
        ) : (
          <audio controls src={url} className="w-full" />
        )}
      </div>
    </section>
  );
}
