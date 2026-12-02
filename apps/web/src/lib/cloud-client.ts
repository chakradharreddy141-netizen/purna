'use client';

import type {
  WorkerInputPayload,
  WorkerOutputArtifact,
  WorkerProgressEvent,
  WorkerToolRequest,
  WorkerToolResult,
} from '@purna/core';
import { JobCancelledError } from '@/lib/worker-client';

interface PresignResponse {
  fileId: string;
  objectKey: string;
  uploadUrl: string;
  method: string;
  expiresInSec: number;
  headers: Record<string, string>;
  storageMode: string;
  uploadToken?: string;
}

interface CloudEventPayload {
  jobId: string;
  toolId: string;
  queue: string;
  status: 'queued' | 'downloading' | 'processing' | 'uploading' | 'completed' | 'failed' | 'cancelled';
  percent: number;
  message: string;
  output?: {
    id: string;
    objectKey: string;
    filename: string;
    mime: string;
    byteSize: number;
    downloadUrl: string;
    previewKind: WorkerOutputArtifact['previewKind'];
    previewData: Record<string, unknown>;
  } | null;
  error?: string | null;
}

function readStoredApiUrl(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem('purna.apiUrl');
  } catch {
    return null;
  }
}

export function isCloudApiConfigured(): boolean {
  if (typeof window === 'undefined') {
    return Boolean(process.env.NEXT_PUBLIC_API_URL);
  }
  const winOverride = (window as Window & { __PURNA_API_URL__?: string }).__PURNA_API_URL__;
  const stored = readStoredApiUrl();
  if (winOverride || stored || process.env.NEXT_PUBLIC_API_URL) {
    return true;
  }
  const host = window.location.hostname;
  return host === 'localhost' || host === '127.0.0.1';
}

export function getCloudApiBase(): string {
  if (typeof window !== 'undefined') {
    const winOverride = (window as Window & { __PURNA_API_URL__?: string }).__PURNA_API_URL__;
    if (winOverride) return winOverride.replace(/\/+$/, '');
    const stored = readStoredApiUrl();
    if (stored) return stored.replace(/\/+$/, '');
  }
  return (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000').replace(/\/+$/, '');
}

export function resolveSafeDownloadUrl(downloadUrl: string, apiBase: string): string {
  const baseUrl = new URL(apiBase);
  const resolved = new URL(downloadUrl, `${baseUrl.origin}/`);
  if (resolved.protocol === 'https:') {
    return resolved.toString();
  }
  const isLocalHost = resolved.hostname === 'localhost' || resolved.hostname === '127.0.0.1';
  if (resolved.protocol === 'http:' && (resolved.origin === baseUrl.origin || isLocalHost)) {
    return resolved.toString();
  }
  throw new Error(`Blocked unsafe output download URL origin (${resolved.origin}).`);
}

function parseCloudEventData(rawData: unknown): CloudEventPayload | null {
  if (typeof rawData !== 'string' || !rawData) return null;
  try {
    const parsed = JSON.parse(rawData) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as CloudEventPayload;
  } catch {
    return null;
  }
}

function inputPayloadToUint8Array(input: WorkerInputPayload): Uint8Array {
  if (input.bytes) {
    return input.bytes instanceof Uint8Array ? input.bytes : new Uint8Array(input.bytes);
  }
  if (typeof input.rawText === 'string') return new TextEncoder().encode(input.rawText);
  throw new Error(`Input "${input.name}" is missing content bytes.`);
}

async function uploadToPresignedUrl(
  url: string,
  method: string,
  headers: Record<string, string>,
  data: Uint8Array,
  onProgress: (fraction: number) => void,
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted) {
    throw new JobCancelledError('Cloud upload cancelled by user.');
  }

  await new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    let settled = false;
    const handleAbort = () => xhr.abort();

    const cleanup = () => {
      signal?.removeEventListener('abort', handleAbort);
    };

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    xhr.open(method, url, true);
    for (const [k, v] of Object.entries(headers)) {
      xhr.setRequestHeader(k, v);
    }
    xhr.upload.onprogress = (evt) => {
      if (evt.lengthComputable && evt.total > 0) {
        onProgress(evt.loaded / evt.total);
      }
    };
    xhr.onload = () => {
      if (settled) return;
      settled = true;
      cleanup();
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve();
      } else {
        reject(new Error(`Presigned upload failed (HTTP ${xhr.status}): ${xhr.responseText || 'unknown error'}`));
      }
    };
    xhr.onerror = () => fail(new Error('Network error during direct presigned upload.'));
    xhr.onabort = () => fail(new JobCancelledError('Cloud upload cancelled by user.'));

    if (signal) {
      if (signal.aborted) {
        fail(new JobCancelledError('Cloud upload cancelled by user.'));
        return;
      }
      signal.addEventListener('abort', handleAbort, { once: true });
    }

    try {
      const bodyPayload: ArrayBuffer =
        data.buffer instanceof ArrayBuffer &&
        data.byteOffset === 0 &&
        data.byteLength === data.buffer.byteLength
          ? data.buffer
          : new Uint8Array(data).buffer;
      xhr.send(bodyPayload);
    } catch (err) {
      fail(err instanceof Error ? err : new Error('Failed to start presigned upload.'));
    }
  });
}

