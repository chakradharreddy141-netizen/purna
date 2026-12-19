'use client';

import {
  defaultConversionGraph,
  defaultRegistry,
  formatMimeLabel,
  inputCountError,
  type ImagePreviewData,
  type PipelineProgressUpdate,
  type WorkerOutputArtifact,
} from '@purna/core';
import {
  CheckCircle2,
  Columns2,
  Download,
  Pin,
  PinOff,
  Play,
  Repeat2,
  ShieldCheck,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ImageComparePreview } from '@/components/outputs/image-compare-preview';
import { conversionSummary } from '@/lib/conversion-summary';
import type { FormatPair } from '@/lib/pinned-conversion';
import type { StagedInputItem } from '@/lib/pipe-store';
import { executeMultiHopPathInBrowser } from '@/lib/pipeline-executor';
import { formatMimeChip } from '@/lib/ui-a11y';
import { downloadArtifact, formatBytes } from '@/lib/worker-client';

const PREFERRED_TARGETS_BY_MIME: Record<string, string[]> = {
  'image/png': ['image/webp', 'image/jpeg', 'image/avif', 'application/pdf'],
  'image/jpeg': ['image/webp', 'image/png', 'image/avif', 'application/pdf'],
  'image/webp': ['image/png', 'image/jpeg', 'application/pdf'],
  'image/avif': ['image/webp', 'image/png', 'image/jpeg'],
  'image/svg+xml': ['image/png', 'image/webp', 'application/pdf'],
  'application/pdf': [
    'image/png',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'text/plain',
  ],
  'text/csv': [
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/json',
    'application/vnd.apache.parquet',
  ],
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': [
    'text/csv',
    'application/json',
    'application/vnd.apache.parquet',
  ],
  'application/json': ['text/yaml', 'text/csv', 'application/xml'],
  'text/markdown': [
    'application/pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'text/html',
  ],
  'audio/wav': ['audio/mpeg', 'audio/ogg', 'audio/flac'],
  'audio/mpeg': ['audio/wav', 'audio/ogg', 'audio/flac'],
  'video/mp4': ['image/gif', 'audio/mpeg', 'video/webm'],
};

function pickSmartDefaultTarget(primaryMime: string, reachable: string[]): string {
  if (reachable.length === 0) return '';
  const preferred = PREFERRED_TARGETS_BY_MIME[primaryMime.toLowerCase()];
  if (preferred) {
    for (const candidate of preferred) {
      if (reachable.includes(candidate)) return candidate;
    }
  }
  return reachable[0] ?? '';
}

interface QuickConversionProps {
  staged: StagedInputItem[];
  localOnly: boolean;
  readingFiles: boolean;
  lastConversion: FormatPair | null;
  pinned: FormatPair | null;
  onPin: (pair: FormatPair | null) => void;
  onSuccess: (pair: FormatPair) => void;
  onRepeat: () => void;
}

