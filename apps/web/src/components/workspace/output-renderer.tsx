'use client';

import type { WorkerOutputArtifact } from '@purna/core';
import { Download } from 'lucide-react';
import { ChainingBar } from '@/components/chaining-bar';
import { ArchivePreview } from '@/components/outputs/archive-preview';
import { CodePreview } from '@/components/outputs/code-preview';
import { DiffPreview } from '@/components/outputs/diff-preview';
import { FilePreview } from '@/components/outputs/file-preview';
import { HashPreview } from '@/components/outputs/hash-preview';
import { ImageComparePreview } from '@/components/outputs/image-compare-preview';
import { MediaPreview } from '@/components/outputs/media-preview';
import { PdfPreview } from '@/components/outputs/pdf-preview';
import { TablePreview } from '@/components/outputs/table-preview';
import { downloadArtifact } from '@/lib/worker-client';

interface OutputRendererProps {
  outputs: WorkerOutputArtifact[];
  durationMs: number | null;
  toolId: string;
  onSelectiveArchiveExtract?: (entryPath: string) => Promise<void>;
}

export function OutputRenderer({
  outputs,
  durationMs,
  toolId,
  onSelectiveArchiveExtract,
}: OutputRendererProps) {
  if (outputs.length === 0) return null;

  return (
    <section className="space-y-6" data-testid="workspace-output">
      {outputs.map((artifact) => (
        <div key={artifact.id} className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <h2 className="font-display text-base font-semibold">Output</h2>
              <span
                className="rounded px-2 py-0.5 font-mono text-xs"
                style={{
                  backgroundColor: 'var(--bg-muted)',
                  color: 'var(--ink-secondary)',
                }}
              >
                {artifact.filename}
              </span>
              {durationMs !== null && (
                <span className="font-mono text-xs tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                  {durationMs} ms
                </span>
              )}
            </div>

            <button
              type="button"
              onClick={() => downloadArtifact(artifact)}
              className="inline-flex min-h-[40px] items-center gap-2 rounded-md border px-3.5 text-xs font-medium whitespace-nowrap transition-colors hover:border-[var(--accent)]"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border)',
                color: 'var(--ink-primary)',
              }}
            >
              <Download className="h-4 w-4" style={{ color: 'var(--accent)' }} aria-hidden="true" />
              <span>Download {artifact.filename}</span>
            </button>
          </div>

          {artifact.previewKind === 'code' && <CodePreview data={artifact.previewData} />}
          {artifact.previewKind === 'checksum' && <HashPreview data={artifact.previewData} />}
          {artifact.previewKind === 'diff' && <DiffPreview data={artifact.previewData} />}
          {artifact.previewKind === 'pdf' && <PdfPreview data={artifact.previewData} />}
          {artifact.previewKind === 'image' && (
            <ImageComparePreview
              data={artifact.previewData}
              outputBytes={artifact.bytes}
              outputMime={artifact.mime}
            />
          )}
          {artifact.previewKind === 'table' && <TablePreview data={artifact.previewData} />}
          {artifact.previewKind === 'archive' && (
            <ArchivePreview
              data={artifact.previewData}
              onExtractEntry={toolId === 'archive-inspector' ? onSelectiveArchiveExtract : undefined}
            />
          )}
          {artifact.previewKind === 'media' && (
            <MediaPreview
              data={artifact.previewData}
              outputBytes={artifact.bytes}
              outputMime={artifact.mime}
            />
          )}
          {artifact.previewKind === 'file' && <FilePreview data={artifact.previewData} />}

          <ChainingBar artifact={artifact} currentToolId={toolId} />
        </div>
      ))}
    </section>
  );
}
