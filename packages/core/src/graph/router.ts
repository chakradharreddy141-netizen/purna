import type { EngineTarget } from '../registry/schema';
import { ARCHITECTURAL_MULTI_HOP_EDGES } from './seed-edges';
import type { ConversionEdge, ConversionPath, FindPathOptions } from './types';

function defaultEdgeWeight(engineTarget: EngineTarget): number {
  switch (engineTarget) {
    case 'wasm-worker':
      return 1;
    case 'hybrid':
      return 2;
    case 'cloud-queue':
      return 5;
  }
}

interface QueueState {
  node: string;
  cost: number;
  cloudCount: number;
  hops: ConversionEdge[];
}

function isBetterState(candidate: QueueState, incumbent: QueueState | undefined): boolean {
  if (!incumbent) return true;
  if (candidate.cost !== incumbent.cost) return candidate.cost < incumbent.cost;
  if (candidate.cloudCount !== incumbent.cloudCount) return candidate.cloudCount < incumbent.cloudCount;
  return candidate.hops.length < incumbent.hops.length;
}

// A stable min-heap preserves insertion order for equal routes.
class Frontier {
  private entries: Array<QueueState & { order: number }> = [];
  private nextOrder = 0;

  get size() { return this.entries.length; }

  private before(a: number, b: number): boolean {
    const x = this.entries[a]!;
    const y = this.entries[b]!;
    return isBetterState(x, y) || (!isBetterState(y, x) && x.order < y.order);
  }

  private swap(a: number, b: number) {
    const entries = this.entries;
    [entries[a], entries[b]] = [entries[b]!, entries[a]!];
  }

  push(state: QueueState) {
    let child = this.size;
    this.entries.push(Object.assign(state, { order: this.nextOrder++ }));
    while (child > 0) {
      const parent = (child - 1) >> 1;
      if (!this.before(child, parent)) break;
      this.swap(parent, child);
      child = parent;
    }
  }

  pop(): QueueState {
    const first = this.entries[0]!;
    const last = this.entries.pop()!;
    if (!this.size) return first;
    this.entries[0] = last;
    let parent = 0;
    while (parent * 2 + 1 < this.size) {
      let child = parent * 2 + 1;
      if (child + 1 < this.size && this.before(child + 1, child)) child++;
      if (!this.before(child, parent)) break;
      this.swap(parent, child);
      parent = child;
    }
    return first;
  }
}

export class ConversionGraph {
  private readonly adjacency = new Map<string, ConversionEdge[]>();

  constructor(initialEdges: ConversionEdge[] = []) {
    for (const edge of initialEdges) {
      this.addEdge(edge);
    }
  }

  addEdge(edge: ConversionEdge): void {
    if (edge.weight != null && (!Number.isFinite(edge.weight) || edge.weight < 0)) {
      throw new RangeError('Conversion weights must be finite and non-negative.');
    }
    const from = edge.fromMime.toLowerCase();
    const to = edge.toMime.toLowerCase();
    const list = this.adjacency.get(from) ?? [];
    list.push({ ...edge, fromMime: from, toMime: to });
    this.adjacency.set(from, list);
  }

  listEdges(): ConversionEdge[] {
    return Array.from(this.adjacency.values()).flat();
  }

  getReachableTargets(fromMime: string, options: FindPathOptions = {}): string[] {
    const start = fromMime.toLowerCase();
    const visited = new Set<string>([start]);
    const queue = [start];

    while (queue.length > 0) {
      const current = queue.shift()!;
      const edges = this.adjacency.get(current) ?? [];
      for (const edge of edges) {
        if (options.executableOnly && edge.executableInCurrentPhase === false) continue;
        if (options.allowCloud === false && edge.engineTarget === 'cloud-queue') continue;
        if (!visited.has(edge.toMime)) {
          visited.add(edge.toMime);
          queue.push(edge.toMime);
        }
      }
    }

    visited.delete(start);
    return Array.from(visited);
  }

  findShortestPath(
    fromMime: string,
    toMime: string,
    options: FindPathOptions = {},
  ): ConversionPath | null {
    const start = fromMime.toLowerCase();
    const target = toMime.toLowerCase();
    if (start === target) {
      return {
        fromMime: start,
        toMime: target,
        hops: [],
        totalWeight: 0,
        cloudHopCount: 0,
        requiresCloud: false,
      };
    }

    const best = new Map<string, QueueState>();
    const startState: QueueState = { node: start, cost: 0, cloudCount: 0, hops: [] };
    best.set(start, startState);

    const frontier = new Frontier();
    frontier.push(startState);

    while (frontier.size) {
      const current = frontier.pop();
      const incumbent = best.get(current.node);
      if (incumbent && current !== incumbent && !isBetterState(current, incumbent)) {
        continue;
      }
      if (current.node === target) {
        return {
          fromMime: start,
          toMime: target,
          hops: current.hops,
          totalWeight: current.cost,
          cloudHopCount: current.cloudCount,
          requiresCloud: current.cloudCount > 0,
        };
      }

      const outgoing = this.adjacency.get(current.node) ?? [];
      for (const edge of outgoing) {
        if (options.executableOnly && edge.executableInCurrentPhase === false) continue;
        if (options.allowCloud === false && edge.engineTarget === 'cloud-queue') continue;
        const stepWeight = edge.weight ?? defaultEdgeWeight(edge.engineTarget);
        const stepCloud = edge.engineTarget === 'cloud-queue' ? 1 : 0;
        const next: QueueState = {
          node: edge.toMime,
          cost: current.cost + stepWeight,
          cloudCount: current.cloudCount + stepCloud,
          hops: [...current.hops, edge],
        };
        if (isBetterState(next, best.get(edge.toMime))) {
          best.set(edge.toMime, next);
          frontier.push(next);
        }
      }
    }

    return null;
  }
}

export const defaultConversionGraph = new ConversionGraph(ARCHITECTURAL_MULTI_HOP_EDGES);
