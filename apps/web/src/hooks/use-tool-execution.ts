'use client';

import {
  CLOUD_TOOL_QUEUES,
  detectDeviceTelemetry,
  evaluateLocalGuardrail,
  resolvePrivacyStatus,
  type DeviceTelemetry,
  type GuardrailDecision,
  type PrivacyStatus,
  type ToolConfig,
  type WorkerInputPayload,
  type WorkerOutputArtifact,
  type WorkerProgressEvent,
} from '@purna/core';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { cancelCloudToolJob } from '@/lib/cloud-client';
import { runCloudJobWithFallback } from '@/lib/cloud-fallback';
import {
  cancelLocalToolJob,
  downloadArtifact,
  isJobCancelledError,
  runLocalToolJob,
} from '@/lib/worker-client';

/** Resolve whether a tool job runs in the local browser worker or encrypted cloud queue. */
export function resolveExecutionRoute(options: {
  engineTarget: ToolConfig['engineTarget'];
  hasCloudBackend: boolean;
  recommendedMode: GuardrailDecision['recommendedMode'];
  forceLocalOverride: boolean;
  preferCloudForHybrid: boolean;
}): 'local' | 'cloud' {
  const {
    engineTarget,
    hasCloudBackend,
    recommendedMode,
    forceLocalOverride,
    preferCloudForHybrid,
  } = options;
  if (engineTarget === 'cloud-queue') return 'cloud';
  if (engineTarget === 'hybrid' && hasCloudBackend) {
    if (recommendedMode === 'cloud-recommended') return 'cloud';
    if (recommendedMode === 'override-available' && !forceLocalOverride) return 'cloud';
    if (preferCloudForHybrid) return 'cloud';
  }
  return 'local';
}

/** Resolve the privacy badge status reflecting the active execution route and overrides. */
export function resolveWorkspacePrivacyStatus(options: {
  tool: ToolConfig;
  executionRoute: 'local' | 'cloud';
  forceLocalOverride: boolean;
  canOverrideLocally: boolean;
  totalBytes: number;
  isMobile: boolean;
}): PrivacyStatus {
  const { tool, executionRoute, forceLocalOverride, canOverrideLocally, totalBytes, isMobile } =
    options;
  if (executionRoute === 'cloud') {
    return {
      mode: 'cloud',
      label: 'Encrypted cloud conversion (auto-deleted in 60m)',
    };
  }
  if (forceLocalOverride && canOverrideLocally) {
    return {
      mode: 'local',
      label: 'Processed locally on your device (override active)',
    };
  }
  return resolvePrivacyStatus(tool, totalBytes, isMobile);
}

export interface UseToolExecutionOptions {
  tool: ToolConfig;
  totalBytes: number;
  params: Record<string, unknown>;
  buildWorkerInputs: () => WorkerInputPayload[];
  onCompleted?: (toolId: string, toolName: string, params: Record<string, unknown>) => void;
}

