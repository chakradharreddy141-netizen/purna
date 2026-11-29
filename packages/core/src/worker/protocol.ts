export interface WorkerInputPayload {
  id: string;
  name: string;
  mime: string;
  bytes?: ArrayBuffer;
  opfsPath?: string;
  rawText?: string;
}

export interface WorkerProgressEvent {
  jobId: string;
  stage: 'initializing' | 'reading' | 'processing' | 'writing';
  percent: number;
  message?: string;
}

export interface CodePreviewData {
  text: string;
  sourceFormat: string;
  targetFormat: string;
  mode: string;
  lineCount: number;
  byteSize: number;
}

export interface ChecksumFileResult {
  name: string;
  byteSize: number;
  hashes: Record<string, string>;
  matchedAlgorithm: string | null;
}

export interface ChecksumPreviewData {
  items: ChecksumFileResult[];
  expectedHash: string;
  verificationStatus: 'none' | 'match' | 'mismatch';
  exportText: string;
}

export interface DiffLineEntry {
  type: 'context' | 'add' | 'remove';
  oldLineNumber: number | null;
  newLineNumber: number | null;
  content: string;
}

export interface DiffHunkData {
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: DiffLineEntry[];
}

export interface DiffPreviewData {
  leftName: string;
  rightName: string;
  viewMode: 'split' | 'unified';
  additions: number;
  deletions: number;
  identical: boolean;
  patchText: string;
  hunks: DiffHunkData[];
}

export interface PdfPreviewData {
  pageCount: number;
  originalByteSize: number;
  outputByteSize: number;
  summaryText: string;
}

export interface ImageCompareEntry {
  filename: string;
  mime: string;
  width: number;
  height: number;
  originalByteSize: number;
  outputByteSize: number;
  originalWidth?: number;
  originalHeight?: number;
  originalBytes?: ArrayBuffer;
  originalMime?: string;
  exifTags?: Record<string, string | number | boolean>;
  exifStripped?: boolean;
}

export interface ImagePreviewData {
  engineUsed: string;
  items: ImageCompareEntry[];
}

export interface TablePreviewData {
  columns: string[];
  rows: Array<Record<string, string | number | boolean | null>>;
  totalRowCount: number;
  truncated: boolean;
  sheetNames?: string[];
  executedSql?: string;
  summaryText?: string;
}

export interface ArchiveEntryInfo {
  path: string;
  size: number;
  compressedSize: number;
  isDirectory: boolean;
}

export interface ArchivePreviewData {
  operation: 'inspect' | 'create' | 'extract';
  totalEntries: number;
  totalUncompressedBytes: number;
  totalCompressedBytes: number;
  entries: ArchiveEntryInfo[];
}

export interface FilePreviewData {
  byteSize: number;
  summaryText: string;
  textSnippet?: string;
}

export interface MediaPreviewData {
  kind: 'audio' | 'video';
  mime: string;
  durationSec?: number;
  width?: number;
  height?: number;
  sampleRate?: number;
  channels?: number;
  originalByteSize: number;
  outputByteSize: number;
  summaryText: string;
  engineUsed: string;
}

export type WorkerOutputArtifact =
  | {
      id: string;
      filename: string;
      mime: string;
      bytes?: ArrayBuffer;
      opfsPath?: string;
      previewKind: 'code';
      previewData: CodePreviewData;
    }
  | {
      id: string;
      filename: string;
      mime: string;
      bytes?: ArrayBuffer;
      opfsPath?: string;
      previewKind: 'checksum';
      previewData: ChecksumPreviewData;
    }
  | {
      id: string;
      filename: string;
      mime: string;
      bytes?: ArrayBuffer;
      opfsPath?: string;
      previewKind: 'diff';
      previewData: DiffPreviewData;
    }
  | {
      id: string;
      filename: string;
      mime: string;
      bytes?: ArrayBuffer;
      opfsPath?: string;
      previewKind: 'pdf';
      previewData: PdfPreviewData;
    }
  | {
      id: string;
      filename: string;
      mime: string;
      bytes?: ArrayBuffer;
      opfsPath?: string;
      previewKind: 'image';
      previewData: ImagePreviewData;
    }
  | {
      id: string;
      filename: string;
      mime: string;
      bytes?: ArrayBuffer;
      opfsPath?: string;
      previewKind: 'table';
      previewData: TablePreviewData;
    }
  | {
      id: string;
      filename: string;
      mime: string;
      bytes?: ArrayBuffer;
      opfsPath?: string;
      previewKind: 'archive';
      previewData: ArchivePreviewData;
    }
  | {
      id: string;
      filename: string;
      mime: string;
      bytes?: ArrayBuffer;
      opfsPath?: string;
      previewKind: 'file';
      previewData: FilePreviewData;
    }
  | {
      id: string;
      filename: string;
      mime: string;
      bytes?: ArrayBuffer;
      opfsPath?: string;
      previewKind: 'media';
      previewData: MediaPreviewData;
    };

export interface WorkerToolRequest {
  jobId: string;
  toolId: string;
  inputs: WorkerInputPayload[];
  params: Record<string, unknown>;
}

export interface WorkerToolResult {
  jobId: string;
  outputs: WorkerOutputArtifact[];
  durationMs: number;
}

export interface WorkerEngineApi {
  ping(): Promise<{ ready: true }>;
  runTool(
    request: WorkerToolRequest,
    onProgress?: (event: WorkerProgressEvent) => void,
  ): Promise<WorkerToolResult>;
  cancelJob(jobId: string): Promise<void>;
}