// The parent keys this panel by input IDs and privacy mode. Nothing from a
// previous run (including permission to use cloud formats) crosses that boundary.
export function QuickConversion({
  staged, localOnly, readingFiles, lastConversion, pinned, onPin, onSuccess, onRepeat,
}: QuickConversionProps) {
  const primaryMime = staged[0]?.detected.mime ?? '';
  const previousTarget = lastConversion?.from === primaryMime ? lastConversion.to : '';
  const [targetMime, setTargetMime] = useState(previousTarget);
  const [cloudHops, setAllowCloudHops] = useState(false);
  const allowCloudHops = !localOnly && cloudHops;
  const conversion = useRef<AbortController | null>(null);
  const [pipeRunning, setPipeRunning] = useState(false);
  const [pipeProgress, setPipeProgress] = useState<PipelineProgressUpdate | null>(null);
  const [pipeOutputs, setPipeOutput] = useState<WorkerOutputArtifact[]>([]);
  const [pipeNotice, setPipeNotice] = useState<string | null>(null);
  const [pipeError, setPipeError] = useState<string | null>(null);
  const [showCompare, setShowCompare] = useState(true);

  const [durationMs, setDurationMs] = useState(0);
  useEffect(() => () => conversion.current?.abort(), []);

  const resetFeedback = () => {
    setPipeOutput([]);
    setPipeError(null);
    setPipeNotice(null);
  };

  const reachableTargets = useMemo(() => {
    if (!primaryMime) return [];
    const raw = defaultConversionGraph.getReachableTargets(primaryMime, {
      executableOnly: true,
      allowCloud: allowCloudHops,
    });
    const preferred = PREFERRED_TARGETS_BY_MIME[primaryMime.toLowerCase()] ?? [];
    if (preferred.length === 0) return raw;
    return [...raw].sort((a, b) => {
      const ai = preferred.indexOf(a);
      const bi = preferred.indexOf(b);
      if (ai !== -1 && bi !== -1) return ai - bi;
      if (ai !== -1) return -1;
      if (bi !== -1) return 1;
      return 0;
    });
  }, [primaryMime, allowCloudHops]);

  const effectiveTargetMime =
    targetMime && reachableTargets.includes(targetMime)
      ? targetMime
      : pickSmartDefaultTarget(primaryMime, reachableTargets);

  const quickFormatChoices = useMemo(() => reachableTargets.slice(0, 5), [reachableTargets]);

  const resolvedPath = useMemo(() => {
    if (!primaryMime || !effectiveTargetMime) return null;
    return defaultConversionGraph.findShortestPath(primaryMime, effectiveTargetMime, {
      executableOnly: true,
      allowCloud: allowCloudHops,
    });
  }, [primaryMime, effectiveTargetMime, allowCloudHops]);

  const singleImageCompareData = useMemo<{
    data: ImagePreviewData;
    outputBytes: ArrayBuffer;
    outputMime: string;
  } | null>(() => {
    if (staged.length !== 1 || pipeOutputs.length !== 1) return null;
    const src = staged[0]!;
    const out = pipeOutputs[0]!;
    if (
      !src.bytes ||
      !out.bytes ||
      !src.detected.mime.startsWith('image/') ||
      !out.mime.startsWith('image/')
    ) {
      return null;
    }
    if (out.previewKind === 'image' && out.previewData.items[0]?.originalBytes) {
      return {
        data: out.previewData,
        outputBytes: out.bytes,
        outputMime: out.mime,
      };
    }
    return {
      outputBytes: out.bytes,
      outputMime: out.mime,
      data: {
        engineUsed: 'browser',
        items: [
          {
            filename: out.filename,
            mime: out.mime,
            width: 0,
            height: 0,
            originalByteSize: src.size,
            outputByteSize: out.bytes.byteLength,
            originalBytes: src.bytes,
            originalMime: src.detected.mime,
          },
        ],
      },
    };
  }, [staged, pipeOutputs]);

  if (staged.some((item) => item.detected.mime !== primaryMime)) {
    return (
      <p role="status" className="mt-4 text-sm" style={{ color: 'var(--ink-secondary)' }}>
        Quick conversion uses one input format at a time. Remove other formats or choose a compatible tool below.
      </p>
    );
  }
  if (!reachableTargets.length && (localOnly || !defaultConversionGraph.getReachableTargets(
    primaryMime, { executableOnly: true, allowCloud: true },
  ).length)) return null;

  const firstHop = resolvedPath?.hops[0];
  const tool = firstHop && defaultRegistry.getById(firstHop.toolId);
  const countError = tool ? inputCountError(tool, staged.length) : null;
  const usesCloud = resolvedPath?.requiresCloud;
  const isPinned = pinned?.from === primaryMime && pinned.to === effectiveTargetMime;
  const resultSummary = pipeOutputs.length
    ? conversionSummary(staged, pipeOutputs)
    : null;

  const runQuickConvert = async () => {
    if (!resolvedPath || countError || readingFiles || staged.length === 0) return;
    if (conversion.current) return;
    const controller = new AbortController();
    conversion.current = controller;
    setPipeRunning(true);
    resetFeedback();
    try {
      const result = await executeMultiHopPathInBrowser({
        path: resolvedPath,
        signal: controller.signal,
        initialInputs: staged.map((s) => ({
          id: s.id,
          name: s.name,
          mime: s.detected.mime,
          bytes: s.bytes,
          rawText: s.rawText,
        })),
        onProgress: (upd) => setPipeProgress(upd),
      });
      if (controller.signal.aborted) {
        setPipeNotice('Conversion cancelled');
        return;
      }
      if (result.finalOutputs.some((output) => !output.bytes)) {
        throw new Error('No downloadable file was returned. Try opening the tool below.');
      }
      setDurationMs(result.durationMs);
      setPipeOutput(result.finalOutputs);
      setShowCompare(true);
      if (!usesCloud) onSuccess({ from: primaryMime, to: effectiveTargetMime });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (controller.signal.aborted || msg.toLowerCase().includes('cancelled')) {
        setPipeNotice('Conversion cancelled');
      } else {
        setPipeError(msg || 'Quick conversion could not finish.');
      }
    } finally {
      conversion.current = null;
      setPipeRunning(false);
      setPipeProgress(null);
    }
  };

  return (
    <div
      data-testid="omnibox-convert-panel"
      className="purna-fade-up mt-4 min-w-0 space-y-3.5 rounded-2xl border p-4 sm:p-5"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border)',
        boxShadow: 'var(--shadow-card)',
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-0.5">
          <h2 className="font-display text-base font-semibold">
            Instant convert {formatMimeChip(primaryMime)}
          </h2>
          <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
            Pick a target format and convert right here.
          </p>
        </div>
        {localOnly ? (
          <span className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium"
            style={{ color: 'var(--status-local-ink)', backgroundColor: 'var(--status-local-bg)' }}>
            <ShieldCheck className="h-3.5 w-3.5" aria-hidden /> On this device
          </span>
        ) : (
          <label className="inline-flex min-h-10 items-center gap-2 text-xs" style={{ color: 'var(--ink-secondary)' }}>
            <input
              type="checkbox"
              disabled={pipeRunning}
              checked={allowCloudHops}
              onChange={(e) => {
                setAllowCloudHops(e.target.checked);
                resetFeedback();
              }}
              className="accent-[var(--accent)]"
            />
            Allow cloud formats
          </label>
        )}
      </div>
      {!localOnly && (
        <p className="text-xs" role="status" style={{ color: usesCloud ? 'var(--status-cloud-ink)' : 'var(--ink-secondary)' }}>
          {!resolvedPath ? 'Enable cloud formats to see available conversions.'
            : usesCloud ? 'This conversion sends files to a server.'
            : 'Processed on this device.'}
        </p>
      )}

      {quickFormatChoices.length > 1 && (
        <div
          role="radiogroup"
          aria-label="Popular output formats"
          className="flex flex-wrap items-center gap-1.5"
        >
          {quickFormatChoices.map((mime) => {
            const selected = mime === effectiveTargetMime;
            return (
              <button
                key={mime}
                type="button"
                role="radio"
                aria-checked={selected}
                disabled={pipeRunning}
                onClick={() => {
                  setTargetMime(mime);
                  resetFeedback();
                }}
                className="inline-flex min-h-[34px] items-center rounded-full border px-3 text-xs font-medium transition-colors"
                style={{
                  backgroundColor: selected ? 'var(--accent)' : 'var(--bg-canvas)',
                  borderColor: selected ? 'var(--accent)' : 'var(--border)',
                  color: selected ? 'var(--accent-ink)' : 'var(--ink-secondary)',
                }}
              >
                {formatMimeChip(mime)}
              </button>
            );
          })}
        </div>
      )}

      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <select
          aria-label="Target conversion format"
          disabled={pipeRunning || !resolvedPath}
          value={effectiveTargetMime}
          onChange={(e) => {
            setTargetMime(e.target.value);
            resetFeedback();
          }}
          className="min-h-[44px] min-w-0 flex-1 rounded-xl border px-3 text-sm"
          style={{
            backgroundColor: 'var(--bg-canvas)',
            borderColor: 'var(--border)',
            color: 'var(--ink-primary)',
          }}
        >
          {reachableTargets.map((mime) => (
            <option key={mime} value={mime}>
              {formatMimeLabel(mime)}
            </option>
          ))}
        </select>

        {resultSummary && !usesCloud ? (
          <button type="button" disabled={readingFiles} onClick={onRepeat}
            className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl border px-4 text-sm font-medium transition-colors hover:border-[var(--accent)]"
            style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-canvas)' }}>
            <Repeat2 className="h-4 w-4" aria-hidden />
            Convert another {formatMimeChip(primaryMime)}
          </button>
        ) : (
          <button
            type="button"
            data-testid="omnibox-convert-btn"
            disabled={pipeRunning || !resolvedPath || Boolean(countError) || readingFiles}
            onClick={() => void runQuickConvert()}
            className="btn-primary inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-5 text-sm font-semibold"
          >
            <Play className="h-3.5 w-3.5" aria-hidden />
            <span>{pipeRunning ? 'Converting…' : usesCloud ? 'Convert in cloud' : 'Convert now'}</span>
          </button>
        )}
      </div>

      {countError && (
        <p role="status" className="text-sm" style={{ color: 'var(--ink-secondary)' }}>{countError}</p>
      )}
      {pipeRunning && (
        <button type="button" className="rounded border px-3 py-2 text-xs"
          onClick={() => conversion.current?.abort()}>Cancel conversion</button>
      )}
      {resolvedPath && resolvedPath.hops.length > 1 && (
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]" data-testid="omnibox-hop-chain">
          {resolvedPath.hops.map((hop, idx) => (
            <span
              key={hop.id}
              className="inline-flex items-center gap-1 rounded border px-2 py-0.5 font-mono"
              style={{
                backgroundColor:
                  hop.engineTarget === 'cloud-queue'
                    ? 'var(--status-cloud-bg)'
                    : 'var(--status-local-bg)',
                color:
                  hop.engineTarget === 'cloud-queue'
                    ? 'var(--status-cloud-ink)'
                    : 'var(--status-local-ink)',
                borderColor: 'var(--border)',
              }}
            >
              <span>
                {idx + 1}. {formatMimeChip(hop.fromMime)} → {formatMimeChip(hop.toMime)}
                {hop.engineTarget === 'cloud-queue' ? ' · Cloud' : ''}
              </span>
            </span>
          ))}
        </div>
      )}

      {pipeRunning && pipeProgress && (
        <div className="space-y-1.5 text-xs">
          <div className="flex justify-between">
            <span style={{ color: 'var(--ink-secondary)' }}>{pipeProgress.message}</span>
            <span className="font-mono tabular-nums">{pipeProgress.overallPercent}%</span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full" style={{ backgroundColor: 'var(--bg-muted)' }}>
            <div className="purna-shimmer-bar h-full transition-all" style={{ width: `${Math.max(8, pipeProgress.overallPercent)}%` }} />
          </div>
        </div>
      )}

      {pipeNotice && (
        <p role="status" className="text-xs" style={{ color: 'var(--ink-secondary)' }}>
          {pipeNotice}
        </p>
      )}

      {pipeError && (
        <p role="alert" className="text-xs" style={{ color: 'var(--status-danger-ink)' }}>
          {pipeError}
        </p>
      )}

      {resultSummary && (
        <section className="purna-fade-up space-y-3.5 rounded-xl border p-3.5 sm:p-4"
          style={{ backgroundColor: 'var(--status-local-bg)', borderColor: 'var(--border)' }}>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div role="status" data-testid="conversion-summary" className="space-y-1">
              <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-semibold">
                <CheckCircle2 className="h-4 w-4" style={{ color: 'var(--accent)' }} aria-hidden />
                {pipeOutputs.length} {pipeOutputs.length === 1 ? 'file' : 'files'} ready
                <span className="text-xs font-normal tabular-nums" style={{ color: 'var(--ink-secondary)' }}>
                  in {durationMs < 1000 ? `${durationMs} ms` : `${(durationMs / 1000).toFixed(1)} s`}
                </span>
              </p>
              <p className="text-sm tabular-nums" style={{ color: 'var(--ink-secondary)' }}>
                {formatBytes(resultSummary.before)} → {formatBytes(resultSummary.after)}
                {resultSummary.change && <strong> · {resultSummary.change}</strong>}
              </p>
            </div>

            {singleImageCompareData && (
              <button
                type="button"
                aria-expanded={showCompare}
                onClick={() => setShowCompare((prev) => !prev)}
                className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors hover:border-[var(--accent)]"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border)',
                  color: 'var(--ink-primary)',
                }}
              >
                <Columns2 className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} aria-hidden />
                <span>{showCompare ? 'Hide compare' : 'Compare before & after'}</span>
              </button>
            )}
          </div>

          {singleImageCompareData && showCompare && (
            <ImageComparePreview
              data={singleImageCompareData.data}
              outputBytes={singleImageCompareData.outputBytes}
              outputMime={singleImageCompareData.outputMime}
            />
          )}

          {pipeOutputs.map((output) => (
            <div key={output.id} data-testid="omnibox-convert-output"
              className="flex flex-col gap-3 border-t pt-3 sm:flex-row sm:items-center sm:justify-between"
              style={{ borderColor: 'var(--border)' }}>
              <span className="min-w-0 break-all font-mono text-xs">{output.filename}</span>
              <button
                type="button"
                onClick={() => downloadArtifact(output)}
                aria-label={`Download output • ${output.filename}`}
                className="btn-primary inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-xl px-4 text-sm font-semibold"
              >
                <Download className="h-4 w-4" aria-hidden />
                <span>Download output</span>
              </button>
            </div>
          ))}
          {!usesCloud && (
            <div className="flex flex-wrap items-center justify-between gap-x-2 border-t pt-1"
              style={{ borderColor: 'var(--border)' }}>
              <button type="button" aria-pressed={isPinned}
                className="inline-flex min-h-11 items-center gap-1.5 text-xs font-medium"
                onClick={() => onPin(isPinned ? null : { from: primaryMime, to: effectiveTargetMime })}>
                {isPinned ? <PinOff className="h-4 w-4" aria-hidden /> : <Pin className="h-4 w-4" aria-hidden />}
                {isPinned ? 'Unpin' : pinned ? 'Replace pin with' : 'Pin'} {formatMimeChip(primaryMime)} → {formatMimeChip(effectiveTargetMime)}
              </button>
              <span className="text-xs" style={{ color: 'var(--ink-secondary)' }}>
                {isPinned ? 'Pinned on this device' : 'Saves formats only'}
              </span>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
