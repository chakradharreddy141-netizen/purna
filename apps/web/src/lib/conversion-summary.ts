/** Report the whole batch. Missing output data must never look like a saving. */
export function conversionSummary(
  inputs: readonly { size: number }[],
  outputs: readonly { bytes?: ArrayBuffer }[],
) {
  if (!inputs.length || !outputs.length) return null;
  const before = inputs.reduce((total, input) => total + input.size, 0);
  let after = 0;
  for (const output of outputs) {
    if (!output.bytes) return null;
    after += output.bytes.byteLength;
  }
  if (before === after) return { before, after, change: 'Same size' };
  if (!before) return { before, after, change: null };
  const percent = Math.abs(after - before) * 100 / before;
  const amount = percent < 1 ? '<1' : percent > 99 && percent < 100 ? '>99' : Math.round(percent);
  return { before, after, change: `${amount}% ${after < before ? 'smaller' : 'larger'}` };
}
