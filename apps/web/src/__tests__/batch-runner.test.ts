import { expect, it, vi } from 'vitest';
import type { WorkerOutputArtifact } from '@purna/core';
import { archiveEntries, imageRecipe, runBatch, type BatchRow } from '../lib/batch-runner';

const file: WorkerOutputArtifact = {
  id: 'output', filename: 'cover.webp', mime: 'image/webp', bytes: new ArrayBuffer(3),
  previewKind: 'file', previewData: { byteSize: 3, summaryText: 'test' },
};
const items = [{ id: 'first' }, { id: 'bad' }, { id: 'last' }];

it('continues after failures and can retry just the failed input', async () => {
  const rows: Record<string, BatchRow> = {};
  const update = (id: string, row: BatchRow) => { rows[id] = row; };
  const c = new AbortController();
  await runBatch(items, c.signal, async item => {
    if (item.id === 'bad') throw new Error('invalid');
    return [file];
  }, update);
  expect(Object.values(rows).map(r => r.state)).toEqual(['ready', 'failed', 'ready']);
  const retry = vi.fn(async () => [file]);
  await runBatch(items.filter(item => rows[item.id]?.state === 'failed'), c.signal, retry, update);
  expect(retry).toHaveBeenCalledTimes(1);
  expect(rows.bad?.state).toBe('ready');
});

it('keeps prior outputs and drops late results on cancel', async () => {
  const c = new AbortController();
  const update = vi.fn();
  const execute = vi.fn(async (item: { id: string }) => {
    if (item.id === 'bad') c.abort();
    return [file];
  });
  await runBatch(items, c.signal, execute, update);
  expect(execute).toHaveBeenCalledTimes(2);
  expect(update).toHaveBeenCalledWith('first', { state: 'ready', files: [file] });
  expect(update).toHaveBeenLastCalledWith('bad', { state: 'cancelled' });
});

it('never offers an unavailable output', async () => {
  const update = vi.fn();
  await runBatch([items[0]!], new AbortController().signal, async () => [{ ...file, bytes: undefined }], update);
  expect(update).toHaveBeenLastCalledWith('first', expect.objectContaining({ state: 'failed' }));
});

it('isolates folder names and preserves case-insensitive duplicates in ZIP exports', () => {
  const files = ['../cover.png', 'cover.PNG', 'cover (2).png', 'folder\\cover.png'].map(filename => ({ ...file, filename }));
  expect(Object.keys(archiveEntries(files))).toEqual(['cover.png', 'cover (2).PNG', 'cover (2) (2).png', 'cover (3).png']);
});

it.each([['web', '1600', 'webp'], ['social', '1080', 'jpeg'], ['thumbnails', '640', 'webp']] as const)(
  'configures %s with the intended encoding and size', (key, preset, targetFormat) => {
    const step = imageRecipe(key).steps[0]!;
    expect(step.toolId).toBe('image-resize');
    expect(step.params).toMatchObject({ preset, targetFormat, lockAspectRatio: true });
  },
);
