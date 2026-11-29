'use client';

import type { CodePreviewData } from '@purna/core';
import { Check, Copy } from 'lucide-react';
import { useState } from 'react';
import { formatBytes } from '@/lib/worker-client';

export function CodePreview({ data }: { data: CodePreviewData }) {
  const [copied, setCopied] = useState(false);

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
        <div className="flex items-center gap-2 font-mono tabular-nums" style={{ color: 'var(--ink-secondary)' }}>
          <span>
            {data.sourceFormat.toUpperCase()} -&gt; {data.targetFormat.toUpperCase()}
          </span>
          <span>·</span>
          <span>{data.lineCount} lines</span>
          <span>·</span>
          <span>{formatBytes(data.byteSize)}</span>
        </div>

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

      <pre
        className="max-h-[420px] overflow-auto p-4 font-mono text-xs leading-relaxed"
        style={{ color: 'var(--ink-primary)' }}
      >
        <code>{data.text}</code>
      </pre>
    </div>
  );
}
