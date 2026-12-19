'use client';
import { FileArt } from '@/components/file-art';
import { FilePreviewThumb } from '@/components/file-preview-thumb';
import { QuickConversion } from '@/components/quick-conversion';
import { supportsBrowserFallbackInLocalMode } from '@/lib/cloud-fallback';
import { savePin, usePinnedConversion, type FormatPair } from '@/lib/pinned-conversion';
import { useLocalOnly } from '@/lib/processing-mode';
import { createSampleFile, HERO_SAMPLES, type SampleFileKind } from '@/lib/sample-files';

import {
  defaultRegistry,
  resolveToolTier,
  type ToolConfig,
  type ToolDomain,
} from '@purna/core';
import {
  AlertTriangle,
  Archive,
  ArrowRight,
  AudioLines,
  BookOpen,
  ChevronDown,
  Clock,
  Cloud,
  Code2,
  FileSpreadsheet,
  FileText,
  Film,
  Image as ImageIcon,
  Pin,
  ScanText,
  Search,
  Sparkles,
  Trash2,
  Type,
  Upload,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentType } from 'react';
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

const DOMAIN_ICONS: Record<ToolDomain, ComponentType<{ className?: string }>> = {
  docs: FileText,
  pdf: FileText,
  images: ImageIcon,
  audio: AudioLines,
  video: Film,
  ai: ScanText,
  spreadsheets: FileSpreadsheet,
  archives: Archive,
  ebooks: BookOpen,
  fonts: Type,
  'dev-text': Code2,
};

const INITIAL_COMPATIBLE_LIMIT = 6;

function StagedFileCard({
  item,
  onRemove,
}: {
  item: StagedInputItem;
  onRemove: (id: string) => void;
}) {
  const [metaText, setMetaText] = useState<string | null>(null);

  return (
    <div
      className="flex min-w-0 items-center justify-between gap-3 rounded-xl border p-2.5 sm:px-3.5 sm:py-3"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border)',
        boxShadow: 'var(--shadow-subtle)',
      }}
    >
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <FilePreviewThumb item={item} size="md" onMetaResolved={setMetaText} />
        <div className="min-w-0 flex-1 space-y-1">
          <p
            className="truncate text-sm font-medium"
            style={{ color: 'var(--ink-primary)' }}
            title={item.name}
          >
            {item.name}
          </p>
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <span
              className="rounded-md px-1.5 py-0.5 font-mono font-medium"
              style={{
                backgroundColor: 'var(--bg-muted)',
                color: 'var(--ink-secondary)',
              }}
              title={item.detected.mime}
            >
              {formatMimeChip(item.detected.mime)}
            </span>
            <span className="font-mono tabular-nums" style={{ color: 'var(--ink-muted)' }}>
              {formatBytes(item.size)}
            </span>
            {metaText && (
              <span className="font-mono tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                · {metaText}
              </span>
            )}
            {item.detected.extensionMismatch && (
              <span
                className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-medium"
                style={{
                  backgroundColor: 'var(--status-cloud-bg)',
                  color: 'var(--status-cloud-ink)',
                }}
              >
                <AlertTriangle className="h-3 w-3 shrink-0" />
                <span>
                  .{item.detected.declaredExtension} is actually .{item.detected.extension}
                </span>
              </span>
            )}
          </div>
        </div>
      </div>

      <button
        type="button"
        onClick={() => onRemove(item.id)}
        className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg transition-colors hover:bg-[var(--bg-muted)]"
        style={{ color: 'var(--ink-muted)' }}
        aria-label={`Remove ${item.name}`}
      >
        <Trash2 className="h-4 w-4" />
      </button>
    </div>
  );
}

