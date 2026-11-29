export interface ScratchStorage {
  readonly backend: 'opfs' | 'memory';
  writeBytes(jobId: string, filename: string, data: Uint8Array): Promise<string>;
  readBytes(path: string): Promise<Uint8Array>;
  cleanupJob(jobId: string): Promise<void>;
  sweepStaleJobs(maxAgeMs?: number): Promise<number>;
}

const ROOT_DIR_NAME = 'purna-scratch';
const ONE_HOUR_MS = 60 * 60 * 1000;

function sanitizeSegment(segment: string): string {
  return segment.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/^\.+/, '_') || 'item';
}

export class MemoryScratchAdapter implements ScratchStorage {
  readonly backend = 'memory' as const;
  private readonly files = new Map<string, { data: Uint8Array; createdAt: number }>();

  async writeBytes(jobId: string, filename: string, data: Uint8Array): Promise<string> {
    const safeJob = sanitizeSegment(jobId);
    const safeFile = sanitizeSegment(filename);
    const path = `${ROOT_DIR_NAME}/${safeJob}/${safeFile}`;
    this.files.set(path, { data: new Uint8Array(data), createdAt: Date.now() });
    return path;
  }

  async readBytes(path: string): Promise<Uint8Array> {
    const entry = this.files.get(path);
    if (!entry) {
      throw new Error(`Scratch artifact not found: ${path}`);
    }
    return new Uint8Array(entry.data);
  }

  async cleanupJob(jobId: string): Promise<void> {
    const prefix = `${ROOT_DIR_NAME}/${sanitizeSegment(jobId)}/`;
    for (const key of this.files.keys()) {
      if (key.startsWith(prefix)) {
        this.files.delete(key);
      }
    }
  }

  async sweepStaleJobs(maxAgeMs = ONE_HOUR_MS): Promise<number> {
    const cutoff = Date.now() - maxAgeMs;
    const staleJobIds = new Set<string>();
    for (const [key, entry] of this.files.entries()) {
      if (entry.createdAt <= cutoff) {
        const parts = key.split('/');
        if (parts[1]) staleJobIds.add(parts[1]);
      }
    }
    for (const jobId of staleJobIds) {
      await this.cleanupJob(jobId);
    }
    return staleJobIds.size;
  }
}

export class OpfsScratchManager implements ScratchStorage {
  readonly backend: 'opfs' | 'memory';
  private readonly fallback = new MemoryScratchAdapter();

  constructor() {
    this.backend = OpfsScratchManager.isOpfsSupported() ? 'opfs' : 'memory';
  }

  static isOpfsSupported(): boolean {
    return (
      typeof navigator !== 'undefined' &&
      typeof navigator.storage?.getDirectory === 'function'
    );
  }

  private async getRootDir(): Promise<FileSystemDirectoryHandle> {
    const root = await navigator.storage.getDirectory();
    return root.getDirectoryHandle(ROOT_DIR_NAME, { create: true });
  }

  async writeBytes(jobId: string, filename: string, data: Uint8Array): Promise<string> {
    if (this.backend === 'memory') {
      return this.fallback.writeBytes(jobId, filename, data);
    }
    const scratchRoot = await this.getRootDir();
    const safeJob = sanitizeSegment(jobId);
    const safeFile = sanitizeSegment(filename);
    const jobDir = await scratchRoot.getDirectoryHandle(safeJob, { create: true });

    // Record job creation timestamp for orphan sweeping
    const metaHandle = await jobDir.getFileHandle('.meta.json', { create: true });
    const metaWriter = await metaHandle.createWritable();
    await metaWriter.write(JSON.stringify({ createdAt: Date.now() }));
    await metaWriter.close();

    const fileHandle = await jobDir.getFileHandle(safeFile, { create: true });
    const writable = await fileHandle.createWritable();
    const copy = new Uint8Array(data.byteLength);
    copy.set(data);
    await writable.write(copy.buffer);
    await writable.close();

    return `${ROOT_DIR_NAME}/${safeJob}/${safeFile}`;
  }

  async readBytes(path: string): Promise<Uint8Array> {
    if (this.backend === 'memory') {
      return this.fallback.readBytes(path);
    }
    const parts = path.split('/').filter(Boolean);
    if (parts.length !== 3 || parts[0] !== ROOT_DIR_NAME) {
      throw new Error(`Invalid scratch path: ${path}`);
    }
    const [, jobId, fileName] = parts;
    const scratchRoot = await this.getRootDir();
    const jobDir = await scratchRoot.getDirectoryHandle(jobId!);
    const fileHandle = await jobDir.getFileHandle(fileName!);
    const file = await fileHandle.getFile();
    return new Uint8Array(await file.arrayBuffer());
  }

  async cleanupJob(jobId: string): Promise<void> {
    if (this.backend === 'memory') {
      return this.fallback.cleanupJob(jobId);
    }
    try {
      const scratchRoot = await this.getRootDir();
      await scratchRoot.removeEntry(sanitizeSegment(jobId), { recursive: true });
    } catch (error) {
      if (error instanceof DOMException && error.name === 'NotFoundError') {
        return;
      }
      throw error;
    }
  }

  async sweepStaleJobs(maxAgeMs = ONE_HOUR_MS): Promise<number> {
    if (this.backend === 'memory') {
      return this.fallback.sweepStaleJobs(maxAgeMs);
    }
    const scratchRoot = await this.getRootDir();
    const cutoff = Date.now() - maxAgeMs;
    let removed = 0;

    // FileSystemDirectoryHandle is async-iterable in modern browsers
    const iter = (scratchRoot as unknown as {
      entries(): AsyncIterableIterator<[string, FileSystemHandle]>;
    }).entries();

    for await (const [name, handle] of iter) {
      if (handle.kind !== 'directory') continue;
      try {
        const dirHandle = handle as FileSystemDirectoryHandle;
        const metaHandle = await dirHandle.getFileHandle('.meta.json');
        const metaFile = await metaHandle.getFile();
        const parsed = JSON.parse(await metaFile.text()) as { createdAt?: number };
        if (typeof parsed.createdAt === 'number' && parsed.createdAt <= cutoff) {
          await scratchRoot.removeEntry(name, { recursive: true });
          removed += 1;
        }
      } catch {
        // Ignore directories without readable metadata
      }
    }
    return removed;
  }
}

export async function withJobScratch<T>(
  storage: ScratchStorage,
  jobId: string,
  task: (scratch: ScratchStorage) => Promise<T>,
): Promise<T> {
  try {
    return await task(storage);
  } finally {
    await storage.cleanupJob(jobId);
  }
}
