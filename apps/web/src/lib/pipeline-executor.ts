'use client';

import {
  conversionPathToSteps,
  executeWorkflowSteps,
  type ConversionPath,
  type PipelineExecutionResult,
  type PipelineProgressUpdate,
  type PipelineStepDescriptor,
  type WorkerInputPayload,
} from '@purna/core';
import { runCloudJobWithFallback } from '@/lib/cloud-fallback';
import { runLocalToolJob } from '@/lib/worker-client';

export async function executeMultiHopPathInBrowser(options: {
  path: ConversionPath;
  initialInputs: WorkerInputPayload[];
  onProgress?: (update: PipelineProgressUpdate) => void;
  signal?: AbortSignal;
}): Promise<PipelineExecutionResult> {
  return executeWorkflowSteps({
    steps: conversionPathToSteps(options.path),
    initialInputs: options.initialInputs,
    runLocal: (domain, req, cb) => runLocalToolJob(domain, req, cb, options.signal),
    runCloud: (req, cb) => runCloudJobWithFallback(req, cb, undefined, options.signal),
    onProgress: options.onProgress,
    signal: options.signal,
  });
}

export async function executeRecipeStepsInBrowser(options: {
  steps: PipelineStepDescriptor[];
  initialInputs: WorkerInputPayload[];
  onProgress?: (update: PipelineProgressUpdate) => void;
  signal?: AbortSignal;
}): Promise<PipelineExecutionResult> {
  return executeWorkflowSteps({
    steps: options.steps,
    initialInputs: options.initialInputs,
    runLocal: (domain, req, cb) => runLocalToolJob(domain, req, cb, options.signal),
    runCloud: (req, cb) => runCloudJobWithFallback(req, cb, undefined, options.signal),
    onProgress: options.onProgress,
    signal: options.signal,
  });
}
