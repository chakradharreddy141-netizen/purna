'use client';

import type {
  ToolDomain,
  WorkerEngineApi,
  WorkerInputPayload,
  WorkerOutputArtifact,
  WorkerProgressEvent,
  WorkerToolRequest,
  WorkerToolResult,
} from '@purna/core';
import { proxy, releaseProxy, transfer, wrap, type Remote } from 'comlink';

const DOMAIN_WORKER_URLS: Partial<Record<ToolDomain, string>> = {
  'dev-text': '/workers/local-engine.js',
  pdf: '/workers/pdf-engine.js',
  images: '/workers/images-engine.js',
  spreadsheets: '/workers/spreadsheets-engine.js',
  docs: '/workers/docs-engine.js',
  archives: '/workers/archives-engine.js',
  ebooks: '/workers/ebooks-engine.js',
  fonts: '/workers/fonts-engine.js',
  audio: '/workers/media-engine.js',
  video: '/workers/media-engine.js',
  ai: '/workers/ai-engine.js',
};

interface WorkerPoolEntry {
  worker: Worker;
  remote: Remote<WorkerEngineApi>;
  ready: boolean;
}

const workerPool = new Map<ToolDomain, WorkerPoolEntry>();

async function ensureDomainWorker(
  domain: ToolDomain,
  jobId: string,
  onProgress?: (event: WorkerProgressEvent) => void,
): Promise<Remote<WorkerEngineApi>> {
  if (typeof window === 'undefined') {
    throw new Error('Worker client can only run in a browser environment.');
  }

  const existing = workerPool.get(domain);
  if (existing) {
    if (!existing.ready) {
      await existing.remote.ping();
      existing.ready = true;
    }
    return existing.remote;
  }

  const workerPath = DOMAIN_WORKER_URLS[domain];
  if (!workerPath) {
    throw new Error(`No local worker bundle configured for domain "${domain}".`);
  }
  const rev = process.env.NEXT_PUBLIC_WORKER_REV || 'v2';
  const workerUrl = `${workerPath}?v=${encodeURIComponent(rev)}`;

  onProgress?.({
    jobId,
    stage: 'initializing',
    percent: 4,
    message: `Loading ${domain} engine bundle...`,
  });

  const worker = new Worker(workerUrl);
  const remote = wrap<WorkerEngineApi>(worker);
  const entry: WorkerPoolEntry = { worker, remote, ready: false };
  workerPool.set(domain, entry);

  try {
    await remote.ping();
    entry.ready = true;
    return remote;
  } catch (error) {
    resetDomainWorker(domain);
    throw error;
  }
}

export function resetDomainWorker(domain: ToolDomain): void {
  const existing = workerPool.get(domain);
  if (!existing) return;
  workerPool.delete(domain);
  try {
    existing.remote[releaseProxy]();
  } catch {
    // Ignore proxy release errors after termination
  }
  existing.worker.terminate();
}

export async function runLocalToolJob(
  domain: ToolDomain,
  request: WorkerToolRequest,
  onProgress?: (event: WorkerProgressEvent) => void,
): Promise<WorkerToolResult> {
  const remote = await ensureDomainWorker(domain, request.jobId, onProgress);

  const transferables: ArrayBuffer[] = [];
  const clonedInputs: WorkerInputPayload[] = request.inputs.map((input) => {
    if (!input.bytes) return input;
    const copy = input.bytes.slice(0);
    transferables.push(copy);
    return { ...input, bytes: copy };
  });

  const payload = transfer({ ...request, inputs: clonedInputs }, transferables);
  const progressCb = onProgress ? proxy(onProgress) : undefined;
  return remote.runTool(payload, progressCb);
}

export async function cancelLocalToolJob(domain: ToolDomain, jobId: string): Promise<void> {
  const existing = workerPool.get(domain);
  if (!existing) return;
  try {
    await existing.remote.cancelJob(jobId);
  } finally {
    resetDomainWorker(domain);
  }
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value.toFixed(value >= 10 ? 1 : 2)} ${units[unitIndex]}`;
}

export function downloadArtifact(artifact: WorkerOutputArtifact): void {
  const blobPart: BlobPart = artifact.bytes ? new Uint8Array(artifact.bytes) : '';
  const blob = new Blob([blobPart], { type: artifact.mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = artifact.filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
