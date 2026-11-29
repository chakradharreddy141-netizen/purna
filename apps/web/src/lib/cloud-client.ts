'use client';

import type {
  WorkerInputPayload,
  WorkerOutputArtifact,
  WorkerProgressEvent,
  WorkerToolRequest,
  WorkerToolResult,
} from '@purna/core';

interface PresignResponse {
  fileId: string;
  objectKey: string;
  uploadUrl: string;
  method: string;
  expiresInSec: number;
  headers: Record<string, string>;
  storageMode: string;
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

export function isCloudApiConfigured(): boolean {
  if (typeof window === 'undefined') {
    return Boolean(process.env.NEXT_PUBLIC_API_URL);
  }
  const winOverride = (window as Window & { __PURNA_API_URL__?: string }).__PURNA_API_URL__;
  const stored = window.localStorage.getItem('purna.apiUrl');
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
    const stored = window.localStorage.getItem('purna.apiUrl');
    if (stored) return stored.replace(/\/+$/, '');
  }
  return (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000').replace(/\/+$/, '');
}

function inputPayloadToUint8Array(input: WorkerInputPayload): Uint8Array {
  if (input.bytes) return new Uint8Array(input.bytes);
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
  await new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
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
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve();
      } else {
        reject(new Error(`Presigned upload failed (HTTP ${xhr.status}): ${xhr.responseText || 'unknown error'}`));
      }
    };
    xhr.onerror = () => reject(new Error('Network error during direct presigned upload.'));
    xhr.onabort = () => reject(new Error('Cloud upload cancelled by user.'));

    if (signal) {
      const handleAbort = () => xhr.abort();
      if (signal.aborted) {
        xhr.abort();
        return;
      }
      signal.addEventListener('abort', handleAbort, { once: true });
    }

    const bodyCopy = new ArrayBuffer(data.byteLength);
    new Uint8Array(bodyCopy).set(data);
    xhr.send(bodyCopy);
  });
}

export async function runCloudToolJob(
  request: WorkerToolRequest,
  onProgress?: (event: WorkerProgressEvent) => void,
  onJobCreated?: (remoteJobId: string) => void,
  signal?: AbortSignal,
): Promise<WorkerToolResult> {
  const started = performance.now();
  const apiBase = getCloudApiBase();

  onProgress?.({
    jobId: request.jobId,
    stage: 'initializing',
    percent: 4,
    message: 'Requesting encrypted presigned upload slot...',
  });

  const uploadedRefs: Array<{ objectKey: string; filename: string; mime: string }> = [];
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

  const jobInfo = (await jobRes.json()) as { jobId: string; queue: string; eventsUrl: string };
  onJobCreated?.(jobInfo.jobId);

  const completedPayload = await new Promise<CloudEventPayload>((resolve, reject) => {
    const sse = new EventSource(jobInfo.eventsUrl);
    let settled = false;

    const cleanup = () => {
      sse.close();
    };

    if (signal) {
      signal.addEventListener(
        'abort',
        () => {
          if (!settled) {
            settled = true;
            cleanup();
            void cancelCloudToolJob(jobInfo.jobId);
            reject(new Error('Cloud job cancelled by user.'));
          }
        },
        { once: true },
      );
    }

    const handleProgress = (raw: MessageEvent) => {
      try {
        const evt = JSON.parse(raw.data) as CloudEventPayload;
        const scaledPct = Math.max(34, Math.min(94, 34 + Math.round((evt.percent || 0) * 0.6)));
        onProgress?.({
          jobId: request.jobId,
          stage: evt.status === 'downloading' ? 'reading' : 'processing',
          percent: scaledPct,
          message: evt.message || `Cloud worker (${evt.queue}): ${evt.status}`,
        });
      } catch {
        // Ignore malformed telemetry frame
      }
    };

    sse.addEventListener('progress', handleProgress);
    sse.addEventListener('completed', (raw: MessageEvent) => {
      if (settled) return;
      settled = true;
      cleanup();
      try {
        resolve(JSON.parse(raw.data) as CloudEventPayload);
      } catch (err) {
        reject(err);
      }
    });
    sse.addEventListener('failed', (raw: MessageEvent) => {
      if (settled) return;
      settled = true;
      cleanup();
      try {
        const evt = JSON.parse(raw.data) as CloudEventPayload;
        reject(new Error(evt.error || evt.message || 'Cloud worker failed cleanly.'));
      } catch {
        reject(new Error('Cloud worker failed cleanly.'));
      }
    });
    sse.addEventListener('cancelled', () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('Cloud job cancelled.'));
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

  onProgress?.({
    jobId: request.jobId,
    stage: 'writing',
    percent: 96,
    message: `Downloading ${outMeta.filename} from ephemeral store...`,
  });

  const dlRes = await fetch(outMeta.downloadUrl, { signal });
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

export async function cancelCloudToolJob(remoteJobId: string): Promise<void> {
  const apiBase = getCloudApiBase();
  try {
    await fetch(`${apiBase}/v1/jobs/${remoteJobId}/cancel`, { method: 'POST' });
  } catch {
    // Ignore cleanup errors on already-terminated remote job
  }
}