export async function runCloudToolJob(
  request: WorkerToolRequest,
  onProgress?: (event: WorkerProgressEvent) => void,
  onJobCreated?: (remoteJobId: string, jobToken?: string) => void,
  signal?: AbortSignal,
): Promise<WorkerToolResult> {
  if (signal?.aborted) {
    throw new JobCancelledError('Cloud job cancelled by user.');
  }

  const started = performance.now();
  const apiBase = getCloudApiBase();

  onProgress?.({
    jobId: request.jobId,
    stage: 'initializing',
    percent: 4,
    message: 'Requesting encrypted presigned upload slot...',
  });

  const uploadedRefs: Array<{
    objectKey: string;
    filename: string;
    mime: string;
    uploadToken?: string;
  }> = [];

  for (let i = 0; i < request.inputs.length; i += 1) {
    const input = request.inputs[i]!;
    const bytes = inputPayloadToUint8Array(input);

    let presignRes: Response;
    try {
      presignRes = await fetch(`${apiBase}/v1/uploads/presign`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filename: input.name,
          mime: input.mime,
          byteSize: bytes.byteLength,
          toolId: request.toolId,
        }),
        signal,
      });
    } catch (err) {
      if (signal?.aborted) {
        throw new JobCancelledError('Cloud upload cancelled by user.');
      }
      throw new Error(
        `Could not reach Purna cloud compute API (${apiBase}). Set NEXT_PUBLIC_API_URL or start the Phase 4 FastAPI server. (${(err as Error).message})`,
      );
    }

    if (!presignRes.ok) {
      const errBody = await presignRes.json().catch(() => null);
      throw new Error(errBody?.detail || `Presign request failed with HTTP ${presignRes.status}`);
    }

    const ticket = (await presignRes.json()) as PresignResponse;
    await uploadToPresignedUrl(
      ticket.uploadUrl,
      ticket.method || 'PUT',
      ticket.headers || {},
      bytes,
      (frac) => {
        const base = 6 + Math.round(((i + frac) / request.inputs.length) * 24);
        onProgress?.({
          jobId: request.jobId,
          stage: 'writing',
          percent: Math.min(30, base),
          message: `Uploading ${input.name} directly to encrypted object store...`,
        });
      },
      signal,
    );

    uploadedRefs.push({
      objectKey: ticket.objectKey,
      filename: input.name,
      mime: input.mime,
      ...(ticket.uploadToken ? { uploadToken: ticket.uploadToken } : {}),
    });
  }

  onProgress?.({
    jobId: request.jobId,
    stage: 'reading',
    percent: 32,
    message: 'Submitting job to isolated cloud compute queue...',
  });

  const jobRes = await fetch(`${apiBase}/v1/jobs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      toolId: request.toolId,
      inputs: uploadedRefs,
      params: request.params,
    }),
    signal,
  });

  if (!jobRes.ok) {
    const errBody = await jobRes.json().catch(() => null);
    throw new Error(errBody?.detail || `Job enqueue failed with HTTP ${jobRes.status}`);
  }

  const jobInfo = (await jobRes.json()) as {
    jobId: string;
    queue: string;
    eventsUrl: string;
    jobToken?: string;
  };
  onJobCreated?.(jobInfo.jobId, jobInfo.jobToken);

  if (signal?.aborted) {
    void cancelCloudToolJob(jobInfo.jobId, jobInfo.jobToken);
    throw new JobCancelledError('Cloud job cancelled by user.');
  }

  const eventsUrl = new URL(jobInfo.eventsUrl, `${apiBase}/`);
  if (jobInfo.jobToken) {
    eventsUrl.searchParams.set('token', jobInfo.jobToken);
  }

  const completedPayload = await new Promise<CloudEventPayload>((resolve, reject) => {
    const sse = new EventSource(eventsUrl.toString());
    let settled = false;

    const handleAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      void cancelCloudToolJob(jobInfo.jobId, jobInfo.jobToken);
      reject(new JobCancelledError('Cloud job cancelled by user.'));
    };

    const cleanup = () => {
      sse.close();
      signal?.removeEventListener('abort', handleAbort);
    };

    if (signal) {
      if (signal.aborted) {
        handleAbort();
        return;
      }
      signal.addEventListener('abort', handleAbort, { once: true });
    }

    const handleProgress = (raw: MessageEvent) => {
      const evt = parseCloudEventData(raw.data);
      if (!evt) return;
      const scaledPct = Math.max(34, Math.min(94, 34 + Math.round((evt.percent || 0) * 0.6)));
      onProgress?.({
        jobId: request.jobId,
        stage: evt.status === 'downloading' ? 'reading' : 'processing',
        percent: scaledPct,
        message: evt.message || `Cloud worker (${evt.queue}): ${evt.status}`,
      });
    };

    sse.addEventListener('progress', handleProgress);
    sse.addEventListener('completed', (raw: MessageEvent) => {
      if (settled) return;
      settled = true;
      cleanup();
      const evt = parseCloudEventData(raw.data);
      if (!evt) {
        reject(new Error('Cloud worker returned malformed completion payload.'));
        return;
      }
      resolve(evt);
    });
    sse.addEventListener('failed', (raw: MessageEvent) => {
      if (settled) return;
      settled = true;
      cleanup();
      const evt = parseCloudEventData(raw.data);
      reject(new Error(evt?.error || evt?.message || 'Cloud worker failed cleanly.'));
    });
    sse.addEventListener('cancelled', () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new JobCancelledError('Cloud job cancelled.'));
    });
    sse.onerror = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('Lost SSE event stream connection to Purna cloud worker.'));
    };
  });

  const outMeta = completedPayload.output;
  if (!outMeta || !outMeta.downloadUrl) {
    throw new Error('Cloud worker finished without an output artifact.');
  }

  const resolvedDownloadUrl = resolveSafeDownloadUrl(outMeta.downloadUrl, apiBase);

  onProgress?.({
    jobId: request.jobId,
    stage: 'writing',
    percent: 96,
    message: `Downloading ${outMeta.filename} from ephemeral store...`,
  });

  const dlRes = await fetch(resolvedDownloadUrl, { signal });
  if (!dlRes.ok) {
    throw new Error(`Output download failed (HTTP ${dlRes.status}).`);
  }
  const bytes = await dlRes.arrayBuffer();

  const artifact = {
    id: outMeta.id,
    filename: outMeta.filename,
    mime: outMeta.mime,
    bytes,
    previewKind: outMeta.previewKind,
    previewData: outMeta.previewData,
  } as unknown as WorkerOutputArtifact;

  return {
    jobId: request.jobId,
    outputs: [artifact],
    durationMs: Math.round(performance.now() - started),
  };
}

export async function getCloudToolJobStatus(
  remoteJobId: string,
  jobToken?: string,
): Promise<CloudEventPayload> {
  const apiBase = getCloudApiBase();
  const res = await fetch(`${apiBase}/v1/jobs/${encodeURIComponent(remoteJobId)}`, {
    headers: jobToken ? { 'X-Job-Token': jobToken } : undefined,
  });
  if (!res.ok) {
    const errBody = await res.json().catch(() => null);
    throw new Error(errBody?.detail || `Job status check failed with HTTP ${res.status}`);
  }
  return (await res.json()) as CloudEventPayload;
}

export async function cancelCloudToolJob(remoteJobId: string, jobToken?: string): Promise<void> {
  const apiBase = getCloudApiBase();
  try {
    await fetch(`${apiBase}/v1/jobs/${encodeURIComponent(remoteJobId)}/cancel`, {
      method: 'POST',
      headers: jobToken ? { 'X-Job-Token': jobToken } : undefined,
    });
  } catch {
    // Ignore cleanup errors on already-terminated remote job
  }
}
