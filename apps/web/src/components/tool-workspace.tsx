'use client';

import {
  buildDefaultParams,
  type ToolConfig,
  type WorkerInputPayload,
} from '@purna/core';
import { AlertTriangle, ArrowLeft, ArrowRight, Cloud, Download, Play, Square } from 'lucide-react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ParameterPanel } from '@/components/parameter-panel';
import { PrivacyBadge } from '@/components/privacy-badge';
import type { PdfPageOp } from '@/components/stages/pdf-pages-stage';
import { OutputRenderer } from '@/components/workspace/output-renderer';
import { ToolStagingZone } from '@/components/workspace/tool-staging-zone';
import { isLivePreviewSupported, useToolExecution } from '@/hooks/use-tool-execution';
import {
  fileToStagedItem,
  rawTextToStagedItem,
  usePipeStore,
  type StagedInputItem,
} from '@/lib/pipe-store';
import { setLocalOnly } from '@/lib/processing-mode';
import { createSampleFile, type SampleFileKind } from '@/lib/sample-files';
import { formatMimeChip, handleTabListKeyDown } from '@/lib/ui-a11y';
import { downloadArtifact } from '@/lib/worker-client';

const LOCAL_ALTERNATIVE_BY_TOOL: Record<string, { id: string; label: string }> = {
  'pro-image-raw-psd': { id: 'image-convert', label: 'Bulk Image Converter (JPG, PNG, WebP, AVIF)' },
  'archive-pro-7z': { id: 'archive-create', label: 'Create ZIP Archive' },
  'pdf-security-pro': { id: 'pdf-compress', label: 'Compress & Optimize PDF' },
};

const PdfDocumentsStage = dynamic(
  () => import('@/components/stages/pdf-documents-stage').then((m) => m.PdfDocumentsStage),
  { ssr: false },
);

