import { expect, it } from 'vitest';
import { conversionSummary } from '../lib/conversion-summary';

const file = (size: number) => ({ bytes: new ArrayBuffer(size) });

it('compares totals for every input and output in the batch', () => {
  expect(conversionSummary([{ size: 10 }, { size: 30 }], [file(5), file(25)]))
    .toEqual({ before: 40, after: 30, change: '25% smaller' });
});

it('does not present missing files as compression', () => {
  expect(conversionSummary([{ size: 300 }], [file(1), {}])).toBeNull();
  expect(conversionSummary([{ size: 300 }], [])).toBeNull();
});

it.each([
  [100, 150, '50% larger'],
  [1000, 999, '<1% smaller'],
  [1000, 1, '>99% smaller'],
  [10, 10, 'Same size'],
  [0, 5, null],
] as const)('describes %i to %i bytes', (before, after, change) => {
  expect(conversionSummary([{ size: before }], [file(after)])?.change).toBe(change);
});