function ToolCardInner({
  tool,
  localOnly,
  statusLabel,
}: {
  tool: ToolConfig;
  localOnly: boolean;
  statusLabel?: string;
}) {
  const DomainIcon = DOMAIN_ICONS[tool.domain] ?? FileText;
  const isCloudOnly =
    tool.engineTarget === 'cloud-queue' && !supportsBrowserFallbackInLocalMode(tool.id);
  const formatChips = useMemo(
    () => Array.from(new Set(tool.outputFormats.map(formatMimeChip))).slice(0, 3),
    [tool.outputFormats],
  );
  const extraFormats = Math.max(0, new Set(tool.outputFormats.map(formatMimeChip)).size - formatChips.length);

  return (
    <>
      <div className="min-w-0 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span
            className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium"
            style={{
              backgroundColor: 'var(--bg-muted)',
              color: 'var(--ink-secondary)',
            }}
          >
            <DomainIcon className="h-3.5 w-3.5 shrink-0" />
            {formatDomainLabel(tool.domain)}
          </span>

          {isCloudOnly && (
            <span
              className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium"
              style={{
                backgroundColor: 'var(--status-cloud-bg)',
                color: 'var(--status-cloud-ink)',
                borderColor: 'var(--border)',
              }}
            >
              <Cloud className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span>{localOnly ? 'Needs cloud' : 'Cloud · 60m'}</span>
            </span>
          )}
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
          <span className="truncate font-medium" style={{ color: 'var(--ink-secondary)' }}>
            {statusLabel}
          </span>
        ) : (
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            {formatChips.map((chip) => (
              <span
                key={chip}
                className="rounded-md border px-2 py-0.5 font-mono text-xs"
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
              <span className="font-mono text-xs" style={{ color: 'var(--ink-muted)' }}>
                +{extraFormats}
              </span>
            )}
          </div>
        )}
        <ArrowRight
          className="h-4 w-4 shrink-0 transition-transform group-hover:translate-x-1"
          style={{ color: 'var(--accent)' }}
        />
      </div>
    </>
  );
}

