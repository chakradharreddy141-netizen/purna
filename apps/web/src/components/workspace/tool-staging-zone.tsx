'use client';

import type { ToolConfig } from '@purna/core';
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeftRight,
  ArrowUp,
  FileText,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import { useCallback, useRef, useState } from 'react';
import { FilePreviewThumb } from '@/components/file-preview-thumb';
import type { StagedInputItem } from '@/lib/pipe-store';
import { HERO_SAMPLES, sampleKindForTool, type SampleFileKind } from '@/lib/sample-files';
import { formatMimeChip, handleTabListKeyDown, useDropZoneDrag } from '@/lib/ui-a11y';
import { formatBytes } from '@/lib/worker-client';

interface ToolStagingZoneProps {
  tool: ToolConfig;
  isDualSlot: boolean;
  stagedItems: StagedInputItem[];
  rawPasteText: string;
  inputMode: 'files' | 'paste';
  slotAItem: StagedInputItem | null;
  slotBItem: StagedInputItem | null;
  slotAText: string;
  slotBText: string;
  onInputModeChange: (mode: 'files' | 'paste') => void;
  onRawPasteTextChange: (text: string) => void;
  onAddFiles: (files: FileList | null) => Promise<void>;
  onLoadSample?: (kind: SampleFileKind) => Promise<void>;
  onMoveItem: (index: number, delta: -1 | 1) => void;
  onRemoveItem: (id: string) => void;
  onAssignSlotFile: (slot: 'A' | 'B', files: FileList | null) => Promise<void>;
  onClearSlotItem: (slot: 'A' | 'B') => void;
  onSetSlotText: (slot: 'A' | 'B', text: string) => void;
  onSwapDualSlots: () => void;
}

function WorkspaceFileRow({
  item,
  idx,
  total,
  onMoveItem,
  onRemoveItem,
}: {
  item: StagedInputItem;
  idx: number;
  total: number;
  onMoveItem: (index: number, delta: -1 | 1) => void;
  onRemoveItem: (id: string) => void;
}) {
  const [metaText, setMetaText] = useState<string | null>(null);

  return (
    <div
      className="flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5"
      style={{
        backgroundColor: 'var(--bg-muted)',
        borderColor: 'var(--border)',
      }}
    >
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <FilePreviewThumb item={item} size="sm" onMetaResolved={setMetaText} />
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate text-sm font-medium" style={{ color: 'var(--ink-primary)' }}>
              {item.name}
            </span>
            <span
              className="rounded-md px-1.5 py-0.5 font-mono text-xs"
              style={{
                backgroundColor: 'var(--bg-surface)',
                color: 'var(--ink-secondary)',
              }}
              title={item.detected.mime}
            >
              {formatMimeChip(item.detected.mime)}
            </span>
            <span className="font-mono text-xs tabular-nums" style={{ color: 'var(--ink-muted)' }}>
              {formatBytes(item.size)}
            </span>
            {metaText && (
              <span className="font-mono text-xs tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                · {metaText}
              </span>
            )}
            {item.sourceLabel === 'piped' && (
              <span
                className="rounded-full px-2 py-0.5 text-xs font-medium"
                style={{
                  backgroundColor: 'var(--accent-soft)',
                  color: 'var(--accent)',
                }}
              >
                From previous step
              </span>
            )}
          </div>

          {item.detected.extensionMismatch && (
            <p
              className="inline-flex items-center gap-1 text-xs"
              style={{ color: 'var(--status-cloud-ink)' }}
            >
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>
                Extension .{item.detected.declaredExtension} is actually .{item.detected.extension}
              </span>
            </p>
          )}
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1">
        {total > 1 && (
          <>
            <button
              type="button"
              onClick={() => onMoveItem(idx, -1)}
              disabled={idx === 0}
              className="inline-flex h-10 w-10 items-center justify-center rounded-lg border disabled:opacity-35 sm:h-9 sm:w-9"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border)',
                color: 'var(--ink-secondary)',
              }}
              aria-label={`Move ${item.name} up`}
            >
              <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => onMoveItem(idx, 1)}
              disabled={idx === total - 1}
              className="inline-flex h-10 w-10 items-center justify-center rounded-lg border disabled:opacity-35 sm:h-9 sm:w-9"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border)',
                color: 'var(--ink-secondary)',
              }}
              aria-label={`Move ${item.name} down`}
            >
              <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </>
        )}
        <button
          type="button"
          onClick={() => onRemoveItem(item.id)}
          className="inline-flex h-10 w-10 items-center justify-center rounded-lg hover:bg-[var(--bg-surface)] sm:h-9 sm:w-9"
          style={{ color: 'var(--ink-muted)' }}
          aria-label={`Remove ${item.name}`}
        >
          <Trash2 className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

