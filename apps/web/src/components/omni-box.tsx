'use client';
import { QuickConversion } from '@/components/quick-conversion';
import { savePin, usePinnedConversion, type FormatPair } from '@/lib/pinned-conversion';
import { useLocalOnly } from '@/lib/processing-mode';

import {
  defaultRegistry,
  resolvePrivacyStatus,
  resolveToolTier,
  type ToolConfig,
  type ToolDomain,
} from '@purna/core';
import { AlertTriangle, ArrowRight, ChevronDown, Clock, FileUp, Pin, Search, Trash2, Upload } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useMemo, useRef, useState } from 'react';
import { PrivacyBadge } from '@/components/privacy-badge';
import {
  fileToStagedItem,
  usePipeStore,
  type StagedInputItem,
} from '@/lib/pipe-store';
import { formatDomainLabel, formatMimeChip, handleTabListKeyDown, useDropZoneDrag } from '@/lib/ui-a11y';
import { formatBytes } from '@/lib/worker-client';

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
  const repeatRef = useRef<HTMLInputElement | null>(null);
  const [staged, setStaged] = useState<StagedInputItem[]>([]);
  const [readingFiles, setReadingFiles] = useState(false);
  const [selectedDomain, setSelectedDomain] = useState<'all' | ToolDomain>('all');
  const [filterText, setFilterText] = useState('');
  const [showAllSpecialized, setShowAllSpecialized] = useState(false);
  const localOnly = useLocalOnly();
  const pinned = usePinnedConversion();
  const [pinError, setPinError] = useState(false);
  const [lastConversion, setLastConversion] = useState<FormatPair | null>(null);
  const [fileError, setFileError] = useState(false);
  const readRequest = useRef(0);

  const handleFiles = useCallback(async (fileList: FileList | null, replace = false) => {
    if (!fileList || fileList.length === 0) return;
    const request = ++readRequest.current;
    setFileError(false);
    setReadingFiles(true);
    try {
      const items = await Promise.all(
        Array.from(fileList).map((file) => fileToStagedItem(file, 'upload')),
      );
      if (request === readRequest.current) {
        setStaged((prev) => replace ? items : [...prev, ...items]);
      }
    } catch {
      if (request === readRequest.current) setFileError(true);
    } finally {
      if (request === readRequest.current) setReadingFiles(false);
    }
  }, []);

  const handleDroppedFiles = useCallback(
    (files: FileList | null) => {
      if (!readingFiles) void handleFiles(files);
    },
    [handleFiles, readingFiles],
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
          disabled={readingFiles}
          type="file"
          multiple
          className="sr-only"
          aria-label="Choose files to inspect"
          onChange={(e) => {
            void handleFiles(e.target.files);
            e.target.value = '';
          }}
        />
        <input
          ref={repeatRef}
          type="file"
          multiple
          hidden
          onChange={(event) => {
            void handleFiles(event.target.files, true);
            event.target.value = '';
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
              disabled={readingFiles}
              onClick={() => inputRef.current?.click()}
              className="btn-primary inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-md px-4 text-sm font-medium whitespace-nowrap sm:flex-none"
            >
              <Upload className="h-4 w-4 shrink-0" />
              <span>{staged.length ? 'Add files' : 'Select files'}</span>
            </button>
            {staged.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  readRequest.current++;
                  setReadingFiles(false);
                  setFileError(false);
                  setStaged([]);
                }}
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

        {!staged.length && pinned && (
          <div data-testid="pinned-conversion"
            className="flex flex-wrap items-center justify-between gap-x-3 border-t px-5 py-2 sm:px-7"
            style={{ borderColor: 'var(--border)', backgroundColor: 'var(--status-local-bg)' }}>
            <button
              type="button"
              disabled={readingFiles}
              onClick={() => {
                setLastConversion(pinned);
                inputRef.current?.click();
              }}
              className="inline-flex min-h-11 flex-wrap items-center gap-2 text-sm font-medium"
            >
              <Pin className="h-4 w-4" aria-hidden />
              <span>{formatMimeChip(pinned.from)} → {formatMimeChip(pinned.to)}</span>
              <span className="text-xs" style={{ color: 'var(--ink-secondary)' }}>Choose files</span>
            </button>
            <button type="button" className="min-h-11 px-1 text-xs font-medium underline underline-offset-4"
              onClick={() => setPinError(!savePin(null))}>Unpin</button>
          </div>
        )}
        {pinError && (
          <p role="alert" className="px-5 py-2 text-xs sm:px-7" style={{ color: 'var(--status-danger-ink)' }}>
            Couldn’t update this shortcut. Check browser storage permissions.
          </p>
        )}
        {fileError && (
          <p role="alert" className="px-5 pb-4 text-sm sm:px-7" style={{ color: 'var(--status-danger-ink)' }}>
            Couldn’t read the selected files. Check that they’re available on this device and try again.
          </p>
        )}
        {staged.length > 0 && (
          <div
            className="border-t px-5 py-4 sm:px-7"
            style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-muted)' }}
          >
            <div className="mb-2.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <span className="text-xs font-medium" style={{ color: 'var(--ink-secondary)' }}>
                Detected inputs ({staged.length})
              </span>
              <span className="font-mono text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                Filtered to {visibleTools.length} compatible{' '}
                {visibleTools.length === 1 ? 'tool' : 'tools'}
              </span>
            </div>

            <div className="grid grid-cols-1 gap-2">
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
                      className="min-w-0 max-w-full truncate text-sm font-medium"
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
                    className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md transition-colors hover:bg-[var(--bg-muted)]"
                    style={{ color: 'var(--ink-muted)' }}
                    aria-label={`Remove ${item.name}`}
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              ))}
            </div>

            <QuickConversion
              key={`${localOnly}:${staged.map((item) => item.id).join(',')}`}
              staged={staged}
              localOnly={localOnly}
              lastConversion={lastConversion?.from === staged[0]?.detected.mime ? lastConversion : pinned}
              pinned={pinned}
              onPin={(pair) => setPinError(!savePin(pair))}
              onSuccess={setLastConversion}
              readingFiles={readingFiles}
              onRepeat={() => repeatRef.current?.click()}
            />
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
