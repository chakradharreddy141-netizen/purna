'use client';

import type { ChecksumPreviewData } from '@purna/core';
import { Check, CheckCircle2, Copy, XCircle } from 'lucide-react';
import { useState } from 'react';
import { formatBytes } from '@/lib/worker-client';

export function HashPreview({ data }: { data: ChecksumPreviewData }) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const copyHash = async (key: string, value: string) => {
    await navigator.clipboard.writeText(value);
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey(null), 1200);
  };

  return (
    <div className="space-y-3">
      {data.verificationStatus !== 'none' && (
        <div
          className="flex items-center gap-2.5 rounded-lg border px-4 py-3 text-sm font-medium"
          style={{
            backgroundColor:
              data.verificationStatus === 'match'
                ? 'var(--status-local-bg)'
                : 'var(--status-danger-bg)',
            color:
              data.verificationStatus === 'match'
                ? 'var(--status-local-ink)'
                : 'var(--status-danger-ink)',
            borderColor: 'var(--border)',
          }}
          data-testid="hash-verification-banner"
        >
          {data.verificationStatus === 'match' ? (
            <>
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>Expected hash verified. Digest matches computed file checksum.</span>
            </>
          ) : (
            <>
              <XCircle className="h-4 w-4 shrink-0" />
              <span>Checksum mismatch. Expected digest does not match any computed algorithm.</span>
            </>
          )}
        </div>
      )}

      <div className="space-y-3">
        {data.items.map((item, idx) => (
          <div
            key={`${item.name}-${idx}`}
            className="overflow-hidden rounded-lg border"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border)',
            }}
          >
            <div
              className="flex items-center justify-between gap-2 border-b px-4 py-2.5 text-xs"
              style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-muted)' }}
            >
              <span className="font-medium truncate" style={{ color: 'var(--ink-primary)' }}>
                {item.name}
              </span>
              <span className="font-mono tabular-nums shrink-0" style={{ color: 'var(--ink-muted)' }}>
                {formatBytes(item.byteSize)}
              </span>
            </div>

            <div className="divide-y" style={{ borderColor: 'var(--border)' }}>
              {Object.entries(item.hashes).map(([algo, digest]) => {
                if (!digest) return null;
                const copyId = `${idx}-${algo}`;
                const isMatched = item.matchedAlgorithm === algo;
                return (
                  <div
                    key={algo}
                    className="flex flex-col gap-1.5 px-4 py-2.5 sm:flex-row sm:items-center sm:justify-between"
                    style={{
                      borderColor: 'var(--border)',
                      backgroundColor: isMatched ? 'var(--status-local-bg)' : undefined,
                    }}
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-2">
                        <span
                          className="font-mono text-[11px] font-medium"
                          style={{ color: 'var(--ink-muted)' }}
                        >
                          {algo}
                        </span>
                        {isMatched && (
                          <span
                            className="font-mono text-[11px] font-medium"
                            style={{ color: 'var(--status-local-ink)' }}
                          >
                            MATCH
                          </span>
                        )}
                      </div>
                      <p
                        className="break-all font-mono text-xs tabular-nums"
                        style={{ color: 'var(--ink-primary)' }}
                      >
                        {digest}
                      </p>
                    </div>

                    <button
                      type="button"
                      onClick={() => void copyHash(copyId, digest)}
                      className="inline-flex min-h-[34px] shrink-0 items-center gap-1.5 self-start rounded border px-2.5 text-xs whitespace-nowrap sm:self-center"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--border)',
                        color: 'var(--ink-secondary)',
                      }}
                    >
                      {copiedKey === copyId ? (
                        <Check className="h-3.5 w-3.5" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                      <span>{copiedKey === copyId ? 'Copied' : 'Copy'}</span>
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
