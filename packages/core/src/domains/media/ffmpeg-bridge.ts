export interface FFmpegCoreInstance {
  FS: {
    writeFile(path: string, data: Uint8Array | string): void;
    readFile(path: string, opts?: { encoding?: string }): Uint8Array | string;
    unlink(path: string): void;
    readdir(path: string): string[];
    mkdir?(path: string): void;
  };
  exec(...args: string[]): number;
  reset(): void;
  setLogger(cb: (evt: { type: string; message: string }) => void): void;
  setProgress(cb: (evt: { progress: number; time: number }) => void): void;
}

export interface LoadedFFmpegCore {
  core: FFmpegCoreInstance;
  multiThread: boolean;
  engineUsed: string;
}

export interface ParsedMediaMetrics {
  durationSec?: number;
  width?: number;
  height?: number;
  sampleRate?: number;
  channels?: number;
}

let cachedCorePromise: Promise<LoadedFFmpegCore | null> | null = null;

export function isNodeEnvironment(): boolean {
  return typeof process !== 'undefined' && Boolean(process.versions?.node);
}

async function initCoreVariant(multiThread: boolean): Promise<LoadedFFmpegCore> {
  const workerGlobal = globalThis as typeof globalThis & {
    importScripts?: (...urls: string[]) => void;
    createFFmpegCore?: (opts: Record<string, unknown>) => Promise<FFmpegCoreInstance>;
  };

  if (typeof workerGlobal.importScripts !== 'function' || typeof self === 'undefined' || !self.location) {
    throw new Error('FFmpeg core requires a dedicated Web Worker environment.');
  }

  const origin = self.location.origin;
  const dir = multiThread ? '/wasm/ffmpeg-mt' : '/wasm/ffmpeg';
  const coreURL = `${origin}${dir}/ffmpeg-core.js`;
  const wasmURL = `${origin}${dir}/ffmpeg-core.wasm`;
  const workerURL = `${origin}${dir}/ffmpeg-core.worker.js`;

  workerGlobal.createFFmpegCore = undefined;
  workerGlobal.importScripts(coreURL);

  const factory = (
    globalThis as typeof globalThis & {
      createFFmpegCore?: (opts: Record<string, unknown>) => Promise<FFmpegCoreInstance>;
    }
  ).createFFmpegCore;
  if (typeof factory !== 'function') {
    throw new Error(`FFmpeg loader did not expose createFFmpegCore from ${coreURL}`);
  }

  const configPayload = multiThread ? { wasmURL, workerURL } : { wasmURL };
  const mainScriptUrlOrBlob = `${coreURL}#${btoa(JSON.stringify(configPayload))}`;
  const core = await factory({ mainScriptUrlOrBlob });

  return {
    core,
    multiThread,
    engineUsed: multiThread ? 'ffmpeg.wasm (multi-thread)' : 'ffmpeg.wasm (single-thread)',
  };
}

/**
 * Lazily load FFmpeg WebAssembly inside the worker pool, preferring multi-threaded
 * SharedArrayBuffer mode when crossOriginIsolated and automatically falling back
 * to single-threaded @ffmpeg/core on constrained devices or non-isolated contexts.
 */
export async function tryGetFFmpegCore(): Promise<LoadedFFmpegCore | null> {
  if (isNodeEnvironment()) {
    return null;
  }

  if (!cachedCorePromise) {
    cachedCorePromise = (async () => {
      const mem =
        typeof navigator !== 'undefined'
          ? (navigator as Navigator & { deviceMemory?: number }).deviceMemory
          : undefined;
      const canTryMt =
        Boolean(globalThis.crossOriginIsolated) &&
        typeof SharedArrayBuffer !== 'undefined' &&
        (typeof mem !== 'number' || mem >= 4);

      if (canTryMt) {
        try {
          return await initCoreVariant(true);
        } catch {
          // Fall back silently to single-threaded core if 1GB shared heap cannot allocate
        }
      }

      return initCoreVariant(false);
    })().catch((error) => {
      cachedCorePromise = null;
      throw error;
    });
  }

  return cachedCorePromise;
}

