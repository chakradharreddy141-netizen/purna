import { buildDefaultParams, defaultRegistry, type WorkerOutputArtifact, type WorkflowStep } from '@purna/core';

export const imagePresets = {
  web: { name: 'Website images', preset: '1600', targetFormat: 'webp', quality: 82 },
  social: { name: 'Social posts', preset: '1080', targetFormat: 'jpeg', quality: 88 },
  thumbnails: { name: 'Thumbnails', preset: '640', targetFormat: 'webp', quality: 76 },
} as const;

export function imageRecipe(key: keyof typeof imagePresets) {
  const { name, ...params } = imagePresets[key];
  const tool = defaultRegistry.getById('image-resize')!;
  const steps: WorkflowStep[] = [{
    id: 'image-sizing', label: 'Resize and encode', toolId: tool.id,
    params: { ...buildDefaultParams(tool), ...params, lockAspectRatio: true },
  }];
  return { name, steps, description: `${params.preset}px max · ${params.targetFormat.toUpperCase()} · Quality ${params.quality}%` };
}

export type BatchRow =
  | { state: 'running' }
  | { state: 'cancelled' }
  | { state: 'failed'; error: string }
  | { state: 'ready'; files: WorkerOutputArtifact[] };

export async function runBatch<T extends { id: string }>(
  items: readonly T[],
  signal: AbortSignal,
  execute: (item: T, index: number) => Promise<WorkerOutputArtifact[]>,
  update: (id: string, row: BatchRow) => void,
) {
  for (const [index, item] of items.entries()) {
    if (signal.aborted) break;
    update(item.id, { state: 'running' });
    try {
      const files = await execute(item, index);
      if (!files.length || files.some(file => !file.bytes)) throw new Error('No downloadable result. Try a different format.');
      if (!signal.aborted) {
        update(item.id, { state: 'ready', files });
        continue;
      }
    } catch (e) {
      if (!signal.aborted) {
        update(item.id, { state: 'failed', error: e instanceof Error ? e.message : 'Processing failed.' });
        continue;
      }
    }
    update(item.id, { state: 'cancelled' });
    break;
  }
}

// Keep archives flat. Files from different folders often have the same name.
export function archiveEntries(files: Pick<WorkerOutputArtifact, 'filename' | 'bytes'>[]) {
  const entries: Record<string, Uint8Array> = Object.create(null);
  const used = new Set<string>();
  for (const file of files) {
    if (!file.bytes) throw new Error('Output unavailable.');
    const leaf = file.filename.split(/[\\/]/).pop()?.replace(/[:*?"<>|]/g, '_').trim();
    const original = leaf && !/^\.+$/.test(leaf) ? leaf : 'output';
    const dot = original.lastIndexOf('.');
    const base = dot > 0 ? original.slice(0, dot) : original;
    const ext = dot > 0 ? original.slice(dot) : '';
    let name = original;
    for (let i = 2; used.has(name.toLowerCase()); i++) name = `${base} (${i})${ext}`;
    used.add(name.toLowerCase());
    entries[name] = new Uint8Array(file.bytes);
  }
  return entries;
}
