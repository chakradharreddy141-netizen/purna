import { expect, it, vi } from 'vitest';
import { executeWorkflowSteps } from '../graph/pipeline-runner';
import { ConversionGraph } from '../graph/router';
import type { WorkerOutputArtifact } from '../worker/protocol';

const initialInputs = [{ id: 'i', name: 'i.json', mime: 'application/json', rawText: '{}' }];
const steps = [{ toolId: 'data-formatter' }];
function file(id: string): WorkerOutputArtifact {
  return { id, filename: id, mime: 'application/json', bytes: new ArrayBuffer(1),
    previewKind: 'file', previewData: { byteSize: 1, summaryText: 'test' } };
}

it('returns every final file and keeps the primary alias', async () => {
  const outputs = [file('a'), file('b')];
  const result = await executeWorkflowSteps({ initialInputs, steps,
    runLocal: async (_, req) => ({ jobId: req.jobId, durationMs: 1, outputs }) });
  expect(result.finalOutputs).toEqual(outputs);
  expect(result.finalArtifact).toBe(outputs[0]);
});

it.each([[1, false], [21, true]] as const)(
  'rejects %i files before dispatching the first step (forceCloud=%s)',
  async (count, forceCloud) => {
    const runLocal = vi.fn();
    const runCloud = vi.fn();
    await expect(executeWorkflowSteps({
      initialInputs: Array.from({ length: count }, (_, i) => ({
        id: String(i), name: `${i}.pdf`, mime: 'application/pdf',
      })),
      steps: [{ toolId: 'pdf-merge', forceCloud }],
      runLocal, runCloud,
    })).rejects.toThrow(`accepts 2 to 20 files. You selected ${count}.`);
    expect(runLocal).not.toHaveBeenCalled();
    expect(runCloud).not.toHaveBeenCalled();
  },
);

it('rejects incompatible fan-out instead of silently truncating', async () => {
  const outputs = Array.from({ length: 1000 }, (_, i) => file(String(i)));
  await expect(executeWorkflowSteps({ initialInputs, steps: [...steps, ...steps],
    runLocal: async (_, req) => ({ jobId: req.jobId, durationMs: 1, outputs }) }))
    .rejects.toThrow(/previous step returned 1000/);
});

it('discards a late result after cancellation', async () => {
  const c = new AbortController();
  await expect(executeWorkflowSteps({ initialInputs, steps, signal: c.signal,
    runLocal: async (_, req) => {
      c.abort();
      return { jobId: req.jobId, durationMs: 1, outputs: [file('a')] };
    }})).rejects.toThrow(/cancelled/);
});

const edge = (a: number, b: number, weight: number) => ({
  id: a + '-' + b, fromMime: String(a), toMime: String(b), weight,
  toolId: 'data-formatter', engineTarget: 'wasm-worker' as const, label: 'convert',
});

it.each([-1, NaN, Infinity])('rejects invalid route weight %s', weight => {
  expect(() => new ConversionGraph([edge(1, 2, weight)])).toThrow(RangeError);
});

it('matches an independent all-pairs solver on a graph with cycles and ties', () => {
  const n = 23;
  const d = Array.from({length:n}, (_,i) => Array.from({length:n}, (_,j): number => i===j ? 0 : Infinity));
  const graph = new ConversionGraph();
  for (let a=0; a<n; a++) for (let b=0; b<n; b++) {
    if (a === b || (a*37+b*23)%7 > 1) continue;
    const cost = (a*13+b*17)%11;
    d[a]![b] = cost;
    graph.addEdge(edge(a,b,cost));
  }
  for (let k=0; k<n; k++) for (let i=0; i<n; i++) for (let j=0; j<n; j++)
    d[i]![j] = Math.min(d[i]![j]!, d[i]![k]! + d[k]![j]!);
  for (let i=0; i<n; i++) for (let j=0; j<n; j++)
    expect(graph.findShortestPath(String(i),String(j))?.totalWeight ?? Infinity).toBe(d[i]![j]);
});
