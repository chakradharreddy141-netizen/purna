'use client';

import { ArrowLeft, ArrowRight, FileText, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { renderPdfThumbnails } from '@/lib/pdf-thumbnails';
import type { StagedInputItem } from '@/lib/pipe-store';
import { formatBytes } from '@/lib/worker-client';

interface PdfDocSummary {
  pageCount: number;
  coverUrl: string;
}

interface PdfDocumentsStageProps {
  items: StagedInputItem[];
  onMoveItem: (index: number, delta: -1 | 1) => void;
  onRemoveItem: (id: string) => void;
}

/** Visual multi-PDF document cards with page thumbnails for visual merge ordering before export. */
export function PdfDocumentsStage({
  items,
  onMoveItem,
  onRemoveItem,
}: PdfDocumentsStageProps) {
  const [summaries, setSummaries] = useState<Map<ArrayBuffer, PdfDocSummary>>(new Map());

  useEffect(() => {
    let cancelled = false;

    for (const item of items) {
      const buf = item.bytes;
      if (!buf || summaries.has(buf)) continue;

      void renderPdfThumbnails(buf, { maxPages: 1, scale: 0.3 })
        .then((bundle) => {
          if (cancelled) return;
          setSummaries((prev) => {
            if (prev.has(buf)) return prev;
            const next = new Map(prev);
            next.set(buf, {
              pageCount: bundle.pageCount,
              coverUrl: bundle.pages[0]?.dataUrl ?? '',
            });
            return next;
          });
        })
        .catch(() => {});
    }

    return () => {
      cancelled = true;
    };
  }, [items, summaries]);

  if (items.length === 0) return null;

  const totalPages = items.reduce((sum, item) => {
    const info = item.bytes ? summaries.get(item.bytes) : undefined;
    return sum + (info?.pageCount ?? 0);
  }, 0);

  return (
    <section
      className="space-y-3 rounded-lg border p-4"
      style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border)' }}
      data-testid="pdf-documents-stage"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="font-medium" style={{ color: 'var(--ink-primary)' }}>
          Document merge order
        </span>
        <span className="font-mono tabular-nums" style={{ color: 'var(--ink-muted)' }}>
          {items.length} {items.length === 1 ? 'document' : 'documents'}
          {totalPages > 0 ? ` · ${totalPages} total pages` : ''}
        </span>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
        {items.map((item, idx) => {
          const info = item.bytes ? summaries.get(item.bytes) : undefined;
          return (
            <div
              key={item.id}
              className="flex flex-col justify-between gap-2 rounded-md border p-2.5"
              style={{ backgroundColor: 'var(--bg-muted)', borderColor: 'var(--border)' }}
            >
              <div
                className="relative flex aspect-[3/4] items-center justify-center overflow-hidden rounded border bg-white"
                style={{ borderColor: 'var(--border)' }}
              >
                {info?.coverUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={info.coverUrl}
                    alt={`First page of ${item.name}`}
                    className="max-h-full max-w-full object-contain"
                  />
                ) : (
                  <FileText className="h-6 w-6 text-neutral-400" aria-hidden="true" />
                )}
                <span
                  className="absolute top-1.5 left-1.5 rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums"
                  style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-ink)' }}
                >
                  #{idx + 1}
                </span>
                {info && (
                  <span
                    className="absolute right-1.5 bottom-1.5 rounded px-1.5 py-0.5 font-mono text-[10px] tabular-nums"
                    style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--ink-primary)' }}
                  >
                    {info.pageCount}p
                  </span>
                )}
              </div>

              <div className="min-w-0 space-y-0.5">
                <p className="truncate text-xs font-medium" style={{ color: 'var(--ink-primary)' }} title={item.name}>
                  {item.name}
                </p>
                <p className="font-mono text-[10px] tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                  {formatBytes(item.size)}
                </p>
              </div>

              <div className="flex items-center justify-between gap-1">
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => onMoveItem(idx, -1)}
                    disabled={idx === 0}
                    className="inline-flex h-9 w-9 items-center justify-center rounded border disabled:opacity-35 sm:h-8 sm:w-8"
                    style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border)' }}
                    aria-label={`Move ${item.name} earlier`}
                  >
                    <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onMoveItem(idx, 1)}
                    disabled={idx === items.length - 1}
                    className="inline-flex h-9 w-9 items-center justify-center rounded border disabled:opacity-35 sm:h-8 sm:w-8"
                    style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border)' }}
                    aria-label={`Move ${item.name} later`}
                  >
                    <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => onRemoveItem(item.id)}
                  className="inline-flex h-9 w-9 items-center justify-center rounded border sm:h-8 sm:w-8"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border)',
                    color: 'var(--ink-muted)',
                  }}
                  aria-label={`Remove ${item.name}`}
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
