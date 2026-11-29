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

export class ConversionGraph {
  private readonly adjacency = new Map<string, ConversionEdge[]>();

  constructor(initialEdges: ConversionEdge[] = []) {
    for (const edge of initialEdges) {
      this.addEdge(edge);
    }
  }

  addEdge(edge: ConversionEdge): void {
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

    const frontier: QueueState[] = [startState];

    while (frontier.length > 0) {
      frontier.sort((a, b) => {
        if (a.cost !== b.cost) return a.cost - b.cost;
        if (a.cloudCount !== b.cloudCount) return a.cloudCount - b.cloudCount;
        return a.hops.length - b.hops.length;
      });
      const current = frontier.shift()!;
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
