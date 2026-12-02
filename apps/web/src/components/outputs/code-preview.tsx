'use client';

import type { CodePreviewData } from '@purna/core';
import { Check, Copy } from 'lucide-react';
import { useState } from 'react';
import { HtmlRichPreview, MarkdownRichPreview } from '@/lib/rich-preview';
import { handleTabListKeyDown } from '@/lib/ui-a11y';
import { formatBytes } from '@/lib/worker-client';

export function CodePreview({ data }: { data: CodePreviewData }) {
  const [copied, setCopied] = useState(false);
  const fmt = data.targetFormat.toLowerCase();
  const supportsRich = fmt === 'html' || fmt === 'markdown' || fmt === 'md';
  const [viewMode, setViewMode] = useState<'preview' | 'source'>(() => (supportsRich ? 'preview' : 'source'));

  const handleCopy = async () => {
    await navigator.clipboard.writeText(data.text);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1400);
  };

  return (
    <div
      className="overflow-hidden rounded-lg border"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border)',
      }}
    >
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5 text-xs"
        style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-muted)' }}
      >
        <div className="flex flex-wrap items-center gap-2 font-mono tabular-nums" style={{ color: 'var(--ink-secondary)' }}>
          <span>
            {data.sourceFormat.toUpperCase()} -&gt; {data.targetFormat.toUpperCase()}
          </span>
          <span>·</span>
          <span>{data.lineCount} lines</span>
          <span>·</span>
          <span>{formatBytes(data.byteSize)}</span>
        </div>

        <div className="flex items-center gap-2">
          {supportsRich && (
            <div
              role="tablist"
              aria-label="Preview mode"
              onKeyDown={handleTabListKeyDown}
              className="flex items-center gap-0.5 rounded border p-0.5"
              style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-canvas)' }}
            >
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === 'preview'}
                tabIndex={viewMode === 'preview' ? 0 : -1}
                onClick={() => setViewMode('preview')}
                className="min-h-[30px] rounded px-2.5 text-[11px] font-medium"
                style={{
                  backgroundColor: viewMode === 'preview' ? 'var(--bg-surface)' : 'transparent',
                  color: viewMode === 'preview' ? 'var(--ink-primary)' : 'var(--ink-muted)',
                }}
              >
                Preview
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === 'source'}
                tabIndex={viewMode === 'source' ? 0 : -1}
                onClick={() => setViewMode('source')}
                className="min-h-[30px] rounded px-2.5 text-[11px] font-medium"
                style={{
                  backgroundColor: viewMode === 'source' ? 'var(--bg-surface)' : 'transparent',
                  color: viewMode === 'source' ? 'var(--ink-primary)' : 'var(--ink-muted)',
                }}
              >
                Source
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={() => void handleCopy()}
            className="inline-flex min-h-[34px] items-center gap-1.5 rounded border px-2.5 text-xs font-medium whitespace-nowrap transition-colors hover:border-[var(--border-strong)]"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border)',
              color: 'var(--ink-primary)',
            }}
          >
            {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
            <span>{copied ? 'Copied' : 'Copy'}</span>
          </button>
        </div>
      </div>

      {supportsRich && viewMode === 'preview' ? (
        <div className="max-h-[460px] overflow-auto p-5" data-testid="rich-document-preview">
          {fmt === 'html' ? <HtmlRichPreview html={data.text} /> : <MarkdownRichPreview markdown={data.text} />}
        </div>
      ) : (
        <pre
          className="max-h-[420px] overflow-auto p-4 font-mono text-xs leading-relaxed"
          style={{ color: 'var(--ink-primary)' }}
        >
          <code>{data.text}</code>
        </pre>
      )}
    </div>
  );
}
