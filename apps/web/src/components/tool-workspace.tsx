'use client';

import {
  buildDefaultParams,
  CLOUD_TOOL_QUEUES,
  resolveToolTier,
  type ToolConfig,
  type WorkerInputPayload,
} from '@purna/core';
import { AlertTriangle, ArrowLeft, Play, Square } from 'lucide-react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ParameterPanel } from '@/components/parameter-panel';
import { PrivacyBadge } from '@/components/privacy-badge';
import type { PdfPageOp } from '@/components/stages/pdf-pages-stage';
import { OutputRenderer } from '@/components/workspace/output-renderer';
import { ToolStagingZone } from '@/components/workspace/tool-staging-zone';
import { useToolExecution } from '@/hooks/use-tool-execution';
import {
  fileToStagedItem,
  rawTextToStagedItem,
  usePipeStore,
  type StagedInputItem,
} from '@/lib/pipe-store';

const PdfPagesStage = dynamic(
  () => import('@/components/stages/pdf-pages-stage').then((m) => m.PdfPagesStage),
  { ssr: false },
);

const AudioWaveformStage = dynamic(
  () => import('@/components/stages/audio-waveform-stage').then((m) => m.AudioWaveformStage),
  { ssr: false },
);

const VideoTimelineStage = dynamic(
  () => import('@/components/stages/video-timeline-stage').then((m) => m.VideoTimelineStage),
  { ssr: false },
);

interface ToolWorkspaceProps {
  tool: ToolConfig;
}

function estimateUtf8Bytes(text: string): number {
  return text.length === 0 ? 0 : text.length * 2;
}

function toWorkerInputPayload(item: StagedInputItem): WorkerInputPayload {
  return {
    id: item.id,
    name: item.name,
    mime: item.detected.mime,
    bytes: item.bytes,
    rawText: item.rawText,
  };
}