/** Orchestrate route selection, guardrails, worker/cloud execution, cancellation, and archive extraction. */
export function useToolExecution({
  tool,
  totalBytes,
  params,
  buildWorkerInputs,
  onCompleted,
}: UseToolExecutionOptions) {
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<WorkerProgressEvent | null>(null);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [outputs, setOutputs] = useState<WorkerOutputArtifact[]>([]);
  const [durationMs, setDurationMs] = useState<number | null>(null);
  const [forceLocalOverride, setForceLocalOverride] = useState(false);
  const [preferCloudForHybrid, setPreferCloudForHybrid] = useState(false);
  const [fallbackNotice, setFallbackNotice] = useState<string | null>(null);
  const [telemetry, setTelemetry] = useState<DeviceTelemetry>({
    isMobile: false,
    deviceMemoryGB: 8,
    hardwareConcurrency: 4,
    crossOriginIsolated: false,
  });

  const cloudAbortRef = useRef<AbortController | null>(null);
  const localAbortRef = useRef<AbortController | null>(null);
  const remoteJobIdRef = useRef<string | null>(null);
  const remoteJobTokenRef = useRef<string | null>(null);
  const latestJobIdRef = useRef<string | null>(null);

  useEffect(() => {
    return () => {
      latestJobIdRef.current = null;
      cloudAbortRef.current?.abort();
      localAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    const syncTelemetry = () => setTelemetry(detectDeviceTelemetry());
    syncTelemetry();
    window.addEventListener('resize', syncTelemetry);
    return () => window.removeEventListener('resize', syncTelemetry);
  }, []);

  const guardrailDecision = useMemo(
    () => evaluateLocalGuardrail(tool, totalBytes, forceLocalOverride, telemetry),
    [tool, totalBytes, forceLocalOverride, telemetry],
  );

  const hasCloudBackend = Boolean(CLOUD_TOOL_QUEUES[tool.id]);
  const executionRoute = useMemo(
    () =>
      resolveExecutionRoute({
        engineTarget: tool.engineTarget,
        hasCloudBackend,
        recommendedMode: guardrailDecision.recommendedMode,
        forceLocalOverride,
        preferCloudForHybrid,
      }),
    [
      tool.engineTarget,
      hasCloudBackend,
      guardrailDecision.recommendedMode,
      forceLocalOverride,
      preferCloudForHybrid,
    ],
  );

  const privacyStatus = useMemo(
    () =>
      resolveWorkspacePrivacyStatus({
        tool,
        executionRoute,
        forceLocalOverride,
        canOverrideLocally: guardrailDecision.canOverrideLocally,
        totalBytes,
        isMobile: telemetry.isMobile,
      }),
    [
      tool,
      executionRoute,
      forceLocalOverride,
      guardrailDecision.canOverrideLocally,
      totalBytes,
      telemetry.isMobile,
    ],
  );

  const resetRouteOverrides = useCallback(() => {
    setForceLocalOverride(false);
    setPreferCloudForHybrid(false);
  }, []);

  const handleRun = useCallback(async () => {
    const workerInputs = buildWorkerInputs();
    if (workerInputs.length < tool.inputSlots.min) {
      setErrorMsg(`Please provide at least ${tool.inputSlots.min} input(s) before running.`);
      return;
    }

    const jobId = `job-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    latestJobIdRef.current = jobId;
    setActiveJobId(jobId);
    setRunning(true);
    setErrorMsg(null);
    setFallbackNotice(null);
    setProgress({
      jobId,
      stage: 'reading',
      percent: 5,
      message:
        executionRoute === 'cloud' ? 'Connecting to encrypted cloud queue' : 'Preparing local worker',
    });

    try {
      if (executionRoute === 'cloud') {
        const controller = new AbortController();
        cloudAbortRef.current = controller;
        remoteJobIdRef.current = null;
        remoteJobTokenRef.current = null;
        const result = await runCloudJobWithFallback(
          {
            jobId,
            toolId: tool.id,
            inputs: workerInputs,
            params,
          },
          (evt) => {
            if (latestJobIdRef.current === jobId) setProgress(evt);
          },
          (rid, token) => {
            remoteJobIdRef.current = rid;
            remoteJobTokenRef.current = token ?? null;
          },
          controller.signal,
        );
        if (latestJobIdRef.current !== jobId) return;
        if (result.fallbackNotice) {
          setFallbackNotice(result.fallbackNotice);
        }
        setOutputs(result.outputs);
        setDurationMs(result.durationMs);
        onCompleted?.(tool.id, tool.name, params);
      } else {
        const controller = new AbortController();
        localAbortRef.current = controller;
        const result = await runLocalToolJob(
          tool.domain,
          {
            jobId,
            toolId: tool.id,
            inputs: workerInputs,
            params,
          },
          (evt) => {
            if (latestJobIdRef.current === jobId) setProgress(evt);
          },
          controller.signal,
        );
        if (latestJobIdRef.current !== jobId) return;
        setOutputs(result.outputs);
        setDurationMs(result.durationMs);
        onCompleted?.(tool.id, tool.name, params);
      }
    } catch (error) {
      if (
        latestJobIdRef.current !== jobId ||
        isJobCancelledError(error) ||
        cloudAbortRef.current?.signal.aborted ||
        localAbortRef.current?.signal.aborted
      ) {
        return;
      }
      setErrorMsg((error as Error).message || 'Processing failed.');
    } finally {
      if (latestJobIdRef.current === jobId) {
        cloudAbortRef.current = null;
        localAbortRef.current = null;
        remoteJobIdRef.current = null;
        remoteJobTokenRef.current = null;
        setRunning(false);
        setActiveJobId(null);
        setProgress(null);
      }
    }
  }, [buildWorkerInputs, executionRoute, onCompleted, params, tool.domain, tool.id, tool.inputSlots.min, tool.name]);

  const handleCancel = useCallback(async () => {
    const jobToCancel = activeJobId;
    if (!jobToCancel) return;
    latestJobIdRef.current = null;
    if (cloudAbortRef.current) {
      cloudAbortRef.current.abort();
      if (remoteJobIdRef.current) {
        await cancelCloudToolJob(remoteJobIdRef.current, remoteJobTokenRef.current ?? undefined);
      }
    } else {
      localAbortRef.current?.abort();
      await cancelLocalToolJob(tool.domain, jobToCancel);
    }
    if (latestJobIdRef.current === null) {
      setRunning(false);
      setActiveJobId(null);
      setProgress(null);
    }
  }, [activeJobId, tool.domain]);

  const handleSelectiveArchiveExtract = useCallback(
    async (entryPath: string) => {
      const workerInputs = buildWorkerInputs();
      if (workerInputs.length === 0) return;
      try {
        const jobId = `extract-${Date.now()}`;
        const res = await runLocalToolJob('archives', {
          jobId,
          toolId: 'archive-extract',
          inputs: workerInputs,
          params: { filterPattern: entryPath },
        });
        const first = res.outputs[0];
        if (first) {
          downloadArtifact(first);
        }
      } catch (error) {
        if (!isJobCancelledError(error)) {
          setErrorMsg((error as Error).message || 'Archive entry extraction failed.');
        }
      }
    },
    [buildWorkerInputs],
  );

  return {
    running,
    progress,
    errorMsg,
    setErrorMsg,
    outputs,
    durationMs,
    fallbackNotice,
    forceLocalOverride,
    setForceLocalOverride,
    setPreferCloudForHybrid,
    resetRouteOverrides,
    guardrailDecision,
    hasCloudBackend,
    executionRoute,
    privacyStatus,
    handleRun,
    handleCancel,
    handleSelectiveArchiveExtract,
  };
}