export function parseFFmpegMetricsFromLogs(logs: string[]): ParsedMediaMetrics {
  const joined = logs.join('\n');
  const out: ParsedMediaMetrics = {};

  const durMatches = [...joined.matchAll(/Duration:\s*(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)/g)];
  const targetDur = durMatches[durMatches.length - 1];
  if (targetDur) {
    out.durationSec = Number(
      (
        Number.parseInt(targetDur[1]!, 10) * 3600 +
        Number.parseInt(targetDur[2]!, 10) * 60 +
        Number.parseFloat(targetDur[3]!)
      ).toFixed(2),
    );
  }

  const dimMatches = [...joined.matchAll(/Video:[^\n]*,\s*(\d{2,5})x(\d{2,5})/g)];
  const lastDim = dimMatches[dimMatches.length - 1];
  if (lastDim) {
    out.width = Number.parseInt(lastDim[1]!, 10);
    out.height = Number.parseInt(lastDim[2]!, 10);
  }

  const audioMatches = [...joined.matchAll(/Audio:[^\n]*?(\d{4,6})\s*Hz,\s*(mono|stereo|[\w.]+\s*channels)/gi)];
  const lastAudio = audioMatches[audioMatches.length - 1];
  if (lastAudio) {
    out.sampleRate = Number.parseInt(lastAudio[1]!, 10);
    const chRaw = lastAudio[2]!.toLowerCase();
    out.channels = chRaw === 'mono' ? 1 : chRaw === 'stereo' ? 2 : undefined;
  }

  return out;
}

export async function runFFmpegCommands(options: {
  inputs: Array<{ fsPath: string; bytes: Uint8Array }>;
  runs: string[][];
  outputFsPath: string;
  tempFsPaths?: string[];
  onProgress?: (percent: number, message: string) => void;
}): Promise<{ bytes: Uint8Array; metrics: ParsedMediaMetrics; engineUsed: string }> {
  const loaded = await tryGetFFmpegCore();
  if (!loaded) {
    throw new Error('FFmpeg Wasm engine can only run inside browser workers.');
  }

  const { core, engineUsed } = loaded;
  const logs: string[] = [];
  const writtenPaths: string[] = [...(options.tempFsPaths ?? []), options.outputFsPath];

  core.setLogger(({ message }) => {
    if (message) logs.push(message);
  });
  core.setProgress(({ progress }) => {
    if (Number.isFinite(progress) && options.onProgress) {
      const clamped = Math.max(0, Math.min(1, progress));
      options.onProgress(Math.min(92, 20 + Math.round(clamped * 70)), 'Transcoding media locally...');
    }
  });

  try {
    for (const input of options.inputs) {
      core.FS.writeFile(input.fsPath, input.bytes);
      writtenPaths.push(input.fsPath);
    }

    for (let i = 0; i < options.runs.length; i += 1) {
      const rawArgs = options.runs[i]!;
      const execArgs =
        loaded.multiThread && rawArgs.length >= 2 && !rawArgs.includes('-threads')
          ? ['-threads', '2', ...rawArgs.slice(0, -1), '-threads', '2', rawArgs[rawArgs.length - 1]!]
          : rawArgs;
      core.reset();
      const exitCode = core.exec(...execArgs);
      if (exitCode !== 0) {
        const tail = logs.slice(-8).join(' | ');
        throw new Error(`FFmpeg command failed cleanly (exit ${exitCode}): ${tail}`);
      }
    }

    const rawOut = core.FS.readFile(options.outputFsPath);
    const outBytes = rawOut instanceof Uint8Array ? new Uint8Array(rawOut) : new TextEncoder().encode(rawOut);
    if (outBytes.byteLength === 0) {
      throw new Error(`FFmpeg produced an empty output artifact. ${logs.slice(-6).join(' ')}`);
    }

    return {
      bytes: outBytes,
      metrics: parseFFmpegMetricsFromLogs(logs),
      engineUsed,
    };
  } finally {
    core.setProgress(() => {});
    core.setLogger(() => {});
    for (const p of writtenPaths) {
      try {
        core.FS.unlink(p);
      } catch {
        // Ignore already-deleted or non-existent scratch files
      }
    }
    try {
      core.reset();
    } catch {
      // Ignore cleanup reset errors
    }
  }
}