export function ToolStagingZone({
  tool,
  isDualSlot,
  stagedItems,
  rawPasteText,
  inputMode,
  slotAItem,
  slotBItem,
  slotAText,
  slotBText,
  onInputModeChange,
  onRawPasteTextChange,
  onAddFiles,
  onLoadSample,
  onMoveItem,
  onRemoveItem,
  onAssignSlotFile,
  onClearSlotItem,
  onSetSlotText,
  onSwapDualSlots,
}: ToolStagingZoneProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const slotAInputRef = useRef<HTMLInputElement | null>(null);
  const slotBInputRef = useRef<HTMLInputElement | null>(null);
  const [dragSlot, setDragSlot] = useState<'A' | 'B' | null>(null);
  const [loadingSample, setLoadingSample] = useState(false);

  const handleDroppedFiles = useCallback(
    (files: FileList | null) => {
      void onAddFiles(files);
    },
    [onAddFiles],
  );
  const { dragging, onDragEnter, onDragOver, onDragLeave, onDrop } = useDropZoneDrag(handleDroppedFiles);

  const acceptedSummary = tool.acceptedInputs.slice(0, 6).map(formatMimeChip).join(', ');
  const acceptedOverflow = tool.acceptedInputs.length > 6 ? ` +${tool.acceptedInputs.length - 6} more` : '';
  const suggestedSampleKind = tool.inputSlots.min === 1 ? sampleKindForTool(tool) : null;
  const suggestedSample = suggestedSampleKind
    ? HERO_SAMPLES.find((s) => s.kind === suggestedSampleKind)
    : null;

  if (isDualSlot) {
    return (
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="font-display text-sm font-semibold">Inputs to compare</h2>
          <button
            type="button"
            onClick={onSwapDualSlots}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-md border px-3 text-xs font-medium whitespace-nowrap transition-colors hover:bg-[var(--bg-muted)] sm:min-h-[36px] sm:px-2.5"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border)',
              color: 'var(--ink-secondary)',
            }}
          >
            <ArrowLeftRight className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Swap A / B</span>
          </button>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          {(['A', 'B'] as const).map((slot) => {
            const item = slot === 'A' ? slotAItem : slotBItem;
            const text = slot === 'A' ? slotAText : slotBText;
            const label = tool.inputSlots.labels?.[slot === 'A' ? 0 : 1] ?? `Input ${slot}`;
            const ref = slot === 'A' ? slotAInputRef : slotBInputRef;

            return (
              <div
                key={slot}
                onDragEnter={(e) => {
                  e.preventDefault();
                  setDragSlot(slot);
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  if (dragSlot !== slot) setDragSlot(slot);
                }}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                    setDragSlot((prev) => (prev === slot ? null : prev));
                  }
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragSlot(null);
                  void onAssignSlotFile(slot, e.dataTransfer.files);
                }}
                className="flex flex-col gap-3 rounded-lg border p-4 transition-colors"
                style={{
                  backgroundColor: dragSlot === slot ? 'var(--accent-soft)' : 'var(--bg-surface)',
                  borderColor: dragSlot === slot ? 'var(--accent)' : 'var(--border)',
                }}
              >
                <input
                  ref={ref}
                  type="file"
                  className="sr-only"
                  aria-label={`Choose file for ${label}`}
                  onChange={(e) => {
                    void onAssignSlotFile(slot, e.target.files);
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
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded border px-3 text-xs font-medium whitespace-nowrap hover:bg-[var(--bg-muted)] sm:min-h-[34px] sm:px-2.5"
                    style={{
                      borderColor: 'var(--border)',
                      color: 'var(--ink-secondary)',
                    }}
                  >
                    <Upload className="h-3.5 w-3.5" aria-hidden="true" />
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
                        <span
                          className="font-mono text-[11px]"
                          style={{ color: 'var(--ink-secondary)' }}
                          title={item.detected.mime}
                        >
                          {formatMimeChip(item.detected.mime)}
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
                            from previous step
                          </span>
                        )}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => onClearSlotItem(slot)}
                      className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded hover:bg-[var(--bg-surface)]"
                      style={{ color: 'var(--ink-muted)' }}
                      aria-label={`Clear ${label}`}
                    >
                      <Trash2 className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>
                ) : (
                  <textarea
                    value={text}
                    onChange={(e) => onSetSlotText(slot, e.target.value)}
                    rows={6}
                    aria-label={`Paste ${label} text`}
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
    );
  }

  return (
    <section
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      className="purna-card space-y-4 p-4 sm:p-5"
      style={{
        backgroundColor: dragging ? 'var(--accent-soft)' : 'var(--bg-surface)',
        borderColor: dragging ? 'var(--accent)' : 'var(--border)',
      }}
    >
      <input
        ref={fileInputRef}
        type="file"
        multiple={tool.inputSlots.max > 1}
        className="sr-only"
        aria-label="Upload input file"
        onChange={(e) => {
          void onAddFiles(e.target.files);
          e.target.value = '';
        }}
      />

      <div className="flex flex-wrap items-center justify-between gap-2">
        {tool.supportsRawTextInput ? (
          <div
            role="tablist"
            aria-label="Input mode"
            onKeyDown={handleTabListKeyDown}
            className="flex items-center gap-1 rounded-full border p-0.5"
            style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-muted)' }}
          >
            <button
              type="button"
              role="tab"
              aria-selected={inputMode === 'files'}
              tabIndex={inputMode === 'files' ? 0 : -1}
              onClick={() => onInputModeChange('files')}
              className="min-h-[40px] rounded-full px-3.5 text-xs font-medium whitespace-nowrap transition-colors sm:min-h-[34px]"
              style={{
                backgroundColor: inputMode === 'files' ? 'var(--bg-surface)' : 'transparent',
                color: inputMode === 'files' ? 'var(--ink-primary)' : 'var(--ink-muted)',
              }}
            >
              Upload file{tool.inputSlots.max > 1 ? 's' : ''}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={inputMode === 'paste'}
              tabIndex={inputMode === 'paste' ? 0 : -1}
              onClick={() => onInputModeChange('paste')}
              className="min-h-[40px] rounded-full px-3.5 text-xs font-medium whitespace-nowrap transition-colors sm:min-h-[34px]"
              style={{
                backgroundColor: inputMode === 'paste' ? 'var(--bg-surface)' : 'transparent',
                color: inputMode === 'paste' ? 'var(--ink-primary)' : 'var(--ink-muted)',
              }}
            >
              Paste text
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <h2 className="font-display text-sm font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {tool.inputSlots.max > 1 ? 'Your files' : 'Your file'}
            </h2>
            {tool.inputSlots.max > 1 && (
              <span
                className="rounded-full px-2 py-0.5 text-xs"
                style={{ backgroundColor: 'var(--bg-muted)', color: 'var(--ink-muted)' }}
              >
                {stagedItems.length > 0
                  ? `${stagedItems.length} of ${tool.inputSlots.max} added`
                  : `Up to ${tool.inputSlots.max}`}
              </span>
            )}
          </div>
        )}

        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-full border px-3.5 text-xs font-medium whitespace-nowrap transition-colors hover:border-[var(--accent)] hover:bg-[var(--bg-muted)] sm:min-h-[36px]"
          style={{
            borderColor: 'var(--border)',
            color: 'var(--ink-primary)',
          }}
        >
          <Upload className="h-3.5 w-3.5" aria-hidden="true" />
          <span>
            {tool.inputSlots.max > 1
              ? stagedItems.length > 0
                ? 'Add more'
                : 'Choose files'
              : stagedItems.length > 0
                ? 'Replace file'
                : 'Choose file'}
          </span>
        </button>
      </div>

      {inputMode === 'paste' && stagedItems.length === 0 ? (
        <textarea
          value={rawPasteText}
          onChange={(e) => onRawPasteTextChange(e.target.value)}
          rows={8}
          aria-label="Paste input text"
          placeholder="Paste text, CSV, JSON, YAML, XML, SVG, or Markdown here..."
          className="w-full rounded-md border p-3 font-mono text-xs leading-relaxed"
          style={{
            backgroundColor: 'var(--bg-canvas)',
            borderColor: 'var(--border)',
            color: 'var(--ink-primary)',
          }}
        />
      ) : stagedItems.length === 0 ? (
        <div className="space-y-2.5">
          <div
            onClick={() => fileInputRef.current?.click()}
            role="button"
            tabIndex={0}
            aria-label={`Drop ${tool.inputSlots.max > 1 ? `up to ${tool.inputSlots.max} files` : 'a file'} here or press Enter to browse`}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                fileInputRef.current?.click();
              }
            }}
            className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border border-dashed px-4 py-10 text-center transition-colors hover:border-[var(--accent)]"
            style={{
              borderColor: dragging ? 'var(--accent)' : 'var(--border-strong)',
              backgroundColor: dragging ? 'var(--accent-soft)' : 'var(--bg-canvas)',
            }}
          >
            <div
              className="inline-flex h-11 w-11 items-center justify-center rounded-full"
              style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
            >
              <FileText className="h-5 w-5" aria-hidden="true" />
            </div>
            <p className="text-sm font-medium" style={{ color: 'var(--ink-primary)' }}>
              {dragging
                ? 'Release to add files here'
                : `Drop ${tool.inputSlots.max > 1 ? `up to ${tool.inputSlots.max} files` : 'a file'} here, or click to choose`}
            </p>
            <p
              className="text-xs"
              style={{ color: 'var(--ink-muted)' }}
              title={tool.acceptedInputs.join(', ')}
            >
              Works with: <span className="font-mono">{acceptedSummary}{acceptedOverflow}</span>
            </p>
          </div>

          {suggestedSample && onLoadSample && (
            <div className="flex justify-center">
              <button
                type="button"
                disabled={loadingSample}
                onClick={() => {
                  setLoadingSample(true);
                  void onLoadSample(suggestedSample.kind).finally(() => setLoadingSample(false));
                }}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border px-3.5 text-xs font-medium transition-colors hover:border-[var(--accent)]"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border)',
                  color: 'var(--ink-secondary)',
                }}
                data-testid="workspace-load-sample-btn"
              >
                <Sparkles className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} aria-hidden="true" />
                <span>{loadingSample ? 'Loading sample…' : `Try with ${suggestedSample.label}`}</span>
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-2" data-testid="staging-grid">
          {stagedItems.map((item, idx) => (
            <WorkspaceFileRow
              key={item.id}
              item={item}
              idx={idx}
              total={stagedItems.length}
              onMoveItem={onMoveItem}
              onRemoveItem={onRemoveItem}
            />
          ))}
        </div>
      )}
    </section>
  );
}
