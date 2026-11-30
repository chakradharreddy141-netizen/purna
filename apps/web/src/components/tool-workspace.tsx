'use client';

import {
  buildDefaultParams,
  CLOUD_TOOL_QUEUES,
  detectDeviceTelemetry,
  evaluateLocalGuardrail,
  resolvePrivacyStatus,
  resolveToolTier,
  type DeviceTelemetry,
  type ToolConfig,
  type WorkerInputPayload,
  type WorkerOutputArtifact,
  type WorkerProgressEvent,
} from '@purna/core';
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowLeftRight,
  ArrowUp,
  Download,
  FileText,
  Play,
  Square,
  Trash2,
  Upload,
} from 'lucide-react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { ChainingBar } from '@/components/chaining-bar';
import { ArchivePreview } from '@/components/outputs/archive-preview';
import { CodePreview } from '@/components/outputs/code-preview';
import { DiffPreview } from '@/components/outputs/diff-preview';
import { FilePreview } from '@/components/outputs/file-preview';
import { HashPreview } from '@/components/outputs/hash-preview';
import { ImageComparePreview } from '@/components/outputs/image-compare-preview';
import { MediaPreview } from '@/components/outputs/media-preview';
import { PdfPreview } from '@/components/outputs/pdf-preview';
import { TablePreview } from '@/components/outputs/table-preview';
import { ParameterPanel } from '@/components/parameter-panel';
import { PrivacyBadge } from '@/components/privacy-badge';
import type { PdfPageOp } from '@/components/stages/pdf-pages-stage';
import {
  fileToStagedItem,
  rawTextToStagedItem,
  usePipeStore,
  type StagedInputItem,
} from '@/lib/pipe-store';
import { cancelCloudToolJob } from '@/lib/cloud-client';
import { runCloudJobWithFallback } from '@/lib/cloud-fallback';
import {
  cancelLocalToolJob,
  downloadArtifact,
  formatBytes,
  runLocalToolJob,
} from '@/lib/worker-client';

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
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<WorkerProgressEvent | null>(null);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [outputs, setOutputs] = useState<WorkerOutputArtifact[]>([]);
  const [durationMs, setDurationMs] = useState<number | null>(null);
  const [forceLocalOverride, setForceLocalOverride] = useState(false);
  const [preferCloudForHybrid, setPreferCloudForHybrid] = useState(false);
  const [fallbackNotice, setFallbackNotice] = useState<string | null>(null);
  const [telemetry, setTelemetry] = useState<DeviceTelemetry>({
    isMobile: false,
    deviceMemoryGB: 8,
    hardwareConcurrency: 4,
    crossOriginIsolated: false,
  });
  const cloudAbortRef = useRef<AbortController | null>(null);
  const remoteJobIdRef = useRef<string | null>(null);

  useEffect(() => {
    const syncTelemetry = () => setTelemetry(detectDeviceTelemetry());
    syncTelemetry();
    window.addEventListener('resize', syncTelemetry);
    return () => window.removeEventListener('resize', syncTelemetry);
  }, []);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const slotAInputRef = useRef<HTMLInputElement | null>(null);
  const slotBInputRef = useRef<HTMLInputElement | null>(null);

  const totalBytes = useMemo(() => {
    if (isDualSlot) {
      return (
        (slotAItem?.size ?? new TextEncoder().encode(slotAText).byteLength) +
        (slotBItem?.size ?? new TextEncoder().encode(slotBText).byteLength)
      );
    }
    if (inputMode === 'paste' && stagedItems.length === 0) {
      return new TextEncoder().encode(rawPasteText).byteLength;
    }
    return stagedItems.reduce((sum, item) => sum + item.size, 0);
  }, [isDualSlot, slotAItem, slotBItem, slotAText, slotBText, inputMode, stagedItems, rawPasteText]);

  const guardrailDecision = useMemo(
    () => evaluateLocalGuardrail(tool, totalBytes, forceLocalOverride, telemetry),
    [tool, totalBytes, forceLocalOverride, telemetry],
  );

  const hasCloudBackend = Boolean(CLOUD_TOOL_QUEUES[tool.id]);
  const executionRoute: 'local' | 'cloud' = useMemo(() => {
    if (tool.engineTarget === 'cloud-queue') return 'cloud';
    if (tool.engineTarget === 'hybrid' && hasCloudBackend) {
      if (guardrailDecision.recommendedMode === 'cloud-recommended') return 'cloud';
      if (guardrailDecision.recommendedMode === 'override-available' && !forceLocalOverride) {
        return 'cloud';
      }
      if (preferCloudForHybrid) return 'cloud';
    }
    return 'local';
  }, [tool.engineTarget, hasCloudBackend, guardrailDecision.recommendedMode, forceLocalOverride, preferCloudForHybrid]);

  const privacyStatus = useMemo(() => {
    if (executionRoute === 'cloud') {
      return {
        mode: 'cloud' as const,
        label: 'Encrypted cloud conversion (auto-deleted in 60m)',
      };
    }
    if (forceLocalOverride && guardrailDecision.canOverrideLocally) {
      return {
        mode: 'local' as const,
        label: 'Processed locally on your device (override active)',
      };
    }
    return resolvePrivacyStatus(tool, totalBytes, telemetry.isMobile);
  }, [executionRoute, forceLocalOverride, guardrailDecision.canOverrideLocally, tool, totalBytes, telemetry.isMobile]);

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
      const converted = await Promise.all(
        Array.from(files).map((f) => fileToStagedItem(f, 'upload')),
      );
      setInputMode('files');
      setErrorMsg(null);
      setStagedItems((prev) => {
        if (tool.inputSlots.max === 1) return [converted[0]!];
        return [...prev, ...converted].slice(0, tool.inputSlots.max);
      });
    },
    [tool.inputSlots.max],
  );

  const handleDropSingleOrMulti = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    void addFiles(event.dataTransfer.files);
  };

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

  const assignSlotFile = async (slot: 'A' | 'B', files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    const item = await fileToStagedItem(file, 'upload');
    setErrorMsg(null);
    if (slot === 'A') setSlotAItem(item);
    else setSlotBItem(item);
  };

  const swapDualSlots = () => {
    setSlotAItem(slotBItem);
    setSlotBItem(slotAItem);
    setSlotAText(slotBText);
    setSlotBText(slotAText);
  };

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

      return list.map((item) => ({
        id: item.id,
        name: item.name,
        mime: item.detected.mime,
        bytes: item.bytes,
        rawText: item.rawText,
      }));
    }

    if (stagedItems.length > 0) {
      return stagedItems.map((item) => ({
        id: item.id,
        name: item.name,
        mime: item.detected.mime,
        bytes: item.bytes,
        rawText: item.rawText,
      }));
    }

    if (tool.supportsRawTextInput && rawPasteText.trim().length > 0) {
      const item = rawTextToStagedItem(rawPasteText, 'pasted-input.txt', 'paste');
      return [
        {
          id: item.id,
          name: item.name,
          mime: item.detected.mime,
          bytes: item.bytes,
          rawText: item.rawText,
        },
      ];
    }

    return [];
  }, [isDualSlot, slotAItem, slotAText, slotBItem, slotBText, stagedItems, tool.supportsRawTextInput, rawPasteText]);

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

  const handleRun = async () => {
    const workerInputs = buildWorkerInputs();
    if (workerInputs.length < tool.inputSlots.min) {
      setErrorMsg(`Please provide at least ${tool.inputSlots.min} input(s) before running.`);
      return;
    }

    const jobId = `job-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setActiveJobId(jobId);
    setRunning(true);
    setErrorMsg(null);
    setFallbackNotice(null);
    setProgress({
      jobId,
      stage: 'reading',
      percent: 5,
      message: executionRoute === 'cloud' ? 'Connecting to encrypted cloud queue' : 'Preparing local worker',
    });

    try {
      if (executionRoute === 'cloud') {
        const controller = new AbortController();
        cloudAbortRef.current = controller;
        remoteJobIdRef.current = null;
        const result = await runCloudJobWithFallback(
          {
            jobId,
            toolId: tool.id,
            inputs: workerInputs,
            params,
          },
          (evt) => setProgress(evt),
          (rid) => {
            remoteJobIdRef.current = rid;
          },
          controller.signal,
        );
        if (result.fallbackNotice) {
          setFallbackNotice(result.fallbackNotice);
        }
        setOutputs(result.outputs);
        setDurationMs(result.durationMs);
        recordCompletedStep(tool.id, tool.name, params);
      } else {
        const result = await runLocalToolJob(
          tool.domain,
          {
            jobId,
            toolId: tool.id,
            inputs: workerInputs,
            params,
          },
          (evt) => setProgress(evt),
        );
        setOutputs(result.outputs);
        setDurationMs(result.durationMs);
        recordCompletedStep(tool.id, tool.name, params);
      }
    } catch (error) {
      setErrorMsg((error as Error).message || 'Processing failed.');
    } finally {
      cloudAbortRef.current = null;
      remoteJobIdRef.current = null;
      setRunning(false);
      setActiveJobId(null);
      setProgress(null);
    }
  };

  const handleCancel = async () => {
    if (!activeJobId) return;
    if (cloudAbortRef.current) {
      cloudAbortRef.current.abort();
      if (remoteJobIdRef.current) {
        await cancelCloudToolJob(remoteJobIdRef.current);
      }
    } else {
      await cancelLocalToolJob(tool.domain, activeJobId);
    }
    setRunning(false);
    setActiveJobId(null);
    setProgress(null);
  };

  const handleSelectiveArchiveExtract = useCallback(
    async (entryPath: string) => {
      const workerInputs = buildWorkerInputs();
      if (workerInputs.length === 0) return;
      const jobId = `extract-${Date.now()}`;
      const res = await runLocalToolJob('archives', {
        jobId,
        toolId: 'archive-extract',
        inputs: workerInputs,
        params: { filterPattern: entryPath },
      });
      const first = res.outputs[0];
      if (first) {
        downloadArtifact(first);
      }
    },
    [buildWorkerInputs],
  );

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
      {/* Header */}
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
            <ArrowLeft className="h-3.5 w-3.5" />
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

      {/* Main Responsive Workspace Grid */}
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0 space-y-6">
          {isDualSlot ? (
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-sm font-semibold">Inputs to compare</h2>
                <button
                  type="button"
                  onClick={swapDualSlots}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium whitespace-nowrap transition-colors hover:bg-[var(--bg-muted)]"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border)',
                    color: 'var(--ink-secondary)',
                  }}
                >
                  <ArrowLeftRight className="h-3.5 w-3.5" />
                  <span>Swap A / B</span>
                </button>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                {(['A', 'B'] as const).map((slot) => {
                  const item = slot === 'A' ? slotAItem : slotBItem;
                  const text = slot === 'A' ? slotAText : slotBText;
                  const setText = slot === 'A' ? setSlotAText : setSlotBText;
                  const clearItem = () => (slot === 'A' ? setSlotAItem(null) : setSlotBItem(null));
                  const label = tool.inputSlots.labels?.[slot === 'A' ? 0 : 1] ?? `Input ${slot}`;
                  const ref = slot === 'A' ? slotAInputRef : slotBInputRef;

                  return (
                    <div
                      key={slot}
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={(e) => {
                        e.preventDefault();
                        void assignSlotFile(slot, e.dataTransfer.files);
                      }}
                      className="flex flex-col gap-3 rounded-lg border p-4"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--border)',
                      }}
                    >
                      <input
                        ref={ref}
                        type="file"
                        className="sr-only"
                        aria-label={`Choose file for ${label}`}
                        onChange={(e) => {
                          void assignSlotFile(slot, e.target.files);
                          e.target.value = '';
                        }}
                      />

                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold" style={{ color: 'var(--ink-primary)' }}>
                          {label}
                        </span>
                        <button
                          type="button"
                          onClick={() => ref.current?.click()}
                          className="inline-flex min-h-[34px] items-center gap-1.5 rounded border px-2.5 text-xs font-medium whitespace-nowrap hover:bg-[var(--bg-muted)]"
                          style={{
                            borderColor: 'var(--border)',
                            color: 'var(--ink-secondary)',
                          }}
                        >
                          <Upload className="h-3.5 w-3.5" />
                          <span>Choose file</span>
                        </button>
                      </div>

                      {item ? (
                        <div
                          className="flex items-center justify-between gap-2 rounded-md border px-3 py-2.5"
                          style={{
                            backgroundColor: 'var(--bg-muted)',
                            borderColor: 'var(--border)',
                          }}
                        >
                          <div className="min-w-0 space-y-1">
                            <p className="truncate text-xs font-medium" style={{ color: 'var(--ink-primary)' }}>
                              {item.name}
                            </p>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-mono text-[11px]" style={{ color: 'var(--ink-secondary)' }}>
                                {item.detected.mime}
                              </span>
                              <span className="font-mono text-[11px] tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                                · {formatBytes(item.size)}
                              </span>
                              {item.sourceLabel === 'piped' && (
                                <span
                                  className="rounded px-1.5 py-0.5 font-mono text-[10px]"
                                  style={{
                                    backgroundColor: 'var(--accent-soft)',
                                    color: 'var(--accent)',
                                  }}
                                >
                                  piped
                                </span>
                              )}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={clearItem}
                            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded hover:bg-[var(--bg-surface)]"
                            style={{ color: 'var(--ink-muted)' }}
                            aria-label={`Clear ${label}`}
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      ) : (
                        <textarea
                          value={text}
                          onChange={(e) => setText(e.target.value)}
                          rows={6}
                          placeholder={`Paste ${label.toLowerCase()} text or drop a file here...`}
                          className="w-full rounded-md border p-3 font-mono text-xs leading-relaxed"
                          style={{
                            backgroundColor: 'var(--bg-canvas)',
                            borderColor: 'var(--border)',
                            color: 'var(--ink-primary)',
                          }}
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          ) : (
            <section
              onDragOver={(e) => e.preventDefault()}
              onDrop={handleDropSingleOrMulti}
              className="rounded-lg border p-4 sm:p-5 space-y-4"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border)',
              }}
            >
              <input
                ref={fileInputRef}
                type="file"
                multiple={tool.inputSlots.max > 1}
                className="sr-only"
                aria-label="Upload input file"
                onChange={(e) => {
                  void addFiles(e.target.files);
                  e.target.value = '';
                }}
              />

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div
                  className="flex items-center gap-1 rounded-md border p-0.5"
                  style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-muted)' }}
                >
                  <button
                    type="button"
                    onClick={() => setInputMode('files')}
                    className="min-h-[34px] rounded px-3 text-xs font-medium whitespace-nowrap transition-colors"
                    style={{
                      backgroundColor: inputMode === 'files' ? 'var(--bg-surface)' : 'transparent',
                      color: inputMode === 'files' ? 'var(--ink-primary)' : 'var(--ink-muted)',
                    }}
                  >
                    Upload file{tool.inputSlots.max > 1 ? 's' : ''}
                  </button>
                  {tool.supportsRawTextInput && (
                    <button
                      type="button"
                      onClick={() => {
                        setStagedItems([]);
                        setInputMode('paste');
                      }}
                      className="min-h-[34px] rounded px-3 text-xs font-medium whitespace-nowrap transition-colors"
                      style={{
                        backgroundColor: inputMode === 'paste' ? 'var(--bg-surface)' : 'transparent',
                        color: inputMode === 'paste' ? 'var(--ink-primary)' : 'var(--ink-muted)',
                      }}
                    >
                      Paste text
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-md border px-3 text-xs font-medium whitespace-nowrap hover:bg-[var(--bg-muted)]"
                  style={{
                    borderColor: 'var(--border)',
                    color: 'var(--ink-primary)',
                  }}
                >
                  <Upload className="h-3.5 w-3.5" />
                  <span>
                    {stagedItems.length > 0 && tool.inputSlots.max > 1 ? 'Add files' : 'Browse file'}
                  </span>
                </button>
              </div>

              {inputMode === 'paste' && stagedItems.length === 0 ? (
                <textarea
                  value={rawPasteText}
                  onChange={(e) => setRawPasteText(e.target.value)}
                  rows={8}
                  placeholder="Paste text, CSV, JSON, YAML, XML, SVG, or Markdown here..."
                  className="w-full rounded-md border p-3 font-mono text-xs leading-relaxed"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    borderColor: 'var(--border)',
                    color: 'var(--ink-primary)',
                  }}
                />
              ) : stagedItems.length === 0 ? (
                <div
                  onClick={() => fileInputRef.current?.click()}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') fileInputRef.current?.click();
                  }}
                  className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-md border border-dashed px-4 py-10 text-center transition-colors hover:border-[var(--accent)]"
                  style={{
                    borderColor: 'var(--border-strong)',
                    backgroundColor: 'var(--bg-canvas)',
                  }}
                >
                  <FileText className="h-5 w-5" style={{ color: 'var(--ink-muted)' }} />
                  <p className="text-sm font-medium" style={{ color: 'var(--ink-primary)' }}>
                    Drop {tool.inputSlots.max > 1 ? `up to ${tool.inputSlots.max} files` : 'a file'} here or click to browse
                  </p>
                  <p className="font-mono text-xs" style={{ color: 'var(--ink-muted)' }}>
                    Accepted: {tool.acceptedInputs.join(', ')}
                  </p>
                </div>
              ) : (
                <div className="space-y-2" data-testid="staging-grid">
                  {stagedItems.map((item, idx) => (
                    <div
                      key={item.id}
                      className="flex items-center justify-between gap-3 rounded-md border px-3.5 py-2.5"
                      style={{
                        backgroundColor: 'var(--bg-muted)',
                        borderColor: 'var(--border)',
                      }}
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="truncate text-sm font-medium" style={{ color: 'var(--ink-primary)' }}>
                            {item.name}
                          </span>
                          <span
                            className="rounded px-1.5 py-0.5 font-mono text-[11px]"
                            style={{
                              backgroundColor: 'var(--bg-surface)',
                              color: 'var(--ink-secondary)',
                            }}
                          >
                            {item.detected.mime}
                          </span>
                          <span className="font-mono text-xs tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                            {formatBytes(item.size)}
                          </span>
                          {item.sourceLabel === 'piped' && (
                            <span
                              className="rounded px-1.5 py-0.5 font-mono text-[10px]"
                              style={{
                                backgroundColor: 'var(--accent-soft)',
                                color: 'var(--accent)',
                              }}
                            >
                              piped in memory
                            </span>
                          )}
                        </div>

                        {item.detected.extensionMismatch && (
                          <p
                            className="inline-flex items-center gap-1 text-xs"
                            style={{ color: 'var(--status-cloud-ink)' }}
                          >
                            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                            <span>
                              Extension mismatch: declared .{item.detected.declaredExtension}, detected .{item.detected.extension}
                            </span>
                          </p>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-1">
                        {stagedItems.length > 1 && (
                          <>
                            <button
                              type="button"
                              onClick={() => moveItem(idx, -1)}
                              disabled={idx === 0}
                              className="inline-flex h-8 w-8 items-center justify-center rounded border disabled:opacity-30"
                              style={{
                                backgroundColor: 'var(--bg-surface)',
                                borderColor: 'var(--border)',
                                color: 'var(--ink-secondary)',
                              }}
                              aria-label={`Move ${item.name} up`}
                            >
                              <ArrowUp className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => moveItem(idx, 1)}
                              disabled={idx === stagedItems.length - 1}
                              className="inline-flex h-8 w-8 items-center justify-center rounded border disabled:opacity-30"
                              style={{
                                backgroundColor: 'var(--bg-surface)',
                                borderColor: 'var(--border)',
                                color: 'var(--ink-secondary)',
                              }}
                              aria-label={`Move ${item.name} down`}
                            >
                              <ArrowDown className="h-3.5 w-3.5" />
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          onClick={() => setStagedItems((prev) => prev.filter((x) => x.id !== item.id))}
                          className="inline-flex h-8 w-8 items-center justify-center rounded hover:bg-[var(--bg-surface)]"
                          style={{ color: 'var(--ink-muted)' }}
                          aria-label={`Remove ${item.name}`}
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}

          {/* Visual PDF Page Thumbnail Grid when tool.interactiveMode === 'pdf-pages' */}
          {firstPdfBytes && (
            <PdfPagesStage pdfBytes={firstPdfBytes} onChange={handlePdfPagesChange} />
          )}

          {/* Interactive Web Audio Waveform Stage */}
          {firstAudioBytes && (
            <AudioWaveformStage
              audioBytes={firstAudioBytes}
              startSec={Number(params.startSec ?? 0) || 0}
              endSec={Number(params.endSec ?? 0) || 0}
              onTrimChange={handleMediaTrimChange}
            />
          )}

          {/* Interactive Video Timeline Scrubber Stage */}
          {firstVideoItem?.bytes && (
            <VideoTimelineStage
              videoBytes={firstVideoItem.bytes}
              videoMime={firstVideoItem.detected.mime}
              startSec={Number(params.startSec ?? 0) || 0}
              endSec={Number(params.endSec ?? 0) || 0}
              onTrimChange={handleMediaTrimChange}
            />
          )}

          {/* Device RAM / File-Size Guardrail Banner */}
          {totalBytes > 0 && guardrailDecision.exceedsRecommendedLimit && (
            <div
              data-testid="guardrail-banner"
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border px-4 py-3 text-xs"
              style={{
                backgroundColor: 'var(--status-cloud-bg)',
                color: 'var(--status-cloud-ink)',
                borderColor: 'var(--border)',
              }}
            >
              <div className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{guardrailDecision.reason}</span>
              </div>
              {guardrailDecision.canOverrideLocally && (
                <button
                  type="button"
                  data-testid="force-local-override-btn"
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

          {/* Worker Progress & Error Banner */}
          {running && progress && (
            <div
              className="rounded-lg border p-4 space-y-2"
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
              <div className="h-1.5 w-full overflow-hidden rounded-full" style={{ backgroundColor: 'var(--bg-muted)' }}>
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

          {/* State 4: Output & Pipe Output To... Chaining Bar */}
          {outputs.length > 0 && (
            <section className="space-y-6" data-testid="workspace-output">
              {outputs.map((artifact) => (
                <div key={artifact.id} className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                      <h2 className="font-display text-base font-semibold">Output</h2>
                      <span
                        className="rounded px-2 py-0.5 font-mono text-xs"
                        style={{
                          backgroundColor: 'var(--bg-muted)',
                          color: 'var(--ink-secondary)',
                        }}
                      >
                        {artifact.filename}
                      </span>
                      {durationMs !== null && (
                        <span className="font-mono text-xs tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                          {durationMs} ms
                        </span>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() => downloadArtifact(artifact)}
                      className="inline-flex min-h-[40px] items-center gap-2 rounded-md border px-3.5 text-xs font-medium whitespace-nowrap transition-colors hover:border-[var(--accent)]"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--border)',
                        color: 'var(--ink-primary)',
                      }}
                    >
                      <Download className="h-4 w-4" style={{ color: 'var(--accent)' }} />
                      <span>Download {artifact.filename}</span>
                    </button>
                  </div>

                  {artifact.previewKind === 'code' && <CodePreview data={artifact.previewData} />}
                  {artifact.previewKind === 'checksum' && <HashPreview data={artifact.previewData} />}
                  {artifact.previewKind === 'diff' && <DiffPreview data={artifact.previewData} />}
                  {artifact.previewKind === 'pdf' && <PdfPreview data={artifact.previewData} />}
                  {artifact.previewKind === 'image' && (
                    <ImageComparePreview
                      data={artifact.previewData}
                      outputBytes={artifact.bytes}
                      outputMime={artifact.mime}
                    />
                  )}
                  {artifact.previewKind === 'table' && <TablePreview data={artifact.previewData} />}
                  {artifact.previewKind === 'archive' && (
                    <ArchivePreview
                      data={artifact.previewData}
                      onExtractEntry={
                        tool.id === 'archive-inspector' ? handleSelectiveArchiveExtract : undefined
                      }
                    />
                  )}
                  {artifact.previewKind === 'media' && (
                    <MediaPreview
                      data={artifact.previewData}
                      outputBytes={artifact.bytes}
                      outputMime={artifact.mime}
                    />
                  )}
                  {artifact.previewKind === 'file' && <FilePreview data={artifact.previewData} />}

                  <ChainingBar artifact={artifact} currentToolId={tool.id} />
                </div>
              ))}
            </section>
          )}
        </div>

        {/* State 3: Contextual Parameter Panel */}
        <aside className="lg:sticky lg:top-20 lg:self-start">
          <div
            className="rounded-lg border p-5 space-y-5"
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
                className="flex items-center justify-between gap-2 rounded-md border p-1 text-xs"
                style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-muted)' }}
                data-testid="execution-route-toggle"
              >
                <button
                  type="button"
                  onClick={() => {
                    setPreferCloudForHybrid(false);
                    if (guardrailDecision.exceedsRecommendedLimit && guardrailDecision.canOverrideLocally) {
                      setForceLocalOverride(true);
                    }
                  }}
                  className="flex-1 min-h-[32px] rounded px-2 font-medium transition-colors"
                  style={{
                    backgroundColor: executionRoute === 'local' ? 'var(--bg-surface)' : 'transparent',
                    color: executionRoute === 'local' ? 'var(--ink-primary)' : 'var(--ink-muted)',
                  }}
                >
                  Local Wasm
                </button>
                <button
                  type="button"
                  data-testid="switch-cloud-worker-btn"
                  onClick={() => {
                    setForceLocalOverride(false);
                    setPreferCloudForHybrid(true);
                  }}
                  className="flex-1 min-h-[32px] rounded px-2 font-medium transition-colors"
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
                  <Square className="h-4 w-4" />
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
                  <Play className="h-4 w-4" />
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
