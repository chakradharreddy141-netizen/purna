'use client';

import { ArrowLeft, ArrowRight, RotateCw, Trash2, Undo2 } from 'lucide-react';
import { useEffect, useState } from 'react';

export interface PdfPageOp {
  index: number;
  rotation: number;
}

interface PageTile {
  id: string;
  originalIndex: number;
  rotation: number;
  removed: boolean;
  thumbDataUrl: string;
}

interface PdfPagesStageProps {
  pdfBytes: ArrayBuffer;
  onChange: (ops: PdfPageOp[]) => void;
}

export function PdfPagesStage({ pdfBytes, onChange }: PdfPagesStageProps) {
  const [tiles, setTiles] = useState<PageTile[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function renderThumbnails() {
      try {
        const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
        pdfjs.GlobalWorkerOptions.workerSrc = '/wasm/pdf/pdf.worker.min.mjs';
        const loadingTask = pdfjs.getDocument({ data: new Uint8Array(pdfBytes.slice(0)) });
        const doc = await loadingTask.promise;
        try {
          const maxThumbs = Math.min(doc.numPages, 30);
          const generated: PageTile[] = [];

          for (let pageNum = 1; pageNum <= maxThumbs; pageNum += 1) {
            if (cancelled) break;
            const page = await doc.getPage(pageNum);
            const viewport = page.getViewport({ scale: 0.35 });
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.ceil(viewport.width));
            canvas.height = Math.max(1, Math.ceil(viewport.height));
            await page.render({ canvas, viewport }).promise;
            generated.push({
              id: `p-${pageNum - 1}`,
              originalIndex: pageNum - 1,
              rotation: 0,
              removed: false,
              thumbDataUrl: canvas.toDataURL('image/png'),
            });
          }

          for (let pageNum = maxThumbs + 1; pageNum <= doc.numPages; pageNum += 1) {
            generated.push({
              id: `p-${pageNum - 1}`,
              originalIndex: pageNum - 1,
              rotation: 0,
              removed: false,
              thumbDataUrl: '',
            });
          }

          if (!cancelled) {
            setTiles(generated);
            setLoading(false);
            setLoadError(null);
            onChange(
              generated.map((t) => ({ index: t.originalIndex, rotation: t.rotation })),
            );
          }
        } finally {
          await loadingTask.destroy();
        }
      } catch (error) {
        if (!cancelled) {
          setLoadError((error as Error).message || 'Could not render PDF page previews.');
          setLoading(false);
        }
      }
    }

    void renderThumbnails();
    return () => {
      cancelled = true;
    };
  }, [pdfBytes, onChange]);

  const commit = (nextTiles: PageTile[]) => {
    setTiles(nextTiles);
    onChange(
      nextTiles
        .filter((t) => !t.removed)
        .map((t) => ({ index: t.originalIndex, rotation: t.rotation })),
    );
  };

  const moveTile = (idx: number, delta: -1 | 1) => {
    const target = idx + delta;
    if (target < 0 || target >= tiles.length) return;
    const next = [...tiles];
    const [item] = next.splice(idx, 1);
    if (item) next.splice(target, 0, item);
    commit(next);
  };

  const rotateTile = (idx: number) => {
    const next = tiles.map((tile, i) =>
      i === idx ? { ...tile, rotation: (tile.rotation + 90) % 360 } : tile,
    );
    commit(next);
  };

  const toggleRemove = (idx: number) => {
    const next = tiles.map((tile, i) =>
      i === idx ? { ...tile, removed: !tile.removed } : tile,
    );
    commit(next);
  };

  if (loading) {
    return (
      <div
        className="rounded-lg border p-4 text-xs"
        style={{ backgroundColor: 'var(--bg-muted)', borderColor: 'var(--border)', color: 'var(--ink-muted)' }}
      >
        Rendering PDF page thumbnails locally...
      </div>
    );
  }

  if (loadError) {
    return (
      <div
        className="rounded-lg border p-4 text-xs"
        style={{ backgroundColor: 'var(--status-cloud-bg)', borderColor: 'var(--border)', color: 'var(--status-cloud-ink)' }}
      >
        Preview unavailable ({loadError}). You can still extract pages using the Page ranges field.
      </div>
    );
  }

  const activeCount = tiles.filter((t) => !t.removed).length;

  return (
    <div
      className="rounded-lg border p-4 space-y-3"
      style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border)' }}
      data-testid="pdf-pages-grid"
    >
      <div className="flex items-center justify-between text-xs">
        <span className="font-medium" style={{ color: 'var(--ink-primary)' }}>
          Visual page organizer
        </span>
        <span className="font-mono tabular-nums" style={{ color: 'var(--ink-muted)' }}>
          {activeCount} / {tiles.length} pages kept
        </span>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
        {tiles.map((tile, idx) => (
          <div
            key={tile.id}
            className="flex flex-col justify-between gap-2 rounded-md border p-2"
            style={{
              backgroundColor: 'var(--bg-muted)',
              borderColor: 'var(--border)',
              opacity: tile.removed ? 0.45 : 1,
            }}
          >
            <div className="relative flex aspect-[3/4] items-center justify-center overflow-hidden rounded border bg-white" style={{ borderColor: 'var(--border)' }}>
              {tile.thumbDataUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={tile.thumbDataUrl}
                  alt={`Page ${tile.originalIndex + 1}`}
                  className="max-h-full max-w-full object-contain transition-transform"
                  style={{ transform: `rotate(${tile.rotation}deg)` }}
                />
              ) : (
                <span className="font-mono text-xs text-neutral-500">
                  Page {tile.originalIndex + 1}
                </span>
              )}
              <span
                className="absolute top-1 left-1 rounded px-1.5 py-0.5 font-mono text-[10px] tabular-nums"
                style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--ink-primary)' }}
              >
                p.{tile.originalIndex + 1}
              </span>
            </div>

            <div className="flex items-center justify-between gap-1">
              <div className="flex items-center gap-0.5">
                <button
                  type="button"
                  onClick={() => moveTile(idx, -1)}
                  disabled={idx === 0}
                  className="inline-flex h-7 w-7 items-center justify-center rounded border disabled:opacity-30"
                  style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border)' }}
                  aria-label={`Move page ${tile.originalIndex + 1} earlier`}
                >
                  <ArrowLeft className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onClick={() => moveTile(idx, 1)}
                  disabled={idx === tiles.length - 1}
                  className="inline-flex h-7 w-7 items-center justify-center rounded border disabled:opacity-30"
                  style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border)' }}
                  aria-label={`Move page ${tile.originalIndex + 1} later`}
                >
                  <ArrowRight className="h-3 w-3" />
                </button>
              </div>

              <div className="flex items-center gap-0.5">
                <button
                  type="button"
                  onClick={() => rotateTile(idx)}
                  className="inline-flex h-7 w-7 items-center justify-center rounded border"
                  style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border)' }}
                  aria-label={`Rotate page ${tile.originalIndex + 1}`}
                >
                  <RotateCw className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onClick={() => toggleRemove(idx)}
                  className="inline-flex h-7 w-7 items-center justify-center rounded border"
                  style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border)' }}
                  aria-label={tile.removed ? `Restore page ${tile.originalIndex + 1}` : `Delete page ${tile.originalIndex + 1}`}
                >
                  {tile.removed ? <Undo2 className="h-3 w-3" /> : <Trash2 className="h-3 w-3" />}
                </button>
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
