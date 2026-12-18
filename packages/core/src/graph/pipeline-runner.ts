import { defaultRegistry } from '../registry/builtins';
import { buildDefaultParams, type ToolConfig, type ToolDomain } from '../registry/schema';
import type {
  WorkerInputPayload,
  WorkerOutputArtifact,
  WorkerProgressEvent,
  WorkerToolRequest,
  WorkerToolResult,
} from '../worker/protocol';
import type { ConversionPath } from './types';

export interface PipelineStepDescriptor {
  toolId: string;
  label?: string;
  params?: Record<string, unknown>;
  forceCloud?: boolean;
}

export interface PipelineProgressUpdate {
  stepIndex: number;
  totalSteps: number;
  toolId: string;
  toolName: string;
  engine: 'local' | 'cloud';
  overallPercent: number;
  message: string;
}

export interface PipelineExecutionResult {
  /** First final file, retained for single-output callers. */
  finalArtifact: WorkerOutputArtifact;
  finalOutputs: WorkerOutputArtifact[];
  stepOutputs: WorkerOutputArtifact[];
  durationMs: number;
}

export type LocalExecutorFn = (
  domain: ToolDomain,
  request: WorkerToolRequest,
  onProgress?: (event: WorkerProgressEvent) => void,
) => Promise<WorkerToolResult>;

export type CloudExecutorFn = (
  request: WorkerToolRequest,
  onProgress?: (event: WorkerProgressEvent) => void,
) => Promise<WorkerToolResult>;

/** Shared by the conversion preview and every workflow entry point. */
export function inputCountError(
  tool: Pick<ToolConfig, 'name' | 'inputSlots'>,
  count: number,
  fromPreviousStep = false,
): string | null {
  const { min, max } = tool.inputSlots;
  if (count >= min && count <= max) return null;
  const range = min === max ? (min === 1 ? '1 file' : `${min} files`) : `${min} to ${max} files`;
  const source = fromPreviousStep ? 'The previous step returned' : 'You selected';
  return `${tool.name} accepts ${range}. ${source} ${count}.`;
}

/**
 * Execute an ordered sequence of tools (from a Dijkstra ConversionPath or saved WorkflowRecipe)
 * forwarding each step's output artifact cleanly into the next step.
 */
export async function executeWorkflowSteps(options: {
  steps: PipelineStepDescriptor[];
  initialInputs: WorkerInputPayload[];
  runLocal: LocalExecutorFn;
  runCloud?: CloudExecutorFn;
  onProgress?: (update: PipelineProgressUpdate) => void;
  signal?: AbortSignal;
}): Promise<PipelineExecutionResult> {
  if (options.steps.length === 0) {
    throw new Error('Workflow requires at least one step.');
  }
  if (options.initialInputs.length === 0) {
    throw new Error('Workflow requires at least one input file.');
  }

  const started = performance.now();
  let currentInputs = options.initialInputs;
  let finalOutputs: WorkerOutputArtifact[] = [];
  const stepOutputs: WorkerOutputArtifact[] = [];

  for (let i = 0; i < options.steps.length; i += 1) {
    if (options.signal?.aborted) {
      throw new Error('Workflow execution was cancelled.');
    }

    const step = options.steps[i]!;
    const tool = defaultRegistry.getById(step.toolId);
    if (!tool) {
      throw new Error(`Workflow step "${step.toolId}" references an unknown tool.`);
    }

    const countError = inputCountError(tool, currentInputs.length, i > 0);
    if (countError) throw new Error(countError);

    const mergedParams = {
      ...buildDefaultParams(tool),
      ...(step.params ?? {}),
    };
    const useCloud = tool.engineTarget === 'cloud-queue' || Boolean(step.forceCloud);
    const engine: 'local' | 'cloud' = useCloud ? 'cloud' : 'local';

    if (useCloud && !options.runCloud) {
      throw new Error(`Step "${tool.name}" requires cloud execution, which is unavailable in this context.`);
    }

    const jobId = `pipe-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`;
    const req: WorkerToolRequest = {
      jobId,
      toolId: tool.id,
      inputs: currentInputs,
      params: mergedParams,
    };

    const emitStepProgress = (evt: WorkerProgressEvent) => {
      const slice = 100 / options.steps.length;
      const overall = Math.min(99, Math.round(i * slice + ((evt.percent || 0) / 100) * slice));
      options.onProgress?.({
        stepIndex: i,
        totalSteps: options.steps.length,
        toolId: tool.id,
        toolName: step.label || tool.name,
        engine,
        overallPercent: overall,
        message: `Step ${i + 1}/${options.steps.length} (${tool.name}): ${evt.message || 'processing...'}`,
      });
    };

    options.onProgress?.({
      stepIndex: i,
      totalSteps: options.steps.length,
      toolId: tool.id,
      toolName: step.label || tool.name,
      engine,
      overallPercent: Math.round((i / options.steps.length) * 100),
      message: `Starting step ${i + 1}/${options.steps.length}: ${tool.name}`,
    });

    const result = useCloud
      ? await options.runCloud!(req, emitStepProgress)
      : await options.runLocal(tool.domain, req, emitStepProgress);

    if (options.signal?.aborted) throw new Error('Workflow execution was cancelled.');
    finalOutputs = result.outputs;
    if (!finalOutputs.length) {
      throw new Error(`Step "${tool.name}" completed without returning an output artifact.`);
    }
    stepOutputs.push(...finalOutputs);
    currentInputs = finalOutputs.map(({ id, filename, mime, bytes, opfsPath }) => ({
      id, name: filename, mime, bytes, opfsPath,
    }));
  }

  return {
    finalArtifact: finalOutputs[0]!,
    finalOutputs,
    stepOutputs,
    durationMs: Math.round(performance.now() - started),
  };
}

/** Convert a resolved Dijkstra ConversionPath into ordered executable pipeline steps. */
export function conversionPathToSteps(path: ConversionPath): PipelineStepDescriptor[] {
  return path.hops.map((hop) => ({
    toolId: hop.toolId,
    label: hop.label,
    params: hop.defaultParams,
    forceCloud: hop.engineTarget === 'cloud-queue',
  }));
}
