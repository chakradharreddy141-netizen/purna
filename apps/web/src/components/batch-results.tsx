'use client';

import { useState } from 'react';
import { Archive, Download, Columns2 } from 'lucide-react';
import type { WorkerOutputArtifact } from '@purna/core';
import { shareOrDownloadArtifact } from '@/lib/native-bridge';
import { formatBytes } from '@/lib/worker-client';
import { archiveEntries } from '@/lib/batch-runner';
import { ImageComparePreview } from './outputs/image-compare-preview';

export function BatchResults({ outputs, running }: { outputs: WorkerOutputArtifact[]; running: boolean }) {
  const [selected, setSelected] = useState<string | null>(null);
  const [packing, setPacking] = useState(false);
  const [error, setError] = useState('');
  const active = outputs.find(o => o.id === selected);
  const total = outputs.reduce((sum, f) => sum + (f.bytes?.byteLength ?? 0), 0);
  async function downloadZip() {
    setPacking(true);
    setError('');
    try {
      const { zipSync } = await import('fflate');
      const bytes = zipSync(archiveEntries(outputs), { level: 0 });
      const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'application/zip' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = 'Purna-results.zip';
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch {
      setError('Couldn’t create a ZIP. Download each file below.');
    } finally {
      setPacking(false);
    }
  }
  return (
    <section className="results-panel" data-testid="batch-workflow-outputs">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="font-display font-semibold" role="status">
          {outputs.length} {outputs.length === 1 ? 'file' : 'files'} ready · {formatBytes(total)}
        </h3>
        {outputs.length > 1 && (
          <button type="button" disabled={packing || running} onClick={() => void downloadZip()}
            className="btn-primary inline-flex min-h-11 items-center gap-2 rounded-xl px-4 text-sm">
            <Archive size={16} /> {packing ? 'Packing…' : 'Download ZIP'}
          </button>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      {outputs.map(out => (
        <div key={out.id} className="flex flex-wrap items-center justify-between gap-x-3 border-t pt-2"
          style={{ borderColor: 'var(--border)' }}>
          <span className="min-w-0 break-all text-sm font-medium">{out.filename}</span>
          <div className="flex flex-wrap gap-3 text-xs font-semibold">
            {out.previewKind === 'image' && out.previewData.items[0]?.originalBytes && (
              <button type="button" className="inline-flex min-h-11 items-center gap-1.5"
                aria-expanded={selected === out.id} onClick={() => setSelected(selected === out.id ? null : out.id)}>
                <Columns2 size={15} /> {selected === out.id ? 'Close preview' : 'Compare'}
              </button>
            )}
            <button type="button" onClick={() => void shareOrDownloadArtifact(out)}
              className="inline-flex min-h-11 items-center gap-1.5" style={{ color: 'var(--accent)' }}>
              <Download size={15} /> Download
            </button>
          </div>
        </div>
      ))}
      {active?.previewKind === 'image' && (
        <ImageComparePreview key={active.id} data={active.previewData} outputBytes={active.bytes} outputMime={active.mime} />
      )}
    </section>
  );
}
