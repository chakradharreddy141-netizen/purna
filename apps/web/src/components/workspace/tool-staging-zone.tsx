'use client';

import type { ToolConfig } from '@purna/core';
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeftRight,
  ArrowUp,
  FileText,
  Trash2,
  Upload,
} from 'lucide-react';
import { useRef, type DragEvent } from 'react';
import type { StagedInputItem } from '@/lib/pipe-store';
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
  onMoveItem: (index: number, delta: -1 | 1) => void;
  onRemoveItem: (id: string) => void;
  onAssignSlotFile: (slot: 'A' | 'B', files: FileList | null) => Promise<void>;
  onClearSlotItem: (slot: 'A' | 'B') => void;
  onSetSlotText: (slot: 'A' | 'B', text: string) => void;
  onSwapDualSlots: () => void;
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

  const handleDropSingleOrMulti = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    void onAddFiles(event.dataTransfer.files);
  };

  if (isDualSlot) {
    return (
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="font-display text-sm font-semibold">Inputs to compare</h2>
          <button
            type="button"
            onClick={onSwapDualSlots}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium whitespace-nowrap transition-colors hover:bg-[var(--bg-muted)]"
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
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  void onAssignSlotFile(slot, e.dataTransfer.files);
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
                    className="inline-flex min-h-[34px] items-center gap-1.5 rounded border px-2.5 text-xs font-medium whitespace-nowrap hover:bg-[var(--bg-muted)]"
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
                      onClick={() => onClearSlotItem(slot)}
                      className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded hover:bg-[var(--bg-surface)]"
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
      onDragOver={(e) => e.preventDefault()}
      onDrop={handleDropSingleOrMulti}
      className="space-y-4 rounded-lg border p-4 sm:p-5"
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
          void onAddFiles(e.target.files);
          e.target.value = '';
        }}
      />

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          role="tablist"
          aria-label="Input mode"
          className="flex items-center gap-1 rounded-md border p-0.5"
          style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-muted)' }}
        >
          <button
            type="button"
            role="tab"
            aria-selected={inputMode === 'files'}
            onClick={() => onInputModeChange('files')}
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
              role="tab"
              aria-selected={inputMode === 'paste'}
              onClick={() => onInputModeChange('paste')}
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
          <Upload className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{stagedItems.length > 0 && tool.inputSlots.max > 1 ? 'Add files' : 'Browse file'}</span>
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
          className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-md border border-dashed px-4 py-10 text-center transition-colors hover:border-[var(--accent)]"
          style={{
            borderColor: 'var(--border-strong)',
            backgroundColor: 'var(--bg-canvas)',
          }}
        >
          <FileText className="h-5 w-5" style={{ color: 'var(--ink-muted)' }} aria-hidden="true" />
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
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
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
                      onClick={() => onMoveItem(idx, -1)}
                      disabled={idx === 0}
                      className="inline-flex h-8 w-8 items-center justify-center rounded border disabled:opacity-30"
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
                      disabled={idx === stagedItems.length - 1}
                      className="inline-flex h-8 w-8 items-center justify-center rounded border disabled:opacity-30"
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
                  className="inline-flex h-8 w-8 items-center justify-center rounded hover:bg-[var(--bg-surface)]"
                  style={{ color: 'var(--ink-muted)' }}
                  aria-label={`Remove ${item.name}`}
                >
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
