'use client';
import { useLocalOnly } from '@/lib/processing-mode';

import {
  defaultConversionGraph,
  defaultRegistry,
  formatMimeLabel,
  resolvePrivacyStatus,
  resolveToolTier,
  type PipelineProgressUpdate,
  type ToolConfig,
  type ToolDomain,
  type WorkerOutputArtifact,
} from '@purna/core';
import { AlertTriangle, ArrowRight, ChevronDown, Clock, Download, FileUp, Play, Search, Trash2, Upload } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useMemo, useRef, useState } from 'react';
import { PrivacyBadge } from '@/components/privacy-badge';
import { executeMultiHopPathInBrowser } from '@/lib/pipeline-executor';
import {
  fileToStagedItem,
  usePipeStore,
  type StagedInputItem,
} from '@/lib/pipe-store';
import { formatDomainLabel, formatMimeChip, handleTabListKeyDown, useDropZoneDrag } from '@/lib/ui-a11y';
import { downloadArtifact, formatBytes } from '@/lib/worker-client';

const DOMAIN_FILTERS: Array<{ id: 'all' | ToolDomain; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'docs', label: 'Documents' },
  { id: 'pdf', label: 'PDF' },
  { id: 'images', label: 'Images' },
  { id: 'audio', label: 'Audio' },
  { id: 'video', label: 'Video' },
  { id: 'ai', label: 'OCR & Text' },
  { id: 'spreadsheets', label: 'Spreadsheets' },
  { id: 'archives', label: 'Archives' },
  { id: 'ebooks', label: 'E-Books' },
  { id: 'fonts', label: 'Fonts' },
  { id: 'dev-text', label: 'Text & Data' },
];

function ToolCardInner({
  tool,
  statusLabel,
}: {
  tool: ToolConfig;
  statusLabel?: string;
}) {
  const privacy = resolvePrivacyStatus(tool);
  const formatChips = useMemo(
    () => Array.from(new Set(tool.outputFormats.map(formatMimeChip))).slice(0, 3),
    [tool.outputFormats],
  );
  const extraFormats = Math.max(0, new Set(tool.outputFormats.map(formatMimeChip)).size - formatChips.length);

  return (
    <>
      <div className="min-w-0 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span
            className="rounded px-1.5 py-0.5 font-mono text-[11px]"
            style={{
              backgroundColor: 'var(--bg-muted)',
              color: 'var(--ink-secondary)',
            }}
          >
            {formatDomainLabel(tool.domain)}
          </span>
          <PrivacyBadge status={privacy} compact />
        </div>
        <h3 className="font-display text-base font-semibold" style={{ color: 'var(--ink-primary)' }}>
          {tool.name}
        </h3>
        <p className="line-clamp-2 text-sm leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
          {tool.description}
        </p>
      </div>

      <div
        className="flex min-w-0 items-center justify-between gap-2 border-t pt-3 text-xs"
        style={{ borderColor: 'var(--border)' }}
      >
        {statusLabel ? (
          <span className="truncate font-mono" style={{ color: 'var(--ink-muted)' }}>
            {statusLabel}
          </span>
        ) : (
          <div className="flex min-w-0 flex-wrap items-center gap-1">
            {formatChips.map((chip) => (
              <span
                key={chip}
                className="rounded border px-1.5 py-0.5 font-mono text-[10px]"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border)',
                  color: 'var(--ink-secondary)',
                }}
              >
                {chip}
              </span>
            ))}
            {extraFormats > 0 && (
              <span className="font-mono text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                +{extraFormats}
              </span>
            )}
          </div>
        )}
        <ArrowRight
          className="h-4 w-4 shrink-0 transition-transform group-hover:translate-x-0.5"
          style={{ color: 'var(--accent)' }}
        />
      </div>
    </>
  );
}

