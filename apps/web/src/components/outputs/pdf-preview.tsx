'use client';

import type { PdfPreviewData } from '@purna/core';
import { ChevronLeft, ChevronRight, FileCheck2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { renderPdfSinglePage, renderPdfThumbnails, type RenderedPdfPage } from '@/lib/pdf-thumbnails';
import { formatBytes } from '@/lib/worker-client';

interface ThumbState {
  source: ArrayBuffer;
  pages: RenderedPdfPage[];
}

interface PageImageState {
  source: ArrayBuffer;
  pageNumber: number;
  url: string;
}

export function PdfPreview({
  data,
  outputBytes,
}: {
  data: PdfPreviewData;
  outputBytes?: ArrayBuffer;
}) {
  const [thumbState, setThumbState] = useState<ThumbState | null>(null);
  const [pageSel, setPageSel] = useState<{ source: ArrayBuffer; page: number } | null>(null);
  const [imageState, setImageState] = useState<PageImageState | null>(null);

  const delta =
    data.originalByteSize > 0
      ? Math.round(((data.outputByteSize - data.originalByteSize) / data.originalByteSize) * 100)
      : 0;

  useEffect(() => {
    let cancelled = false;
    if (!outputBytes || outputBytes.byteLength === 0) return;

    void renderPdfThumbnails(outputBytes, { maxPages: 16, scale: 0.3 })
      .then((bundle) => {
        if (!cancelled) {
          setThumbState({ source: outputBytes, pages: bundle.pages });
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [outputBytes]);

  const pages = outputBytes && thumbState?.source === outputBytes ? thumbState.pages : [];
  const loadingThumbs = Boolean(outputBytes && outputBytes.byteLength > 0 && thumbState?.source !== outputBytes);
  const activePage = outputBytes && pageSel?.source === outputBytes ? pageSel.page : 1;

  useEffect(() => {
    let cancelled = false;
    if (!outputBytes || outputBytes.byteLength === 0 || pages.length === 0) return;

    void renderPdfSinglePage(outputBytes, activePage, 1.15)
      .then((url) => {
        if (!cancelled) {
          setImageState({ source: outputBytes, pageNumber: activePage, url });
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [outputBytes, activePage, pages.length]);

  const activeThumbFallback = pages.find((p) => p.pageNumber === activePage)?.dataUrl ?? null;
  const activeImageUrl =
    outputBytes && imageState?.source === outputBytes && imageState.pageNumber === activePage
      ? imageState.url
      : activeThumbFallback;

  const totalRenderedCount = pages.length || data.pageCount;

  const selectPage = (nextPage: number) => {
    if (!outputBytes) return;
    const bounded = Math.min(Math.max(1, nextPage), totalRenderedCount);
    setPageSel({ source: outputBytes, page: bounded });
  };

  return (
    <div
      className="overflow-hidden rounded-lg border"
      style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border)' }}
      data-testid="pdf-live-preview"
    >
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3"
        style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-muted)' }}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <FileCheck2 className="h-4 w-4 shrink-0" style={{ color: 'var(--accent)' }} aria-hidden="true" />
          <span className="truncate text-xs font-medium" style={{ color: 'var(--ink-primary)' }}>
            {data.summaryText}
          </span>
        </div>

        <div
          className="flex flex-wrap items-center gap-2.5 font-mono text-xs tabular-nums"
          style={{ color: 'var(--ink-muted)' }}
        >
          <span>
            {data.pageCount} {data.pageCount === 1 ? 'page' : 'pages'}
          </span>
          <span>·</span>
          <span>{formatBytes(data.outputByteSize)}</span>
          {delta !== 0 && (
            <span
              className="rounded px-1.5 py-0.5 text-[11px] font-medium"
              style={{
                backgroundColor: delta < 0 ? 'var(--status-local-bg)' : 'var(--bg-surface)',
                color: delta < 0 ? 'var(--status-local-ink)' : 'var(--ink-secondary)',
              }}
            >
              {delta < 0 ? `${Math.abs(delta)}% smaller` : `+${delta}%`}
            </span>
          )}
        </div>
      </div>

      {loadingThumbs && (
        <div className="p-6 text-center text-xs" style={{ color: 'var(--ink-muted)' }}>
          Preparing live page preview...
        </div>
      )}

      {!loadingThumbs && pages.length > 0 && (
        <div className="space-y-4 p-4">
          {activeImageUrl && (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  Page {activePage} of {totalRenderedCount}
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={activePage <= 1}
                    onClick={() => selectPage(activePage - 1)}
                    className="inline-flex h-9 w-9 items-center justify-center rounded border disabled:opacity-35 sm:h-8 sm:w-8"
                    style={{
                      backgroundColor: 'var(--bg-canvas)',
                      borderColor: 'var(--border)',
                      color: 'var(--ink-primary)',
                    }}
                    aria-label="Previous PDF page"
                  >
                    <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    disabled={activePage >= totalRenderedCount}
                    onClick={() => selectPage(activePage + 1)}
                    className="inline-flex h-9 w-9 items-center justify-center rounded border disabled:opacity-35 sm:h-8 sm:w-8"
                    style={{
                      backgroundColor: 'var(--bg-canvas)',
                      borderColor: 'var(--border)',
                      color: 'var(--ink-primary)',
                    }}
                    aria-label="Next PDF page"
                  >
                    <ChevronRight className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
              </div>

              <div
                className="flex max-h-[420px] items-center justify-center overflow-auto rounded-md border p-3"
                style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border)' }}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={activeImageUrl}
                  alt={`Preview of result page ${activePage}`}
                  className="max-h-[380px] w-auto rounded border bg-white object-contain shadow-sm"
                  style={{ borderColor: 'var(--border)' }}
                />
              </div>
            </div>
          )}

          {pages.length > 1 && (
            <div className="no-scrollbar flex items-center gap-2 overflow-x-auto pb-1">
              {pages.map((p) => {
                const selected = p.pageNumber === activePage;
                return (
                  <button
                    key={p.pageNumber}
                    type="button"
                    onClick={() => selectPage(p.pageNumber)}
                    className="flex shrink-0 flex-col items-center gap-1 rounded border p-1.5 transition-colors"
                    style={{
                      backgroundColor: selected ? 'var(--accent-soft)' : 'var(--bg-canvas)',
                      borderColor: selected ? 'var(--accent)' : 'var(--border)',
                    }}
                    aria-label={`View page ${p.pageNumber}`}
                    aria-pressed={selected}
                  >
                    <div className="flex h-16 w-12 items-center justify-center overflow-hidden rounded bg-white">
                      {p.dataUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={p.dataUrl}
                          alt={`Thumbnail page ${p.pageNumber}`}
                          className="h-full w-full object-contain"
                        />
                      ) : (
                        <span className="font-mono text-[10px] text-neutral-500">
                          p.{p.pageNumber}
                        </span>
                      )}
                    </div>
                    <span
                      className="font-mono text-[10px] tabular-nums"
                      style={{ color: selected ? 'var(--accent)' : 'var(--ink-muted)' }}
                    >
                      {p.pageNumber}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