const SourceMediaStage = dynamic(
  () => import('@/components/stages/source-media-stage').then((m) => m.SourceMediaStage),
  { ssr: false },
);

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
  const { peekStagedForTool, clearStagedForTool, recordCompletedStep, recordRecentTool } = usePipeStore();

  useEffect(() => {
    recordRecentTool(tool.id);
  }, [tool.id, recordRecentTool]);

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
  const [livePreviewEnabled, setLivePreviewEnabled] = useState(true);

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
    previewUpdating,
    completedSignature,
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
    isBlockedByLocalOnly,
    privacyStatus,
    handleRun,
    runPreview,
    clearOutputs,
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
    async (files: FileList | File[] | null) => {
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

  const handleLoadSample = useCallback(
    async (kind: SampleFileKind) => {
      try {
        const sample = await createSampleFile(kind);
        await addFiles([sample]);
      } catch (err) {
        setErrorMsg((err as Error).message || 'Could not create sample file.');
      }
    },
    [addFiles, setErrorMsg],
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
    if (running || isBlockedByLocalOnly) return false;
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
    isBlockedByLocalOnly,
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

  const runBlockedReason = useMemo(() => {
    if (running || canRun) return null;
    if (isBlockedByLocalOnly) {
      return 'Turn off Local only above to run this cloud tool.';
    }
    if (isDualSlot) {
      const hasA = Boolean(slotAItem || slotAText.length > 0);
      const hasB = Boolean(slotBItem || slotBText.length > 0);
      if (!hasA && !hasB) return 'Add files or paste text into both inputs to compare.';
      return !hasA ? 'Add or paste the first input to compare.' : 'Add or paste the second input to compare.';
    }
    if (tool.inputSlots.min > 1) {
      return `Add at least ${tool.inputSlots.min} files (${stagedItems.length} of ${tool.inputSlots.min} added).`;
    }
    return tool.supportsRawTextInput
      ? 'Drop a file or paste input text to continue.'
      : 'Drop or browse a file to continue.';
  }, [
    running,
    canRun,
    isBlockedByLocalOnly,
    isDualSlot,
    slotAItem,
    slotAText,
    slotBItem,
    slotBText,
    tool.inputSlots.min,
    tool.supportsRawTextInput,
    stagedItems.length,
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

  const standardMediaPreviewItem =
    tool.interactiveMode === 'standard' &&
    stagedItems.length === 1 &&
    stagedItems[0]?.bytes &&
    outputs.length === 0 &&
    (stagedItems[0].detected.mime.startsWith('audio/') || stagedItems[0].detected.mime.startsWith('video/'))
      ? stagedItems[0]
      : undefined;

  const autoPreviewSupported = isLivePreviewSupported(tool, executionRoute, totalBytes, params);
  const showsLivePreviewToggle = isLivePreviewSupported(tool, 'local', 1024, params);

  const currentSignature = useMemo(
    () =>
      JSON.stringify({
        isDualSlot,
        a: slotAItem?.id ?? null,
        b: slotBItem?.id ?? null,
        ta: slotAText,
        tb: slotBText,
        ids: stagedItems.map((item) => item.id),
        paste: rawPasteText,
        params,
      }),
    [isDualSlot, slotAItem?.id, slotBItem?.id, slotAText, slotBText, stagedItems, rawPasteText, params],
  );

  useEffect(() => {
    if (!canRun) {
      if (totalBytes === 0 && stagedItems.length === 0 && !rawPasteText && !slotAText && !slotBText) {
        clearOutputs();
      }
      return;
    }
    if (!livePreviewEnabled || !autoPreviewSupported) return;
    if (completedSignature === currentSignature) return;

    const timer = window.setTimeout(() => {
      void runPreview(currentSignature);
    }, 320);

    return () => window.clearTimeout(timer);
  }, [
    canRun,
    totalBytes,
    stagedItems.length,
    rawPasteText,
    slotAText,
    slotBText,
    livePreviewEnabled,
    autoPreviewSupported,
    completedSignature,
    currentSignature,
    runPreview,
    clearOutputs,
  ]);

  const hasFreshOutput = outputs.length > 0 && completedSignature === currentSignature;

  const primaryExportChip = outputs.length === 1 ? formatMimeChip(outputs[0]!.mime) : '';
  const primaryCtaLabel = hasFreshOutput
    ? outputs.length === 1
      ? primaryExportChip
        ? `Export ${primaryExportChip}`
        : 'Export file'
      : `Export all (${outputs.length})`
    : tool.ctaLabel;
  const primaryCtaTitle = hasFreshOutput && outputs.length === 1 ? `Export ${outputs[0]!.filename}` : undefined;

  const handlePrimaryAction = () => {
    if (hasFreshOutput) {
      recordCompletedStep(tool.id, tool.name, params);
      for (const out of outputs) {
        downloadArtifact(out);
      }
      return;
    }
    void handleRun(currentSignature);
  };

  return (
    <div className="space-y-6 pb-24 md:pb-0">
      <div
        className="flex flex-col gap-3 border-b pb-5 sm:flex-row sm:items-end sm:justify-between"
        style={{ borderColor: 'var(--border)' }}
      >
        <div className="space-y-1.5">
          <Link
            href="/"
            className="inline-flex min-h-[36px] items-center gap-1.5 py-1 text-xs font-medium transition-colors hover:underline"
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
          <PrivacyBadge status={privacyStatus} />
        </div>
      </div>

      {isBlockedByLocalOnly && (
        <div
          role="status"
          data-testid="local-only-cloud-callout"
          className="purna-fade-up flex flex-col gap-3 rounded-2xl border p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5"
          style={{
            backgroundColor: 'var(--status-cloud-bg)',
            borderColor: 'var(--border)',
            color: 'var(--status-cloud-ink)',
          }}
        >
          <div className="space-y-1 text-xs sm:text-sm">
            <p className="flex items-center gap-2 font-semibold">
              <Cloud className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>This tool uses encrypted cloud processing</span>
            </p>
            <p className="text-xs leading-relaxed opacity-90">
              Your header switch is set to <strong>Local only</strong>, so Purna will not upload any
              files. Allow cloud processing (files auto-delete within 60 minutes) or switch to an
              on-device tool.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setLocalOnly(false)}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-full border px-4 text-xs font-semibold transition-colors"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border)',
                color: 'var(--ink-primary)',
              }}
            >
              Allow cloud for now
            </button>
            {LOCAL_ALTERNATIVE_BY_TOOL[tool.id] && (
              <Link
                href={`/tools/${LOCAL_ALTERNATIVE_BY_TOOL[tool.id]!.id}`}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-full px-3 text-xs font-medium underline underline-offset-4"
              >
                <span>{LOCAL_ALTERNATIVE_BY_TOOL[tool.id]!.label}</span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
            )}
          </div>
        </div>
      )}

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
            onLoadSample={isBlockedByLocalOnly ? undefined : handleLoadSample}
            onMoveItem={moveItem}
            onRemoveItem={removeItem}
            onAssignSlotFile={assignSlotFile}
            onClearSlotItem={clearSlotItem}
            onSetSlotText={(slot, text) => (slot === 'A' ? setSlotAText(text) : setSlotBText(text))}
            onSwapDualSlots={swapDualSlots}
          />

          {tool.id === 'pdf-merge' && stagedItems.length > 0 && (
            <PdfDocumentsStage
              items={stagedItems}
              onMoveItem={moveItem}
              onRemoveItem={removeItem}
            />
          )}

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

          {standardMediaPreviewItem?.bytes && (
            <SourceMediaStage
              name={standardMediaPreviewItem.name}
              mime={standardMediaPreviewItem.detected.mime}
              bytes={standardMediaPreviewItem.bytes}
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
                  className="inline-flex min-h-[40px] items-center rounded-md border px-3 text-xs font-medium whitespace-nowrap sm:min-h-[34px]"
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
                className="h-2 w-full overflow-hidden rounded-full"
                style={{ backgroundColor: 'var(--bg-muted)' }}
              >
                <div
                  className="purna-shimmer-bar h-full transition-all"
                  style={{ width: `${Math.max(8, progress.percent)}%` }}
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

          {previewUpdating && outputs.length === 0 && (
            <div
              className="rounded-lg border px-4 py-4 text-xs"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border)',
                color: 'var(--ink-muted)',
              }}
            >
              Generating live preview...
            </div>
          )}

          <OutputRenderer
            outputs={outputs}
            durationMs={durationMs}
            toolId={tool.id}
            previewUpdating={previewUpdating}
            onSelectiveArchiveExtract={handleSelectiveArchiveExtract}
          />
        </div>

        <aside className="lg:sticky lg:top-20 lg:self-start">
          <div
            className="purna-card space-y-5 p-5"
          >
            <div className="flex items-center justify-between gap-2 border-b pb-3" style={{ borderColor: 'var(--border)' }}>
              <h2 className="font-display text-sm font-semibold">Options</h2>
              {showsLivePreviewToggle ? (
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs" style={{ color: 'var(--ink-secondary)' }}>
                  <input
                    type="checkbox"
                    checked={livePreviewEnabled}
                    onChange={(e) => setLivePreviewEnabled(e.target.checked)}
                    className="h-3.5 w-3.5 rounded accent-[var(--accent)]"
                  />
                  <span>Auto-preview</span>
                </label>
              ) : (
                <span className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                  {executionRoute === 'cloud' ? 'Cloud' : 'On device'}
                </span>
              )}
            </div>

            {tool.engineTarget === 'hybrid' && hasCloudBackend && (
              <div
                role="tablist"
                aria-label="Processing mode"
                onKeyDown={handleTabListKeyDown}
                className="flex items-center justify-between gap-2 rounded-md border p-1 text-xs"
                style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-muted)' }}
                data-testid="execution-route-toggle"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={executionRoute === 'local'}
                  tabIndex={executionRoute === 'local' ? 0 : -1}
                  onClick={() => {
                    setPreferCloudForHybrid(false);
                    if (guardrailDecision.exceedsRecommendedLimit && guardrailDecision.canOverrideLocally) {
                      setForceLocalOverride(true);
                    }
                  }}
                  className="min-h-[40px] flex-1 rounded px-2 font-medium transition-colors sm:min-h-[34px]"
                  style={{
                    backgroundColor: executionRoute === 'local' ? 'var(--bg-surface)' : 'transparent',
                    color: executionRoute === 'local' ? 'var(--ink-primary)' : 'var(--ink-muted)',
                  }}
                >
                  On device
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={executionRoute === 'cloud'}
                  tabIndex={executionRoute === 'cloud' ? 0 : -1}
                  data-testid="switch-cloud-worker-btn"
                  onClick={() => {
                    setForceLocalOverride(false);
                    setPreferCloudForHybrid(true);
                  }}
                  className="min-h-[40px] flex-1 rounded px-2 font-medium transition-colors sm:min-h-[34px]"
                  style={{
                    backgroundColor: executionRoute === 'cloud' ? 'var(--bg-surface)' : 'transparent',
                    color: executionRoute === 'cloud' ? 'var(--ink-primary)' : 'var(--ink-muted)',
                  }}
                >
                  Cloud
                </button>
              </div>
            )}

            <ParameterPanel
              fields={tool.parameterSchema}
              values={params}
              onChange={handleParamChange}
            />

            <div className="hidden pt-2 md:block">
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
                  <span>Cancel</span>
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    disabled={!canRun}
                    onClick={handlePrimaryAction}
                    title={primaryCtaTitle}
                    className="btn-primary inline-flex min-h-[46px] w-full min-w-0 max-w-full items-center justify-center gap-2 overflow-hidden rounded-xl px-4 text-sm font-semibold"
                    data-testid="run-tool-button"
                  >
                    {hasFreshOutput ? (
                      <Download className="h-4 w-4 shrink-0" aria-hidden="true" />
                    ) : (
                      <Play className="h-4 w-4 shrink-0" aria-hidden="true" />
                    )}
                    <span className="truncate">{primaryCtaLabel}</span>
                  </button>
                  {runBlockedReason && (
                    <p className="mt-2 text-center text-xs" style={{ color: 'var(--ink-muted)' }}>
                      {runBlockedReason}
                    </p>
                  )}
                </>
              )}
            </div>
          </div>
        </aside>
      </div>

      {/* Sticky single-hand action bar on phone viewports */}
      <div
        className="fixed inset-x-0 bottom-0 z-20 border-t px-4 py-3 backdrop-blur-sm md:hidden"
        style={{
          backgroundColor: 'color-mix(in srgb, var(--bg-canvas) 94%, transparent)',
          borderColor: 'var(--border)',
        }}
      >
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="truncate text-xs font-medium" style={{ color: 'var(--ink-primary)' }}>
              {running
                ? progress?.message || 'Processing...'
                : previewUpdating
                  ? 'Updating live preview...'
                  : hasFreshOutput
                    ? 'Live preview ready to export'
                    : runBlockedReason || `${stagedItems.length || (isDualSlot ? 2 : 1)} ready`}
            </p>
          </div>
          {running ? (
            <button
              type="button"
              onClick={() => void handleCancel()}
              className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-2 rounded-md border px-4 text-xs font-medium whitespace-nowrap"
              style={{
                backgroundColor: 'var(--status-danger-bg)',
                color: 'var(--status-danger-ink)',
                borderColor: 'var(--border)',
              }}
            >
              <Square className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Cancel</span>
            </button>
          ) : (
            <button
              type="button"
              disabled={!canRun}
              onClick={handlePrimaryAction}
              title={primaryCtaTitle}
              className="btn-primary inline-flex min-h-[44px] max-w-[180px] min-w-0 shrink-0 items-center justify-center gap-2 overflow-hidden rounded-md px-4 text-xs font-medium"
              data-testid="mobile-run-tool-button"
            >
              {hasFreshOutput ? (
                <Download className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              ) : (
                <Play className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              )}
              <span className="truncate">{primaryCtaLabel}</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