export function OmniBox() {
  const router = useRouter();
  const { stageForTool, recentToolIds, recordRecentTool } = usePipeStore();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [staged, setStaged] = useState<StagedInputItem[]>([]);
  const [readingFiles, setReadingFiles] = useState(false);
  const [selectedDomain, setSelectedDomain] = useState<'all' | ToolDomain>('all');
  const [filterText, setFilterText] = useState('');
  const [showAllSpecialized, setShowAllSpecialized] = useState(false);
  const [targetMime, setTargetMime] = useState('');
  const localOnly = useLocalOnly();
  const [cloudHops, setAllowCloudHops] = useState(false);
  const allowCloudHops = !localOnly && cloudHops;
  const conversion = useRef<AbortController | null>(null);
  const [pipeRunning, setPipeRunning] = useState(false);
  const [pipeProgress, setPipeProgress] = useState<PipelineProgressUpdate | null>(null);
  const [pipeOutputs, setPipeOutput] = useState<WorkerOutputArtifact[]>([]);
  const [pipeNotice, setPipeNotice] = useState<string | null>(null);
  const [pipeError, setPipeError] = useState<string | null>(null);

  const primaryMime = staged[0]?.detected.mime ?? '';
  const reachableTargets = useMemo(() => {
    if (!primaryMime) return [];
    return defaultConversionGraph.getReachableTargets(primaryMime, {
      executableOnly: true,
      allowCloud: allowCloudHops,
    });
  }, [primaryMime, allowCloudHops]);

  const effectiveTargetMime =
    targetMime && reachableTargets.includes(targetMime) ? targetMime : (reachableTargets[0] ?? '');

  const resolvedPath = useMemo(() => {
    if (!primaryMime || !effectiveTargetMime) return null;
    return defaultConversionGraph.findShortestPath(primaryMime, effectiveTargetMime, {
      executableOnly: true,
      allowCloud: allowCloudHops,
    });
  }, [primaryMime, effectiveTargetMime, allowCloudHops]);

  const runQuickConvert = async () => {
    if (!resolvedPath || staged.length === 0) return;
    if (conversion.current) return;
    const controller = new AbortController();
    conversion.current = controller;
    setPipeRunning(true);
    setPipeError(null);
    setPipeNotice(null);
    setPipeOutput([]);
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
      setPipeOutput(result.finalOutputs);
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

  const handleFiles = useCallback(async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setReadingFiles(true);
    try {
      const items = await Promise.all(
        Array.from(fileList).map((file) => fileToStagedItem(file, 'upload')),
      );
      setStaged((prev) => [...prev, ...items]);
    } finally {
      setReadingFiles(false);
    }
  }, []);

  const handleDroppedFiles = useCallback(
    (files: FileList | null) => {
      void handleFiles(files);
    },
    [handleFiles],
  );
  const { dragging, onDragEnter, onDragOver, onDragLeave, onDrop } = useDropZoneDrag(handleDroppedFiles);

  const visibleTools = useMemo(() => {
    const query = filterText.trim();
    const base =
      staged.length > 0
        ? defaultRegistry.findCompatibleForMimes(staged.map((item) => item.detected.mime))
        : selectedDomain === 'all'
          ? defaultRegistry.listAll()
          : defaultRegistry.listByDomain(selectedDomain);

    if (!query) return base;
    const allowedIds = new Set(base.map((t) => t.id));
    return defaultRegistry.search(query).filter((t) => allowedIds.has(t.id));
  }, [staged, selectedDomain, filterText]);

  const isDefaultAllCatalog =
    staged.length === 0 && selectedDomain === 'all' && filterText.trim().length === 0;

  const coreTools = useMemo(
    () => visibleTools.filter((t) => resolveToolTier(t) === 'core'),
    [visibleTools],
  );
  const specializedTools = useMemo(
    () => visibleTools.filter((t) => resolveToolTier(t) !== 'core'),
    [visibleTools],
  );
  const displayedTools = useMemo(() => {
    if (!isDefaultAllCatalog || showAllSpecialized) return visibleTools;
    return coreTools;
  }, [isDefaultAllCatalog, showAllSpecialized, visibleTools, coreTools]);

  const recentTools = useMemo(
    () =>
      recentToolIds
        .map((id) => defaultRegistry.getById(id))
        .filter((tool): tool is ToolConfig => Boolean(tool)),
    [recentToolIds],
  );

  const launchTool = (tool: ToolConfig) => {
    recordRecentTool(tool.id);
    if (staged.length > 0) {
      stageForTool(tool.id, staged);
    }
    router.push(`/tools/${tool.id}`);
  };

  const removeItem = (id: string) => {
    setStaged((prev) => prev.filter((item) => item.id !== id));
  };

  return (
    <div className="space-y-8">
      <section className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="max-w-2xl space-y-2">
          <h1 className="font-display text-3xl font-semibold tracking-tight sm:text-4xl">
            Drop a file. Pick an operation.
          </h1>
          <p className="text-sm leading-relaxed sm:text-base" style={{ color: 'var(--ink-secondary)' }}>
            Convert, edit or organize files on your device. Optional cloud tools are labelled before you run them.
          </p>
        </div>
        <PrivacyBadge status={{ mode: 'local', label: 'File detection runs on this device' }} />
      </section>

      {/* Drop-First Omni-Box */}
      <section
        onDragEnter={onDragEnter}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
        className="rounded-lg border transition-colors"
        style={{
          backgroundColor: dragging ? 'var(--accent-soft)' : 'var(--bg-surface)',
          borderColor: dragging ? 'var(--accent)' : 'var(--border)',
          boxShadow: 'var(--shadow-subtle)',
        }}
      >
        <input
          ref={inputRef}
          type="file"
          multiple
          className="sr-only"
          aria-label="Choose files to inspect"
          onChange={(e) => {
            void handleFiles(e.target.files);
            e.target.value = '';
          }}
        />

        <div className="flex flex-col items-start justify-between gap-4 p-5 sm:flex-row sm:items-center sm:p-7">
          <div className="flex items-start gap-3.5">
            <div
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md border"
              style={{
                backgroundColor: 'var(--bg-muted)',
                borderColor: 'var(--border)',
                color: 'var(--accent)',
              }}
            >
              <FileUp className="h-5 w-5" />
            </div>
            <div className="space-y-1">
              <p className="text-sm font-medium" style={{ color: 'var(--ink-primary)' }}>
                {readingFiles
                  ? 'Reading files...'
                  : 'Drag and drop files here, or browse from your device'}
              </p>
              <p className="font-mono text-xs" style={{ color: 'var(--ink-muted)' }}>
                PDF, images, Word, Excel, ZIP, audio, video, and more
              </p>
            </div>
          </div>

          <div className="flex w-full items-center gap-2 sm:w-auto">
            <button
              type="button"
              onClick={() => inputRef.current?.click()}
              className="btn-primary inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-md px-4 text-sm font-medium whitespace-nowrap sm:flex-none"
            >
              <Upload className="h-4 w-4 shrink-0" />
              <span>Select files</span>
            </button>
            {staged.length > 0 && (
              <button
                type="button"
                onClick={() => setStaged([])}
                className="inline-flex min-h-[44px] items-center justify-center rounded-md border px-3 text-sm whitespace-nowrap transition-colors hover:bg-[var(--bg-muted)]"
                style={{
                  borderColor: 'var(--border)',
                  color: 'var(--ink-secondary)',
                }}
              >
                Clear
              </button>
            )}
          </div>
        </div>

        {staged.length > 0 && (
          <div
            className="border-t px-5 py-4 sm:px-7"
            style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-muted)' }}
          >
            <div className="mb-2.5 flex items-center justify-between">
              <span className="text-xs font-medium" style={{ color: 'var(--ink-secondary)' }}>
                Detected inputs ({staged.length})
              </span>
              <span className="font-mono text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                Filtered to {visibleTools.length} compatible{' '}
                {visibleTools.length === 1 ? 'tool' : 'tools'}
              </span>
            </div>

            <div className="grid gap-2">
              {staged.map((item) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-3 rounded-md border px-3 py-2"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border)',
                  }}
                >
                  <div className="min-w-0 flex flex-wrap items-center gap-2">
                    <span
                      className="truncate text-sm font-medium"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      {item.name}
                    </span>
                    <span
                      className="rounded px-1.5 py-0.5 font-mono text-[11px]"
                      style={{
                        backgroundColor: 'var(--bg-muted)',
                        color: 'var(--ink-secondary)',
                      }}
                      title={item.detected.mime}
                    >
                      {formatMimeChip(item.detected.mime)}
                    </span>
                    <span className="font-mono text-xs tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                      {formatBytes(item.size)}
                    </span>
                    {item.detected.extensionMismatch && (
                      <span
                        className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium"
                        style={{
                          backgroundColor: 'var(--status-cloud-bg)',
                          color: 'var(--status-cloud-ink)',
                        }}
                      >
                        <AlertTriangle className="h-3 w-3 shrink-0" />
                        <span>
                          File extension (.{item.detected.declaredExtension}) looks like .{item.detected.extension}
                        </span>
                      </span>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => removeItem(item.id)}
                    className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md transition-colors hover:bg-[var(--bg-muted)] sm:h-9 sm:w-9"
                    style={{ color: 'var(--ink-muted)' }}
                    aria-label={`Remove ${item.name}`}
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              ))}
            </div>

            {reachableTargets.length > 0 && (
              <div
                data-testid="omnibox-convert-panel"
                className="mt-4 rounded-md border p-4 space-y-3"
                style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border)' }}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="space-y-0.5">
                    <p className="text-xs font-semibold" style={{ color: 'var(--ink-primary)' }}>
                      Quick format conversion
                    </p>
                    <p className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      Convert cleanly from {formatMimeChip(primaryMime)} without opening a separate tool
                    </p>
                  </div>

                  <label className="inline-flex items-center gap-2 text-xs" style={{ color: 'var(--ink-secondary)' }}>
                    <input
                      type="checkbox"
                      disabled={localOnly} checked={allowCloudHops}
                      onChange={(e) => setAllowCloudHops(e.target.checked)}
                      className="accent-[var(--accent)]"
                    />
                    <span>Allow cloud formats</span>
                  </label>
                </div>

                <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                  <select
                    aria-label="Target conversion format"
                    value={effectiveTargetMime}
                    onChange={(e) => {
                      setTargetMime(e.target.value);
                      setPipeOutput([]);
                      setPipeNotice(null);
                      setPipeError(null);
                    }}
                    className="min-h-[40px] flex-1 rounded-md border px-3 text-xs"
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

                  <button
                    type="button"
                    data-testid="omnibox-convert-btn"
                    disabled={pipeRunning || !resolvedPath}
                    onClick={() => void runQuickConvert()}
                    className="btn-primary inline-flex min-h-[40px] items-center justify-center gap-2 rounded-md px-4 text-xs font-medium whitespace-nowrap"
                  >
                    <Play className="h-3.5 w-3.5" />
                    <span>{pipeRunning ? 'Converting...' : 'Convert now'}</span>
                  </button>
                </div>

                {pipeRunning && (
                  <button type="button" className="rounded border px-3 py-2 text-xs"
                    onClick={() => conversion.current?.abort()}>Cancel conversion</button>
                )}
                {resolvedPath && (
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
                          {idx + 1}. {hop.label}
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
                    <div className="h-1.5 w-full overflow-hidden rounded-full" style={{ backgroundColor: 'var(--bg-muted)' }}>
                      <div className="h-full" style={{ width: `${pipeProgress.overallPercent}%`, backgroundColor: 'var(--accent)' }} />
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

                {pipeOutputs.map((pipeOutput, index) => (
                  <div
                    key={index} data-testid="omnibox-convert-output"
                    className="flex flex-wrap items-center justify-between gap-2 rounded border px-3 py-2 text-xs"
                    style={{ backgroundColor: 'var(--bg-muted)', borderColor: 'var(--border)' }}
                  >
                    <span className="font-mono" style={{ color: 'var(--ink-primary)' }}>
                      {pipeOutput.filename} ({pipeOutput.mime})
                    </span>
                    <button
                      type="button"
                      onClick={() => downloadArtifact(pipeOutput)}
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded border px-3 text-xs font-medium sm:min-h-[34px]"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--border)',
                        color: 'var(--ink-primary)',
                      }}
                    >
                      <Download className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
                      <span>Download output</span>
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      {isDefaultAllCatalog && recentTools.length > 0 && (
        <section className="space-y-3" aria-label="Recently used tools">
          <div className="flex items-center gap-2">
            <Clock className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} aria-hidden="true" />
            <h2 className="font-display text-sm font-semibold" style={{ color: 'var(--ink-primary)' }}>
              Recently used
            </h2>
          </div>
          <div className="no-scrollbar -mx-4 flex items-center gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0 sm:pb-0">
            {recentTools.map((tool) => (
              <Link
                key={tool.id}
                href={`/tools/${tool.id}`}
                onClick={() => recordRecentTool(tool.id)}
                className="inline-flex min-h-[40px] shrink-0 items-center gap-2 rounded-md border px-3 text-xs font-medium whitespace-nowrap transition-colors hover:border-[var(--accent)]"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border)',
                  color: 'var(--ink-primary)',
                }}
              >
                <span>{tool.name}</span>
                <span className="font-mono text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                  {formatDomainLabel(tool.domain)}
                </span>
              </Link>
            ))}
          </div>
        </section>
      )}

      {/* Domain Filter & Compatible Tool Grid */}
      <section className="space-y-4">
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center justify-between gap-3">
              <h2 className="font-display text-lg font-semibold">
                {staged.length > 0
                  ? 'Compatible tools for staged files'
                  : isDefaultAllCatalog && !showAllSpecialized
                    ? 'Popular tools'
                    : 'All tools'}
              </h2>
              <span className="font-mono text-xs tabular-nums sm:hidden" style={{ color: 'var(--ink-muted)' }}>
                {displayedTools.length}
                {isDefaultAllCatalog && !showAllSpecialized ? ` of ${visibleTools.length}` : ''} tools
              </span>
            </div>

            <div className="flex items-center gap-3">
              <label className="relative flex w-full items-center sm:w-64">
                <Search
                  className="pointer-events-none absolute left-2.5 h-3.5 w-3.5"
                  style={{ color: 'var(--ink-muted)' }}
                />
                <input
                  type="search"
                  value={filterText}
                  onChange={(e) => setFilterText(e.target.value)}
                  placeholder="Search tools (PDF, resize, ZIP)..."
                  aria-label="Filter available tools"
                  className="min-h-[40px] w-full rounded-md border pl-8 pr-3 text-xs outline-none transition-colors focus:border-[var(--accent)] sm:min-h-[36px]"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border)',
                    color: 'var(--ink-primary)',
                  }}
                />
              </label>

              <span className="hidden shrink-0 font-mono text-xs tabular-nums sm:inline" style={{ color: 'var(--ink-muted)' }}>
                {displayedTools.length}
                {isDefaultAllCatalog && !showAllSpecialized ? ` of ${visibleTools.length}` : ''} tools
              </span>
            </div>
          </div>

          {staged.length === 0 && (
            <div
              className="no-scrollbar -mx-4 flex items-center gap-1.5 overflow-x-auto px-4 pb-1 sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0 sm:pb-0"
              role="tablist"
              aria-label="Filter by domain"
              onKeyDown={handleTabListKeyDown}
            >
              {DOMAIN_FILTERS.map((domain) => {
                const active = selectedDomain === domain.id;
                return (
                  <button
                    key={domain.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    tabIndex={active ? 0 : -1}
                    onClick={() => setSelectedDomain(domain.id)}
                    className="min-h-[40px] shrink-0 rounded-md border px-3 text-xs font-medium whitespace-nowrap transition-colors sm:min-h-[36px] sm:px-2.5"
                    style={{
                      backgroundColor: active ? 'var(--accent)' : 'var(--bg-surface)',
                      borderColor: active ? 'var(--accent)' : 'var(--border)',
                      color: active ? 'var(--accent-ink)' : 'var(--ink-secondary)',
                    }}
                  >
                    {domain.label}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {displayedTools.length === 0 ? (
          <div
            className="rounded-lg border p-6 text-sm"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border)',
              color: 'var(--ink-secondary)',
            }}
          >
            {staged.length > 0
              ? `No registered tool matches this exact combination of ${staged.length} files${filterText ? ` and "${filterText}"` : ''}. Clear or narrow filters to continue.`
              : `No tools matched "${filterText}". Clear the filter to inspect all domains.`}
          </div>
        ) : (
          <>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {displayedTools.map((tool) => {
                const needsMoreSlots = staged.length > 0 && staged.length < tool.inputSlots.min;
                const statusLabel =
                  staged.length > 0
                    ? needsMoreSlots
                      ? `Needs ${tool.inputSlots.min} inputs (${staged.length} staged)`
                      : `Open with ${staged.length} staged`
                    : undefined;

                const cardStyle = {
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border)',
                  boxShadow: 'var(--shadow-subtle)',
                };

                return staged.length > 0 ? (
                  <button
                    key={tool.id}
                    type="button"
                    onClick={() => launchTool(tool)}
                    className="group flex min-w-0 flex-col justify-between gap-4 rounded-lg border p-5 text-left transition-[border-color] hover:border-[var(--border-strong)]"
                    style={cardStyle}
                  >
                    <ToolCardInner tool={tool} statusLabel={statusLabel} />
                  </button>
                ) : (
                  <Link
                    key={tool.id}
                    href={`/tools/${tool.id}`}
                    onClick={() => recordRecentTool(tool.id)}
                    className="group flex min-w-0 flex-col justify-between gap-4 rounded-lg border p-5 transition-[border-color] hover:border-[var(--border-strong)]"
                    style={cardStyle}
                  >
                    <ToolCardInner tool={tool} />
                  </Link>
                );
              })}
            </div>

            {isDefaultAllCatalog && specializedTools.length > 0 && (
              <div className="flex justify-center pt-2">
                <button
                  type="button"
                  onClick={() => setShowAllSpecialized((v) => !v)}
                  aria-expanded={showAllSpecialized}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-md border px-4 text-xs font-medium transition-colors hover:border-[var(--border-strong)]"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border)',
                    color: 'var(--ink-primary)',
                  }}
                >
                  <span>
                    {showAllSpecialized
                      ? 'Show fewer tools'
                      : `Browse ${specializedTools.length} more tools`}
                  </span>
                  <ChevronDown
                    className={`h-4 w-4 transition-transform ${showAllSpecialized ? 'rotate-180' : ''}`}
                    style={{ color: 'var(--ink-muted)' }}
                    aria-hidden="true"
                  />
                </button>
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}
