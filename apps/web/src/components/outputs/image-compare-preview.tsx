'use client';

import type { ImagePreviewData } from '@purna/core';
import { useEffect, useState } from 'react';
import { formatBytes } from '@/lib/worker-client';

function bytesToDataUrl(bytes: ArrayBuffer | undefined, mime: string | undefined): string | null {
  if (!bytes || !mime) return null;
  return URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: mime }));
}

export function ImageComparePreview({
  data,
  outputBytes,
  outputMime,
}: {
  data: ImagePreviewData;
  outputBytes?: ArrayBuffer;
  outputMime: string;
}) {
  const [splitPct, setSplitPct] = useState(50);
  const [urls, setUrls] = useState<{ outUrl: string | null; origUrl: string | null }>({
    outUrl: null,
    origUrl: null,
  });
  const first = data.items[0];
  const isSingleImageOutput = data.items.length === 1 && outputMime.startsWith('image/');

  useEffect(() => {
    let cancelled = false;
    const outUrl = isSingleImageOutput ? bytesToDataUrl(outputBytes, first?.mime ?? outputMime) : null;
    const origUrl =
      isSingleImageOutput && first?.originalBytes
        ? bytesToDataUrl(first.originalBytes, first.originalMime ?? first.mime)
        : null;
    queueMicrotask(() => {
      if (!cancelled) {
        setUrls({ outUrl, origUrl });
      }
    });
    return () => {
      cancelled = true;
      if (outUrl) URL.revokeObjectURL(outUrl);
      if (origUrl) URL.revokeObjectURL(origUrl);
    };
  }, [isSingleImageOutput, outputBytes, outputMime, first]);

  return (
    <div
      className="overflow-hidden rounded-lg border"
      style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border)' }}
    >
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5 text-xs"
        style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-muted)' }}
      >
        <span className="font-medium" style={{ color: 'var(--ink-secondary)' }}>
          {isSingleImageOutput ? 'Image comparison' : 'Processed preview'}
        </span>
        <span className="font-mono tabular-nums" style={{ color: 'var(--ink-muted)' }}>
          {data.items.length} {data.items.length === 1 ? 'image' : 'images'}
        </span>
      </div>

      {urls.outUrl && urls.origUrl && (
        <div className="p-4 space-y-3 border-b" style={{ borderColor: 'var(--border)' }}>
          <div className="flex items-center justify-between text-xs" style={{ color: 'var(--ink-secondary)' }}>
            <span>Original coverage</span>
            <span className="font-mono tabular-nums">{splitPct}% split</span>
          </div>

          <div
            className="relative mx-auto max-h-[360px] w-full overflow-hidden rounded-md border"
            style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-canvas)' }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={urls.outUrl}
              alt="Processed output"
              className="mx-auto block max-h-[360px] w-full object-contain"
            />
            <div
              className="pointer-events-none absolute inset-0"
              style={{ clipPath: `inset(0 ${100 - splitPct}% 0 0)` }}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={urls.origUrl}
                alt="Original input"
                className="mx-auto block h-full w-full object-contain"
              />
            </div>
            <span className="compare-label left-2">Original</span>
            <span className="compare-label right-2">Result</span>
            <span className="compare-grip" style={{ left: `${splitPct}%` }} aria-hidden>↔</span>
            <div
              className="pointer-events-none absolute inset-y-0 w-0.5"
              style={{ left: `${splitPct}%`, backgroundColor: 'var(--accent)' }}
            />
            <input
              type="range"
              min={0}
              max={100}
              value={splitPct}
              onChange={(e) => setSplitPct(Number(e.target.value))}
              aria-label="Before and after comparison slider"
              className="compare-range"
              aria-valuetext={`${splitPct}% original, ${100 - splitPct}% result`}
            />
          </div>
          <p className="text-center text-xs" style={{ color: 'var(--ink-muted)' }}>Drag the divider or use the arrow keys.</p>
        </div>
      )}

      {urls.outUrl && !urls.origUrl && (
        <div className="p-4 border-b" style={{ borderColor: 'var(--border)' }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={urls.outUrl}
            alt={first?.filename ?? 'Rendered output'}
            className="mx-auto block max-h-[360px] rounded border object-contain"
            style={{ borderColor: 'var(--border)' }}
          />
        </div>
      )}

      <div className="divide-y" style={{ borderColor: 'var(--border)' }}>
        {data.items.map((item, idx) => {
          const delta =
            item.originalByteSize > 0
              ? Math.round(((item.outputByteSize - item.originalByteSize) / item.originalByteSize) * 100)
              : 0;
          const exifEntries = item.exifTags ? Object.entries(item.exifTags) : [];

          return (
            <div key={`${item.filename}-${idx}`} className="p-4 space-y-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0 break-all font-medium" style={{ color: 'var(--ink-primary)' }}>
                  {item.filename}
                </span>
                <div className="flex flex-wrap items-center gap-2 font-mono tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                  {item.width > 0 && (
                    <span>
                      {item.originalWidth ? `${item.originalWidth}x${item.originalHeight} -> ` : ''}
                      {item.width}x{item.height}
                    </span>
                  )}
                  <span>
                    {formatBytes(item.originalByteSize)} -&gt; {formatBytes(item.outputByteSize)}
                  </span>
                  <span style={{ color: delta <= 0 ? 'var(--status-local-ink)' : 'var(--ink-secondary)' }}>
                    ({delta > 0 ? `+${delta}%` : `${delta}%`})
                  </span>
                </div>
              </div>

              {item.exifTags !== undefined && (
                <div
                  className="rounded-md border p-3 space-y-2"
                  style={{ backgroundColor: 'var(--bg-muted)', borderColor: 'var(--border)' }}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-medium" style={{ color: 'var(--ink-primary)' }}>
                      Detected EXIF / GPS tags ({exifEntries.length})
                    </span>
                    {item.exifStripped && (
                      <span
                        className="font-mono text-[11px]"
                        style={{ color: 'var(--status-local-ink)' }}
                      >
                        Metadata stripped in export
                      </span>
                    )}
                  </div>
                  {exifEntries.length === 0 ? (
                    <p style={{ color: 'var(--ink-muted)' }}>
                      No EXIF camera or GPS metadata found in source file.
                    </p>
                  ) : (
                    <div className="grid gap-1 sm:grid-cols-2 font-mono text-[11px]">
                      {exifEntries.slice(0, 16).map(([tag, val]) => (
                        <div key={tag} className="flex justify-between gap-2 truncate">
                          <span style={{ color: 'var(--ink-muted)' }}>{tag}</span>
                          <span className="truncate tabular-nums" style={{ color: 'var(--ink-primary)' }}>
                            {String(val)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
