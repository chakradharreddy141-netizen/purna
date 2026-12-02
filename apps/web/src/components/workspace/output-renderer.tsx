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
import { formatMimeChip } from '@/lib/ui-a11y';

interface OutputRendererProps {
  outputs: WorkerOutputArtifact[];
  durationMs: number | null;
  toolId: string;
  previewUpdating?: boolean;
  onSelectiveArchiveExtract?: (entryPath: string) => Promise<void>;
}

export function OutputRenderer({
  outputs,
  durationMs,
  toolId,
  previewUpdating = false,
  onSelectiveArchiveExtract,
}: OutputRendererProps) {
  if (outputs.length === 0) return null;
  void durationMs;

  return (
    <section className="space-y-6" data-testid="workspace-output">
      {outputs.map((artifact) => {
        const formatChip = formatMimeChip(artifact.mime);
        const exportLabel = formatChip ? `Export ${formatChip}` : 'Export file';

        return (
          <div key={artifact.id} className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 flex-1 flex flex-wrap items-center gap-2">
                <h2 className="font-display text-base font-semibold shrink-0">Live result</h2>
                <span
                  className="max-w-full truncate rounded px-2 py-0.5 font-mono text-xs"
                  style={{
                    backgroundColor: 'var(--bg-muted)',
                    color: 'var(--ink-secondary)',
                  }}
                  title={artifact.filename}
                >
                  {artifact.filename}
                </span>
                {previewUpdating && (
                  <span className="text-xs shrink-0" style={{ color: 'var(--accent)' }}>
                    Updating...
                  </span>
                )}
              </div>

              <button
                type="button"
                onClick={() => downloadArtifact(artifact)}
                title={`Download ${artifact.filename}`}
                className="btn-primary inline-flex min-h-[40px] max-w-full min-w-0 shrink-0 items-center gap-2 overflow-hidden rounded-md px-4 text-xs font-medium"
                data-testid="export-output-button"
              >
                <Download className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span className="truncate">{exportLabel}</span>
              </button>
            </div>

            {artifact.previewKind === 'code' && <CodePreview data={artifact.previewData} />}
            {artifact.previewKind === 'checksum' && <HashPreview data={artifact.previewData} />}
            {artifact.previewKind === 'diff' && <DiffPreview data={artifact.previewData} />}
            {artifact.previewKind === 'pdf' && (
              <PdfPreview data={artifact.previewData} outputBytes={artifact.bytes} />
            )}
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
                archiveBytes={artifact.bytes}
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
        );
      })}
    </section>
  );
}