export function ToolWorkspace({ tool }: ToolWorkspaceProps) {
  const { peekStagedForTool, clearStagedForTool, recordCompletedStep } = usePipeStore();

  const [initialConsumed] = useState<StagedInputItem[]>(
    () => peekStagedForTool(tool.id) ?? [],
  );

  useEffect(() => {
    if (initialConsumed.length > 0) {
      clearStagedForTool(tool.id);
    }
  }, [tool.id, initialConsumed.length, clearStagedForTool]);

  const isDualSlot = tool.inputSlots.min === 2 && tool.inputSlots.max === 2;

  const [stagedItems, setStagedItems] = useState<StagedInputItem[]>(() =>
    isDualSlot ? [] : initialConsumed,
  );
  const [rawPasteText, setRawPasteText] = useState('');
  const [inputMode, setInputMode] = useState<'files' | 'paste'>('files');

  const [slotAItem, setSlotAItem] = useState<StagedInputItem | null>(
    () => (isDualSlot ? initialConsumed[0] ?? null : null),
  );
  const [slotBItem, setSlotBItem] = useState<StagedInputItem | null>(
    () => (isDualSlot ? initialConsumed[1] ?? null : null),
  );
  const [slotAText, setSlotAText] = useState('');
  const [slotBText, setSlotBText] = useState('');

  const [params, setParams] = useState<Record<string, unknown>>(() =>
    buildDefaultParams(tool),
  );

  const totalBytes = useMemo(() => {
    if (isDualSlot) {
      return (
        (slotAItem?.size ?? estimateUtf8Bytes(slotAText)) +
        (slotBItem?.size ?? estimateUtf8Bytes(slotBText))
      );
    }
    if (inputMode === 'paste' && stagedItems.length === 0) {
      return estimateUtf8Bytes(rawPasteText);
    }
    return stagedItems.reduce((sum, item) => sum + item.size, 0);
  }, [isDualSlot, slotAItem, slotBItem, slotAText, slotBText, inputMode, stagedItems, rawPasteText]);

  const buildWorkerInputs = useCallback((): WorkerInputPayload[] => {
    if (isDualSlot) {
      const leftItem =
        slotAItem ??
        (slotAText.length > 0 ? rawTextToStagedItem(slotAText, 'original.txt', 'paste') : null);
      const rightItem =
        slotBItem ??
        (slotBText.length > 0 ? rawTextToStagedItem(slotBText, 'modified.txt', 'paste') : null);

      const list: StagedInputItem[] = [];
      if (leftItem) list.push(leftItem);
      if (rightItem) list.push(rightItem);
      return list.map(toWorkerInputPayload);
    }

    if (stagedItems.length > 0) {
      return stagedItems.map(toWorkerInputPayload);
    }

    if (tool.supportsRawTextInput && rawPasteText.trim().length > 0) {
      return [toWorkerInputPayload(rawTextToStagedItem(rawPasteText, 'pasted-input.txt', 'paste'))];
    }

    return [];
  }, [isDualSlot, slotAItem, slotAText, slotBItem, slotBText, stagedItems, tool.supportsRawTextInput, rawPasteText]);

  const {
    running,
    progress,
    errorMsg,
    setErrorMsg,
    outputs,
    durationMs,
    fallbackNotice,
    forceLocalOverride,
    setForceLocalOverride,
    setPreferCloudForHybrid,
    resetRouteOverrides,
    guardrailDecision,
    hasCloudBackend,
    executionRoute,
    privacyStatus,
    handleRun,
    handleCancel,
    handleSelectiveArchiveExtract,
  } = useToolExecution({
    tool,
    totalBytes,
    params,
    buildWorkerInputs,
    onCompleted: recordCompletedStep,
  });

  const handleParamChange = useCallback((key: string, value: unknown) => {
    setParams((prev) => ({ ...prev, [key]: value }));
  }, []);

  const handlePdfPagesChange = useCallback((ops: PdfPageOp[]) => {
    setParams((prev) => ({ ...prev, pageOperations: ops }));
  }, []);

  const handleMediaTrimChange = useCallback((startSec: number, endSec: number) => {
    setParams((prev) => ({ ...prev, startSec, endSec }));
  }, []);

  const addFiles = useCallback(
    async (files: FileList | null) => {
      if (!files || files.length === 0) return;
      try {
        const converted = await Promise.all(
          Array.from(files).map((f) => fileToStagedItem(f, 'upload')),
        );
        resetRouteOverrides();
        setInputMode('files');
        setErrorMsg(null);
        setStagedItems((prev) => {
          if (tool.inputSlots.max === 1) return [converted[0]!];
          return [...prev, ...converted].slice(0, tool.inputSlots.max);
        });
      } catch (err) {
        setErrorMsg((err as Error).message || 'Failed to read selected file.');
      }
    },
    [tool.inputSlots.max, resetRouteOverrides, setErrorMsg],
  );

  const moveItem = (index: number, delta: -1 | 1) => {
    setStagedItems((prev) => {
      const target = index + delta;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      const [moved] = next.splice(index, 1);
      if (moved) next.splice(target, 0, moved);
      return next;
    });
  };

  const removeItem = (id: string) => {
    resetRouteOverrides();
    setStagedItems((prev) => prev.filter((x) => x.id !== id));
  };

  const assignSlotFile = async (slot: 'A' | 'B', files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    try {
      const item = await fileToStagedItem(file, 'upload');
      resetRouteOverrides();
      setErrorMsg(null);
      if (slot === 'A') setSlotAItem(item);
      else setSlotBItem(item);
    } catch (err) {
      setErrorMsg((err as Error).message || 'Failed to read selected file.');
    }
  };

  const clearSlotItem = (slot: 'A' | 'B') => {
    resetRouteOverrides();
    if (slot === 'A') setSlotAItem(null);
    else setSlotBItem(null);
  };

  const handleInputModeChange = (mode: 'files' | 'paste') => {
    if (mode === 'paste') {
      resetRouteOverrides();
      setStagedItems([]);
    }
    setInputMode(mode);
  };

  const swapDualSlots = () => {
    setSlotAItem(slotBItem);
    setSlotBItem(slotAItem);
    setSlotAText(slotBText);
    setSlotBText(slotAText);
  };

  const canRun = useMemo(() => {
    if (running) return false;
    if (isDualSlot) {
      const hasA = Boolean(slotAItem || slotAText.length > 0);
      const hasB = Boolean(slotBItem || slotBText.length > 0);
      return hasA && hasB;
    }
    return (
      stagedItems.length >= tool.inputSlots.min ||
      (tool.supportsRawTextInput && rawPasteText.trim().length > 0)
    );
  }, [
    running,
    isDualSlot,
    slotAItem,
    slotAText,
    slotBItem,
    slotBText,
    stagedItems.length,
    tool.inputSlots.min,
    tool.supportsRawTextInput,
    rawPasteText,
  ]);

  const firstPdfBytes =
    tool.interactiveMode === 'pdf-pages' && stagedItems[0]?.detected.mime === 'application/pdf'
      ? stagedItems[0].bytes
      : undefined;

  const firstAudioBytes =
    tool.interactiveMode === 'audio-waveform' && stagedItems[0]?.detected.mime.startsWith('audio/')
      ? stagedItems[0].bytes
      : undefined;

  const firstVideoItem =
    tool.interactiveMode === 'video-timeline' && stagedItems[0]?.detected.mime.startsWith('video/')
      ? stagedItems[0]
      : undefined;

  return (
    <div className="space-y-6">
      <div
        className="flex flex-col gap-3 border-b pb-5 sm:flex-row sm:items-end sm:justify-between"
        style={{ borderColor: 'var(--border)' }}
      >
        <div className="space-y-1.5">
          <Link
            href="/"
            className="inline-flex items-center gap-1.5 text-xs font-medium transition-colors hover:underline"
            style={{ color: 'var(--ink-muted)' }}
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>All tools</span>
          </Link>
          <h1 className="font-display text-2xl font-semibold sm:text-3xl">{tool.name}</h1>
          <p className="text-sm" style={{ color: 'var(--ink-secondary)' }}>
            {tool.description}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span
            className="rounded border px-2 py-0.5 font-mono text-[11px] font-medium uppercase tracking-wide"
            style={{
              backgroundColor:
                resolveToolTier(tool) === 'core' ? 'var(--accent-soft)' : 'var(--bg-muted)',
              color: resolveToolTier(tool) === 'core' ? 'var(--accent)' : 'var(--ink-muted)',
              borderColor: 'var(--border)',
            }}
            data-testid="tool-tier-badge"
          >
            {resolveToolTier(tool) === 'core' ? 'Core' : 'Beta'}
          </span>
          <PrivacyBadge status={privacyStatus} />
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0 space-y-6">
          <ToolStagingZone
            tool={tool}
            isDualSlot={isDualSlot}
            stagedItems={stagedItems}
            rawPasteText={rawPasteText}
            inputMode={inputMode}
            slotAItem={slotAItem}
            slotBItem={slotBItem}
            slotAText={slotAText}
            slotBText={slotBText}
            onInputModeChange={handleInputModeChange}
            onRawPasteTextChange={setRawPasteText}
            onAddFiles={addFiles}
            onMoveItem={moveItem}
            onRemoveItem={removeItem}
            onAssignSlotFile={assignSlotFile}
            onClearSlotItem={clearSlotItem}
            onSetSlotText={(slot, text) => (slot === 'A' ? setSlotAText(text) : setSlotBText(text))}
            onSwapDualSlots={swapDualSlots}
          />

          {firstPdfBytes && (
            <PdfPagesStage pdfBytes={firstPdfBytes} onChange={handlePdfPagesChange} />
          )}

          {firstAudioBytes && (
            <AudioWaveformStage
              audioBytes={firstAudioBytes}
              startSec={Number(params.startSec ?? 0) || 0}
              endSec={Number(params.endSec ?? 0) || 0}
              onTrimChange={handleMediaTrimChange}
            />
          )}

          {firstVideoItem?.bytes && (
            <VideoTimelineStage
              videoBytes={firstVideoItem.bytes}
              videoMime={firstVideoItem.detected.mime}
              startSec={Number(params.startSec ?? 0) || 0}
              endSec={Number(params.endSec ?? 0) || 0}
              onTrimChange={handleMediaTrimChange}
            />
          )}

          {totalBytes > 0 && guardrailDecision.exceedsRecommendedLimit && (
            <div
              data-testid="guardrail-banner"
              aria-live="polite"
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border px-4 py-3 text-xs"
              style={{
                backgroundColor: 'var(--status-cloud-bg)',
                color: 'var(--status-cloud-ink)',
                borderColor: 'var(--border)',
              }}
            >
              <div className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{guardrailDecision.reason}</span>
              </div>
              {guardrailDecision.canOverrideLocally && (
                <button
                  type="button"
                  data-testid="force-local-override-btn"
                  aria-pressed={forceLocalOverride}
                  onClick={() => setForceLocalOverride((v) => !v)}
                  className="inline-flex min-h-[34px] items-center rounded-md border px-3 text-xs font-medium whitespace-nowrap"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border)',
                    color: 'var(--ink-primary)',
                  }}
                >
                  {forceLocalOverride ? 'Disable local override' : 'Force local override'}
                </button>
              )}
            </div>
          )}

          {running && progress && (
            <div
              aria-live="polite"
              className="space-y-2 rounded-lg border p-4"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border)',
              }}
            >
              <div className="flex items-center justify-between text-xs">
                <span style={{ color: 'var(--ink-secondary)' }}>
                  {progress.message || 'Processing locally...'}
                </span>
                <span className="font-mono tabular-nums" style={{ color: 'var(--ink-primary)' }}>
                  {progress.percent}%
                </span>
              </div>
              <div
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={progress.percent}
                aria-label={progress.message || 'Processing progress'}
                className="h-1.5 w-full overflow-hidden rounded-full"
                style={{ backgroundColor: 'var(--bg-muted)' }}
              >
                <div
                  className="h-full transition-all"
                  style={{
                    width: `${progress.percent}%`,
                    backgroundColor: 'var(--accent)',
                  }}
                />
              </div>
            </div>
          )}

          {errorMsg && (
            <div
              role="alert"
              className="rounded-lg border px-4 py-3 text-sm"
              style={{
                backgroundColor: 'var(--status-danger-bg)',
                color: 'var(--status-danger-ink)',
                borderColor: 'var(--border)',
              }}
            >
              {errorMsg}
            </div>
          )}

          {fallbackNotice && (
            <div
              data-testid="cloud-fallback-notice"
              aria-live="polite"
              className="rounded-lg border px-4 py-2.5 text-xs"
              style={{
                backgroundColor: 'var(--status-local-bg)',
                color: 'var(--status-local-ink)',
                borderColor: 'var(--border)',
              }}
            >
              {fallbackNotice}
            </div>
          )}

          <OutputRenderer
            outputs={outputs}
            durationMs={durationMs}
            toolId={tool.id}
            onSelectiveArchiveExtract={handleSelectiveArchiveExtract}
          />
        </div>

        <aside className="lg:sticky lg:top-20 lg:self-start">
          <div
            className="space-y-5 rounded-lg border p-5"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border)',
              boxShadow: 'var(--shadow-subtle)',
            }}
          >
            <div className="flex items-center justify-between border-b pb-3" style={{ borderColor: 'var(--border)' }}>
              <h2 className="font-display text-sm font-semibold">Parameters</h2>
              <span className="font-mono text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {executionRoute === 'cloud'
                  ? `cloud (${CLOUD_TOOL_QUEUES[tool.id] ?? 'queue'})`
                  : 'local wasm'}
              </span>
            </div>

            {tool.engineTarget === 'hybrid' && hasCloudBackend && (
              <div
                role="tablist"
                aria-label="Execution engine"
                className="flex items-center justify-between gap-2 rounded-md border p-1 text-xs"
                style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-muted)' }}
                data-testid="execution-route-toggle"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={executionRoute === 'local'}
                  onClick={() => {
                    setPreferCloudForHybrid(false);
                    if (guardrailDecision.exceedsRecommendedLimit && guardrailDecision.canOverrideLocally) {
                      setForceLocalOverride(true);
                    }
                  }}
                  className="min-h-[32px] flex-1 rounded px-2 font-medium transition-colors"
                  style={{
                    backgroundColor: executionRoute === 'local' ? 'var(--bg-surface)' : 'transparent',
                    color: executionRoute === 'local' ? 'var(--ink-primary)' : 'var(--ink-muted)',
                  }}
                >
                  Local Wasm
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={executionRoute === 'cloud'}
                  data-testid="switch-cloud-worker-btn"
                  onClick={() => {
                    setForceLocalOverride(false);
                    setPreferCloudForHybrid(true);
                  }}
                  className="min-h-[32px] flex-1 rounded px-2 font-medium transition-colors"
                  style={{
                    backgroundColor: executionRoute === 'cloud' ? 'var(--bg-surface)' : 'transparent',
                    color: executionRoute === 'cloud' ? 'var(--ink-primary)' : 'var(--ink-muted)',
                  }}
                >
                  Cloud Worker
                </button>
              </div>
            )}

            <ParameterPanel
              fields={tool.parameterSchema}
              values={params}
              onChange={handleParamChange}
            />

            <div className="pt-2">
              {running ? (
                <button
                  type="button"
                  onClick={() => void handleCancel()}
                  className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-md border px-4 text-sm font-medium whitespace-nowrap"
                  style={{
                    backgroundColor: 'var(--status-danger-bg)',
                    color: 'var(--status-danger-ink)',
                    borderColor: 'var(--border)',
                  }}
                >
                  <Square className="h-4 w-4" aria-hidden="true" />
                  <span>Cancel job</span>
                </button>
              ) : (
                <button
                  type="button"
                  disabled={!canRun}
                  onClick={() => void handleRun()}
                  className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-md px-4 text-sm font-medium whitespace-nowrap transition-opacity disabled:cursor-not-allowed disabled:opacity-45"
                  style={{
                    backgroundColor: 'var(--accent)',
                    color: 'var(--accent-ink)',
                  }}
                  data-testid="run-tool-button"
                >
                  <Play className="h-4 w-4" aria-hidden="true" />
                  <span>{tool.ctaLabel}</span>
                </button>
              )}
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
