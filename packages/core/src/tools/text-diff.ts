import { createTwoFilesPatch, structuredPatch } from 'diff';
import type {
  DiffHunkData,
  DiffLineEntry,
  WorkerInputPayload,
  WorkerOutputArtifact,
  WorkerProgressEvent,
} from '../worker/protocol';

function decodeInput(input: WorkerInputPayload): string {
  if (typeof input.rawText === 'string') return input.rawText;
  if (input.bytes) return new TextDecoder('utf-8', { fatal: false }).decode(input.bytes);
  throw new Error(`Input "${input.name}" is missing content.`);
}

export async function runTextDiff(
  jobId: string,
  inputs: WorkerInputPayload[],
  rawParams: Record<string, unknown>,
  onProgress?: (event: WorkerProgressEvent) => void,
): Promise<WorkerOutputArtifact[]> {
  const left = inputs[0];
  const right = inputs[1];
  if (!left || !right) {
    throw new Error('Diff Viewer requires two inputs: Original (A) and Modified (B).');
  }

  onProgress?.({ jobId, stage: 'reading', percent: 20, message: 'Decoding both inputs' });

  const rawLeft = decodeInput(left);
  const rawRight = decodeInput(right);
  const ignoreWhitespace = Boolean(rawParams.ignoreWhitespace);
  const ignoreCase = Boolean(rawParams.ignoreCase);
  const viewMode = rawParams.viewMode === 'unified' ? 'unified' : 'split';
  const contextLines =
    typeof rawParams.contextLines === 'number'
      ? Math.max(0, Math.min(10, Math.round(rawParams.contextLines)))
      : 3;

  const normalizeText = (text: string) => {
    let out = ignoreCase ? text.toLowerCase() : text;
    if (ignoreWhitespace) {
      out = out
        .split(/\r?\n/)
        .map((line) => line.trim().replace(/[ \t]+/g, ' '))
        .join('\n');
    }
    return out;
  };

  const comparableLeft = normalizeText(rawLeft);
  const comparableRight = normalizeText(rawRight);

  onProgress?.({ jobId, stage: 'processing', percent: 60, message: 'Computing line patch' });

  const parsedPatch = structuredPatch(
    left.name,
    right.name,
    comparableLeft,
    comparableRight,
    'original',
    'modified',
    { context: contextLines, ignoreWhitespace },
  );

  const patchText = createTwoFilesPatch(
    left.name,
    right.name,
    comparableLeft,
    comparableRight,
    'original',
    'modified',
    { context: contextLines, ignoreWhitespace },
  );

  let additions = 0;
  let deletions = 0;

  const hunks: DiffHunkData[] = parsedPatch.hunks.map((hunk) => {
    let oldLine = hunk.oldStart;
    let newLine = hunk.newStart;
    const lines: DiffLineEntry[] = [];

    for (const rawLine of hunk.lines) {
      const marker = rawLine[0];
      const content = rawLine.slice(1);

      if (marker === '+') {
        additions += 1;
        lines.push({
          type: 'add',
          oldLineNumber: null,
          newLineNumber: newLine,
          content,
        });
        newLine += 1;
      } else if (marker === '-') {
        deletions += 1;
        lines.push({
          type: 'remove',
          oldLineNumber: oldLine,
          newLineNumber: null,
          content,
        });
        oldLine += 1;
      } else if (marker === ' ') {
        lines.push({
          type: 'context',
          oldLineNumber: oldLine,
          newLineNumber: newLine,
          content,
        });
        oldLine += 1;
        newLine += 1;
      }
    }

    return {
      header: `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`,
      oldStart: hunk.oldStart,
      oldLines: hunk.oldLines,
      newStart: hunk.newStart,
      newLines: hunk.newLines,
      lines,
    };
  });

  const encoded = new TextEncoder().encode(patchText);
  onProgress?.({ jobId, stage: 'writing', percent: 95, message: 'Generating .patch artifact' });

  return [
    {
      id: `${jobId}-output-0`,
      filename: 'changes.patch',
      mime: 'text/x-patch',
      bytes: encoded.buffer,
      previewKind: 'diff',
      previewData: {
        leftName: left.name,
        rightName: right.name,
        viewMode,
        additions,
        deletions,
        identical: hunks.length === 0,
        patchText,
        hunks,
      },
    },
  ];
}
