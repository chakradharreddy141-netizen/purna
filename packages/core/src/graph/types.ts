import type { EngineTarget } from '../registry/schema';

export interface ConversionEdge {
  id: string;
  fromMime: string;
  toMime: string;
  toolId: string;
  engineTarget: EngineTarget;
  label: string;
  weight?: number;
  executableInCurrentPhase?: boolean;
  defaultParams?: Record<string, unknown>;
}

export interface ConversionPath {
  fromMime: string;
  toMime: string;
  hops: ConversionEdge[];
  totalWeight: number;
  cloudHopCount: number;
  requiresCloud: boolean;
}

export interface FindPathOptions {
  executableOnly?: boolean;
  allowCloud?: boolean;
}
