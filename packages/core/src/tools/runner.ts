import { OpfsScratchManager, withJobScratch, type ScratchStorage } from '../storage/opfs';
import type {
  WorkerEngineApi,
  WorkerInputPayload,
  WorkerProgressEvent,
  WorkerToolRequest,
  WorkerToolResult,
} from '../worker/protocol';

export type LocalToolHandler = (
  jobId: string,
  inputs: WorkerToolRequest['inputs'],
  params: Record<string, unknown>,
  onProgress?: (event: WorkerProgressEvent) => void,
) => Promise<WorkerToolResult['outputs']>;

export function getInputBytes(input: WorkerInputPayload): Uint8Array {
  if (input.bytes) return new Uint8Array(input.bytes);
  if (typeof input.rawText === 'string') return new TextEncoder().encode(input.rawText);
  throw new Error(`Input "${input.name}" has neither file bytes nor text content.`);
}

export function getInputText(input: WorkerInputPayload): string {
  if (typeof input.rawText === 'string') return input.rawText;
  if (input.bytes) return new TextDecoder('utf-8', { fatal: false }).decode(input.bytes);
  throw new Error(`Input "${input.name}" is missing text content.`);
}

export function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return copy;
}

export function replaceExtension(filename: string, nextExt: string): string {
  const cleanExt = nextExt.replace(/^\./, '');
  const base = filename.replace(/\.[^.]+$/, '') || 'output';
  return `${base}.${cleanExt}`;
}

export function createDomainEngineApi(
  handlers: Record<string, LocalToolHandler>,
  scratch: ScratchStorage = new OpfsScratchManager(),
): WorkerEngineApi {
  const cancelledJobs = new Set<string>();

  return {
    async ping() {
      return { ready: true };
    },

    async cancelJob(jobId: string) {
      cancelledJobs.add(jobId);
      await scratch.cleanupJob(jobId);
    },

    async runTool(request, onProgress) {
      const started = performance.now();

      return withJobScratch(scratch, request.jobId, async () => {
        const handler = handlers[request.toolId];
        if (!handler) {
          throw new Error(`No worker handler registered for tool "${request.toolId}".`);
        }

        if (cancelledJobs.has(request.jobId)) {
          cancelledJobs.delete(request.jobId);
          throw new Error(`Job ${request.jobId} was cancelled.`);
        }

        const hydratedInputs = await Promise.all(
          request.inputs.map(async (input) => {
            if (!input.bytes && input.opfsPath) {
              const raw = await scratch.readBytes(input.opfsPath);
              return { ...input, bytes: toArrayBuffer(raw) };
            }
            return input;
          }),
        );

        const outputs = await handler(
          request.jobId,
          hydratedInputs,
          request.params,
          onProgress,
        );

        if (cancelledJobs.has(request.jobId)) {
          cancelledJobs.delete(request.jobId);
          throw new Error(`Job ${request.jobId} was cancelled.`);
        }

        return {
          jobId: request.jobId,
          outputs,
          durationMs: Math.round(performance.now() - started),
        };
      });
    },
  };
}
