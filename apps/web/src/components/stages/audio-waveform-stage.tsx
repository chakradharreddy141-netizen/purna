'use client';

import { Pause, Play, Scissors } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

interface AudioWaveformStageProps {
  audioBytes: ArrayBuffer;
  startSec: number;
  endSec: number;
  onTrimChange: (startSec: number, endSec: number) => void;
}

export function AudioWaveformStage({
  audioBytes,
  startSec,
  endSec,
  onTrimChange,
}: AudioWaveformStageProps) {
  const [peaks, setPeaks] = useState<number[]>([]);
  const [durationSec, setDurationSec] = useState<number>(0);
  const [decodeError, setDecodeError] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const audioBufRef = useRef<AudioBuffer | null>(null);
  const playbackCtxRef = useRef<AudioContext | null>(null);
  const playbackSrcRef = useRef<AudioBufferSourceNode | null>(null);
  const initialTrimRef = useRef({ startSec, endSec, onTrimChange });

  useEffect(() => {
    initialTrimRef.current = { startSec, endSec, onTrimChange };
  }, [startSec, endSec, onTrimChange]);

  useEffect(() => {
    let cancelled = false;
    const decodeCtx = new AudioContext();

    async function decode() {
      try {
        const buffer = await decodeCtx.decodeAudioData(audioBytes.slice(0));
        if (cancelled) return;
        audioBufRef.current = buffer;
        const channel = buffer.getChannelData(0);
        const barCount = 140;
        const step = Math.max(1, Math.floor(channel.length / barCount));
        const nextPeaks: number[] = [];

        for (let b = 0; b < barCount; b += 1) {
          let maxAbs = 0;
          const base = b * step;
          const end = Math.min(channel.length, base + step);
          for (let i = base; i < end; i += 1) {
            const v = Math.abs(channel[i] ?? 0);
            if (v > maxAbs) maxAbs = v;
          }
          nextPeaks.push(maxAbs);
        }

        const dur = Number(buffer.duration.toFixed(2));
        setPeaks(nextPeaks);
        setDurationSec(dur);
        setDecodeError(null);
        const { startSec: initStart, endSec: initEnd, onTrimChange: notifyTrim } = initialTrimRef.current;
        if (initEnd === 0 || initEnd > dur) {
          notifyTrim(Math.min(initStart, Math.max(0, dur - 0.1)), dur);
        }
      } catch (error) {
        if (!cancelled) {
          setDecodeError((error as Error).message || 'Could not decode waveform locally.');
        }
      } finally {
        void decodeCtx.close().catch(() => {});
      }
    }

    void decode();
    return () => {
      cancelled = true;
      if (playbackSrcRef.current) {
        try {
          playbackSrcRef.current.stop();
        } catch {
          // Ignore already stopped source
        }
      }
      if (playbackCtxRef.current) {
        void playbackCtxRef.current.close().catch(() => {});
        playbackCtxRef.current = null;
      }
    };
  }, [audioBytes]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || peaks.length === 0 || durationSec <= 0) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const styles = getComputedStyle(canvas);
    const activeColor = styles.getPropertyValue('--accent').trim() || '#0f766e';
    const mutedColor = styles.getPropertyValue('--border-strong').trim() || '#9ca3af';

    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    const effectiveEnd = endSec > 0 ? Math.min(durationSec, endSec) : durationSec;
    const startRatio = Math.max(0, Math.min(1, startSec / durationSec));
    const endRatio = Math.max(startRatio, Math.min(1, effectiveEnd / durationSec));
    const barSlot = w / peaks.length;
    const barW = Math.max(2, barSlot * 0.65);

    peaks.forEach((amp, idx) => {
      const ratio = idx / peaks.length;
      const inRange = ratio >= startRatio && ratio <= endRatio;
      const barH = Math.max(4, amp * (h - 14));
      const x = idx * barSlot;
      const y = (h - barH) / 2;
      ctx.fillStyle = inRange ? activeColor : mutedColor;
      ctx.fillRect(x, y, barW, barH);
    });
  }, [peaks, durationSec, startSec, endSec]);

  const stopPreview = () => {
    if (playbackSrcRef.current) {
      try {
        playbackSrcRef.current.stop();
      } catch {
        // Ignore stop errors
      }
      playbackSrcRef.current = null;
    }
    setPlaying(false);
  };

  const togglePlaySlice = async () => {
    if (playing) {
      stopPreview();
      return;
    }
    const buf = audioBufRef.current;
    if (!buf) return;

    const ctx = playbackCtxRef.current ?? new AudioContext();
    playbackCtxRef.current = ctx;
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }

    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(ctx.destination);
    const effectiveEnd = endSec > 0 ? Math.min(buf.duration, endSec) : buf.duration;
    const dur = Math.max(0.1, effectiveEnd - startSec);
    src.onended = () => setPlaying(false);
    playbackSrcRef.current = src;
    setPlaying(true);
    src.start(0, startSec, dur);
  };

  const effectiveEnd = endSec > 0 ? Math.min(durationSec || endSec, endSec) : durationSec;

  return (
    <section
      className="rounded-lg border p-4 sm:p-5 space-y-4"
      style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border)' }}
      data-testid="audio-waveform-stage"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Scissors className="h-4 w-4" style={{ color: 'var(--accent)' }} />
          <h2 className="font-display text-sm font-semibold">Waveform Trim Selector</h2>
        </div>

        <div className="flex items-center gap-3">
          {durationSec > 0 && (
            <span className="font-mono text-xs tabular-nums" style={{ color: 'var(--ink-secondary)' }}>
              {startSec.toFixed(2)}s - {effectiveEnd.toFixed(2)}s / {durationSec.toFixed(2)}s
            </span>
          )}
          <button
            type="button"
            disabled={durationSec <= 0}
            onClick={() => void togglePlaySlice()}
            className="inline-flex min-h-[34px] items-center gap-1.5 rounded-md border px-3 text-xs font-medium whitespace-nowrap disabled:opacity-40"
            style={{
              backgroundColor: 'var(--bg-muted)',
              borderColor: 'var(--border)',
              color: 'var(--ink-primary)',
            }}
          >
            {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
            <span>{playing ? 'Stop' : 'Preview slice'}</span>
          </button>
        </div>
      </div>

      {decodeError ? (
        <p className="font-mono text-xs" style={{ color: 'var(--ink-muted)' }}>
          Waveform unavailable for this codec ({decodeError}); numeric trim sliders still run via FFmpeg.
        </p>
      ) : (
        <div
          className="overflow-hidden rounded-md border p-2"
          style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border)' }}
        >
          <canvas ref={canvasRef} width={700} height={110} className="h-24 w-full" />
        </div>
      )}

      {durationSec > 0 && (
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
      )}
    </section>
  );
}