export function OmniBox() {
  const router = useRouter();
  const { stageForTool, recentToolIds, recordRecentTool, setActiveHomeFiles } = usePipeStore();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const repeatRef = useRef<HTMLInputElement | null>(null);
  const [staged, setStaged] = useState<StagedInputItem[]>([]);
  const [readingFiles, setReadingFiles] = useState(false);
  const [loadingSample, setLoadingSample] = useState<SampleFileKind | null>(null);
  const [selectedDomain, setSelectedDomain] = useState<'all' | ToolDomain>('all');
  const [filterText, setFilterText] = useState('');
  const [showAllSpecialized, setShowAllSpecialized] = useState(false);
  const [showAllCompatible, setShowAllCompatible] = useState(false);
  const localOnly = useLocalOnly();
  const pinned = usePinnedConversion();
  const [pinError, setPinError] = useState(false);
  const [lastConversion, setLastConversion] = useState<FormatPair | null>(null);
  const [fileError, setFileError] = useState(false);
  const readRequest = useRef(0);

  useEffect(() => {
    setActiveHomeFiles(staged);
    return () => setActiveHomeFiles([]);
  }, [staged, setActiveHomeFiles]);

  const handleFiles = useCallback(async (fileList: FileList | File[] | null, replace = false) => {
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
        setShowAllCompatible(false);
      }
    } catch {
      if (request === readRequest.current) setFileError(true);
    } finally {
      if (request === readRequest.current) setReadingFiles(false);
    }
  }, []);

  const handleLoadSample = useCallback(
    async (kind: SampleFileKind) => {
      if (readingFiles || loadingSample) return;
      setLoadingSample(kind);
      setFileError(false);
      try {
        const sample = await createSampleFile(kind);
        await handleFiles([sample], true);
      } catch {
        setFileError(true);
      } finally {
        setLoadingSample(null);
      }
    },
    [handleFiles, loadingSample, readingFiles],
  );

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
        ? [...defaultRegistry.findCompatibleForMimes(staged.map((item) => item.detected.mime))].sort(
            (a, b) => {
              if (!localOnly) return 0;
              const aBlocked =
                a.engineTarget === 'cloud-queue' && !supportsBrowserFallbackInLocalMode(a.id) ? 1 : 0;
              const bBlocked =
                b.engineTarget === 'cloud-queue' && !supportsBrowserFallbackInLocalMode(b.id) ? 1 : 0;
              return aBlocked - bBlocked;
            },
          )
        : selectedDomain === 'all'
          ? defaultRegistry.listAll()
          : defaultRegistry.listByDomain(selectedDomain);

    if (!query) return base;
    const allowedIds = new Set(base.map((t) => t.id));
    return defaultRegistry.search(query).filter((t) => allowedIds.has(t.id));
  }, [staged, selectedDomain, filterText, localOnly]);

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
    if (staged.length > 0 && !filterText.trim() && !showAllCompatible) {
      return visibleTools.slice(0, INITIAL_COMPATIBLE_LIMIT);
    }
    if (!isDefaultAllCatalog || showAllSpecialized) return visibleTools;
    return coreTools;
  }, [
    staged.length,
    filterText,
    showAllCompatible,
    isDefaultAllCatalog,
    showAllSpecialized,
    visibleTools,
    coreTools,
  ]);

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
      {/* Drop-First Omni-Box */}
      <section
        onDragEnter={onDragEnter}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
        className={`drop-frame ${dragging ? 'dragging' : ''}`}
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

        <div className={`drop-hero ${staged.length ? 'has-files' : ''}`}>
          <div className="drop-copy">
            <div className="drop-label">
              <span className="size-2 rounded-full bg-[#aff1c5]" /> Private on-device file studio
            </div>
            <h1 className="font-display">{staged.length ? 'Your files' : <>One place for <em>every file.</em></>}</h1>
            <p>{readingFiles ? 'Reading your files…' : staged.length
              ? 'Convert right here, compare results, or open any matching tool below.'
              : 'Drop any photo, PDF, spreadsheet, or archive to convert, compress, or edit instantly—right on your device.'}</p>
          </div>
          {!staged.length && <FileArt />}
          <div className="drop-actions">
            <button type="button" disabled={readingFiles} onClick={() => inputRef.current?.click()}
              className="select-files">
              <Upload size={17} aria-hidden />
              {staged.length ? 'Add more files' : 'Choose files'}
            </button>
            {!staged.length && (
              <Link href="/workflows#images" className="hero-workflow">
                Resize a batch <ArrowRight size={16} aria-hidden />
              </Link>
            )}
            {staged.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  readRequest.current++;
                  setReadingFiles(false);
                  setFileError(false);
                  setStaged([]);
                }}
                className="hero-workflow"
              >
                Clear all
              </button>
            )}
          </div>

          {!staged.length && (
            <div className="sample-bar" aria-label="Try a sample file">
              <span className="inline-flex items-center gap-1.5 text-xs text-[#c8dfd9]">
                <Sparkles className="h-3.5 w-3.5 text-[#f8d3a5]" aria-hidden="true" />
                Try an instant sample:
              </span>
              {HERO_SAMPLES.map((sample) => (
                <button
                  key={sample.kind}
                  type="button"
                  disabled={readingFiles || loadingSample !== null}
                  onClick={() => void handleLoadSample(sample.kind)}
                  className="sample-chip"
                  data-testid={`hero-sample-${sample.kind}`}
                >
                  {loadingSample === sample.kind ? 'Loading…' : sample.shortLabel}
                </button>
              ))}
            </div>
          )}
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
                Ready on this device ({staged.length} {staged.length === 1 ? 'file' : 'files'})
              </span>
              <span className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                {visibleTools.length} matching{' '}
                {visibleTools.length === 1 ? 'tool' : 'tools'}
              </span>
            </div>

            <div className="grid grid-cols-1 gap-2.5">
              {staged.map((item) => (
                <StagedFileCard key={item.id} item={item} onRemove={removeItem} />
              ))}
            </div>

            {staged.every(item => ['image/png', 'image/jpeg', 'image/webp', 'image/avif'].includes(item.detected.mime)) && (
              <button type="button" className="batch-shortcut" disabled={readingFiles} onClick={() => {
                stageForTool('image-batch', staged);
                router.push('/workflows#images');
              }}>
                Resize and compare {staged.length > 1 ? 'these images' : 'this image'}
                <ArrowRight size={16} aria-hidden />
              </button>
            )}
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
                className="inline-flex min-h-[40px] shrink-0 items-center gap-2 rounded-full border px-3.5 text-xs font-medium whitespace-nowrap transition-colors hover:border-[var(--accent)]"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border)',
                  color: 'var(--ink-primary)',
                }}
              >
                <span>{tool.name}</span>
                <span className="text-xs" style={{ color: 'var(--ink-muted)' }}>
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
              <h2 className="font-display text-2xl font-semibold tracking-tight">
                {staged.length > 0
                  ? 'Best tools for your files'
                  : isDefaultAllCatalog && !showAllSpecialized
                    ? 'Popular tools'
                    : 'All tools'}
              </h2>
              <span className="font-mono text-xs tabular-nums sm:hidden" style={{ color: 'var(--ink-muted)' }}>
                {displayedTools.length}
                {(isDefaultAllCatalog && !showAllSpecialized) ||
                (staged.length > 0 && !filterText.trim() && !showAllCompatible && visibleTools.length > displayedTools.length)
                  ? ` of ${visibleTools.length}`
                  : ''}{' '}
                tools
              </span>
            </div>

            <div className="flex items-center gap-3">
              <label className="relative flex w-full items-center sm:w-68">
                <Search
                  className="pointer-events-none absolute left-3 h-3.5 w-3.5"
                  style={{ color: 'var(--ink-muted)' }}
                />
                <input
                  type="search"
                  value={filterText}
                  onChange={(e) => setFilterText(e.target.value)}
                  placeholder="Filter tools (merge PDF, resize, CSV)..."
                  aria-label="Filter available tools"
                  className="min-h-[40px] w-full rounded-full border pl-8.5 pr-3.5 text-xs outline-none transition-colors focus:border-[var(--accent)] sm:min-h-[36px]"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border)',
                    color: 'var(--ink-primary)',
                  }}
                />
              </label>

              <span className="hidden shrink-0 font-mono text-xs tabular-nums sm:inline" style={{ color: 'var(--ink-muted)' }}>
                {displayedTools.length}
                {(isDefaultAllCatalog && !showAllSpecialized) ||
                (staged.length > 0 && !filterText.trim() && !showAllCompatible && visibleTools.length > displayedTools.length)
                  ? ` of ${visibleTools.length}`
                  : ''}{' '}
                tools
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
                    className="min-h-[40px] shrink-0 rounded-full border px-3.5 text-xs font-medium whitespace-nowrap transition-colors sm:min-h-[36px] sm:px-3"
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
            className="rounded-2xl border p-6 text-sm"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border)',
              color: 'var(--ink-secondary)',
            }}
          >
            {staged.length > 0
              ? `No single tool accepts all ${staged.length} files together${filterText ? ` matching "${filterText}"` : ''}. Remove one format or clear the filter.`
              : `No tools matched "${filterText}". Clear the filter to inspect all domains.`}
          </div>
        ) : (
          <>
            <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
              {displayedTools.map((tool) => {
                const needsMoreSlots = staged.length > 0 && staged.length < tool.inputSlots.min;
                const statusLabel =
                  staged.length > 0
                    ? needsMoreSlots
                      ? `Add ${tool.inputSlots.min - staged.length} more ${
                          tool.inputSlots.min - staged.length === 1 ? 'file' : 'files'
                        } to compare`
                      : `Open with ${staged.length === 1 ? 'this file' : `these ${staged.length} files`}`
                    : undefined;

                return staged.length > 0 ? (
                  <button
                    key={tool.id}
                    type="button"
                    onClick={() => launchTool(tool)}
                    className="purna-card purna-card-interactive group flex min-w-0 flex-col justify-between gap-4 p-5 text-left"
                  >
                    <ToolCardInner tool={tool} localOnly={localOnly} statusLabel={statusLabel} />
                  </button>
                ) : (
                  <Link
                    key={tool.id}
                    href={`/tools/${tool.id}`}
                    onClick={() => recordRecentTool(tool.id)}
                    className="purna-card purna-card-interactive group flex min-w-0 flex-col justify-between gap-4 p-5"
                  >
                    <ToolCardInner tool={tool} localOnly={localOnly} />
                  </Link>
                );
              })}
            </div>

            {staged.length > 0 && !filterText.trim() && visibleTools.length > INITIAL_COMPATIBLE_LIMIT && (
              <div className="flex justify-center pt-2">
                <button
                  type="button"
                  onClick={() => setShowAllCompatible((v) => !v)}
                  aria-expanded={showAllCompatible}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-full border px-5 text-xs font-medium transition-colors hover:border-[var(--accent)]"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border)',
                    color: 'var(--ink-primary)',
                  }}
                >
                  <span>
                    {showAllCompatible
                      ? 'Show top matches only'
                      : `Show ${visibleTools.length - INITIAL_COMPATIBLE_LIMIT} more compatible tools`}
                  </span>
                  <ChevronDown
                    className={`h-4 w-4 transition-transform ${showAllCompatible ? 'rotate-180' : ''}`}
                    style={{ color: 'var(--ink-muted)' }}
                    aria-hidden="true"
                  />
                </button>
              </div>
            )}

            {isDefaultAllCatalog && specializedTools.length > 0 && (
              <div className="flex justify-center pt-2">
                <button
                  type="button"
                  onClick={() => setShowAllSpecialized((v) => !v)}
                  aria-expanded={showAllSpecialized}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-full border px-5 text-xs font-medium transition-colors hover:border-[var(--accent)]"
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
