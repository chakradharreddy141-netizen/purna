'use client';

import { Film } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';

interface VideoTimelineStageProps {
  videoBytes: ArrayBuffer;
  videoMime: string;
  startSec: number;
  endSec: number;
  onTrimChange: (startSec: number, endSec: number) => void;
}

export function VideoTimelineStage({
  videoBytes,
  videoMime,
  startSec,
  endSec,
  onTrimChange,
}: VideoTimelineStageProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [durationSec, setDurationSec] = useState(0);

  const videoUrl = useMemo(
    () => URL.createObjectURL(new Blob([new Uint8Array(videoBytes)], { type: videoMime })),
    [videoBytes, videoMime],
  );

  useEffect(() => {
    return () => URL.revokeObjectURL(videoUrl);
  }, [videoUrl]);

  const effectiveEnd = endSec > 0 ? Math.min(durationSec || endSec, endSec) : durationSec;

  const setFromPlayhead = (which: 'start' | 'end') => {
    const t = Number((videoRef.current?.currentTime ?? 0).toFixed(2));
    if (which === 'start') {
      const targetEnd = effectiveEnd > t ? effectiveEnd : durationSec;
      onTrimChange(t, Number(targetEnd.toFixed(2)));
    } else {
      const nextStart = Math.min(startSec, Math.max(0, t - 0.1));
      onTrimChange(Number(nextStart.toFixed(2)), t);
    }
  };

  return (
    <section
      className="rounded-lg border p-4 sm:p-5 space-y-4"
      style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border)' }}
      data-testid="video-timeline-stage"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Film className="h-4 w-4" style={{ color: 'var(--accent)' }} />
          <h2 className="font-display text-sm font-semibold">Video Trim Timeline</h2>
        </div>
        {durationSec > 0 && (
          <span className="font-mono text-xs tabular-nums" style={{ color: 'var(--ink-secondary)' }}>
            {startSec.toFixed(2)}s - {effectiveEnd.toFixed(2)}s / {durationSec.toFixed(2)}s
          </span>
        )}
      </div>

      <div
        className="overflow-hidden rounded-md border"
        style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border)' }}
      >
        <video
          ref={videoRef}
          src={videoUrl}
          controls
          playsInline
          muted
          preload="metadata"
          onLoadedMetadata={() => {
            const dur = videoRef.current?.duration;
            if (dur && Number.isFinite(dur)) {
              const rounded = Number(dur.toFixed(2));
              setDurationSec(rounded);
              if (endSec === 0 || endSec > rounded) {
                onTrimChange(Math.min(startSec, Math.max(0, rounded - 0.1)), rounded);
              }
            }
          }}
          className="mx-auto max-h-[280px] w-full object-contain"
        />
      </div>

      {durationSec > 0 && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setFromPlayhead('start')}
              className="inline-flex min-h-[34px] items-center rounded border px-3 text-xs font-medium hover:bg-[var(--bg-muted)]"
              style={{ borderColor: 'var(--border)', color: 'var(--ink-secondary)' }}
            >
              Set Start from Playhead
            </button>
            <button
              type="button"
              onClick={() => setFromPlayhead('end')}
              className="inline-flex min-h-[34px] items-center rounded border px-3 text-xs font-medium hover:bg-[var(--bg-muted)]"
              style={{ borderColor: 'var(--border)', color: 'var(--ink-secondary)' }}
            >
              Set End from Playhead
            </button>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <label className="space-y-1 text-xs">
              <div className="flex items-center justify-between">
                <span style={{ color: 'var(--ink-secondary)' }}>Start point</span>
                <span className="font-mono tabular-nums">{startSec.toFixed(2)}s</span>
              </div>
              <input
                type="range"
                min={0}
                max={Math.max(0.1, durationSec - 0.1)}
                step={0.05}
                value={startSec}
                onChange={(e) => {
                  const nextStart = Math.min(Number(e.target.value), Math.max(0, effectiveEnd - 0.1));
                  onTrimChange(Number(nextStart.toFixed(2)), Number(effectiveEnd.toFixed(2)));
                }}
                className="w-full accent-[var(--accent)]"
              />
            </label>

            <label className="space-y-1 text-xs">
              <div className="flex items-center justify-between">
                <span style={{ color: 'var(--ink-secondary)' }}>End point</span>
                <span className="font-mono tabular-nums">{effectiveEnd.toFixed(2)}s</span>
              </div>
              <input
                type="range"
                min={Math.min(durationSec, startSec + 0.1)}
                max={durationSec}
                step={0.05}
                value={effectiveEnd}
                onChange={(e) => {
                  const nextEnd = Math.max(Number(e.target.value), startSec + 0.1);
                  onTrimChange(Number(startSec.toFixed(2)), Number(nextEnd.toFixed(2)));
                }}
                className="w-full accent-[var(--accent)]"
              />
            </label>
          </div>
        </div>
      )}
    </section>
  );
}
