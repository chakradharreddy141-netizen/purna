import type {
  ChecksumFileResult,
  WorkerInputPayload,
  WorkerOutputArtifact,
  WorkerProgressEvent,
} from '../worker/protocol';
import { crc32 } from './binary-helpers';

type DigestHashAlgorithm = 'SHA-256' | 'SHA-512' | 'SHA-1';
type AllHashAlgorithm = DigestHashAlgorithm | 'CRC32' | 'HMAC-SHA256';

function toAlgorithmList(selection: unknown, includeHmac: boolean): AllHashAlgorithm[] {
  switch (selection) {
    case 'sha256':
      return includeHmac ? ['SHA-256', 'HMAC-SHA256'] : ['SHA-256'];
    case 'sha512':
      return ['SHA-512'];
    case 'sha1':
      return ['SHA-1'];
    case 'crc32':
      return ['CRC32'];
    default:
      return includeHmac
        ? ['SHA-256', 'SHA-512', 'SHA-1', 'CRC32', 'HMAC-SHA256']
        : ['SHA-256', 'SHA-512', 'SHA-1', 'CRC32'];
  }
}

function bufferToHex(buffer: ArrayBuffer, uppercase: boolean): string {
  const bytes = new Uint8Array(buffer);
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += (bytes[i] ?? 0).toString(16).padStart(2, '0');
  }
  return uppercase ? hex.toUpperCase() : hex;
}

function normalizeExpectedHash(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .trim()
    .replace(/^(sha256|sha512|sha1):/i, '')
    .replace(/\s+/g, '')
    .toLowerCase();
}

function getInputBytes(input: WorkerInputPayload): Uint8Array {
  if (input.bytes) return new Uint8Array(input.bytes);
  if (typeof input.rawText === 'string') return new TextEncoder().encode(input.rawText);
  throw new Error(`Input "${input.name}" has neither bytes nor text content.`);
}

export async function runChecksumVerifier(
  jobId: string,
  inputs: WorkerInputPayload[],
  rawParams: Record<string, unknown>,
  onProgress?: (event: WorkerProgressEvent) => void,
): Promise<WorkerOutputArtifact[]> {
  if (inputs.length === 0) {
    throw new Error('Checksum Verifier requires at least one file or text input.');
  }

  const hmacSecret = typeof rawParams.hmacSecret === 'string' ? rawParams.hmacSecret : '';
  const algorithms = toAlgorithmList(rawParams.algorithms, hmacSecret.length > 0);
  const uppercase = Boolean(rawParams.uppercase);
  const outputFormat = rawParams.outputFormat === 'sha256sum' ? 'sha256sum' : 'json';
  const expectedHash = normalizeExpectedHash(rawParams.expectedHash);

  const items: ChecksumFileResult[] = [];
  let anyMatch = false;

  for (let index = 0; index < inputs.length; index += 1) {
    const input = inputs[index]!;
    const progressBase = Math.round((index / inputs.length) * 80) + 10;
    onProgress?.({
      jobId,
      stage: 'processing',
      percent: progressBase,
      message: `Hashing ${input.name}`,
    });

    const rawBytes = getInputBytes(input);
    const bufferCopy = new ArrayBuffer(rawBytes.byteLength);
    new Uint8Array(bufferCopy).set(rawBytes);

    const hashes: Record<string, string> = {};
    let matchedAlgorithm: string | null = null;

    for (const algo of algorithms) {
      let formatted: string;
      if (algo === 'CRC32') {
        const hex = crc32(rawBytes).toString(16).padStart(8, '0');
        formatted = uppercase ? hex.toUpperCase() : hex;
      } else if (algo === 'HMAC-SHA256') {
        const key = await globalThis.crypto.subtle.importKey(
          'raw',
          new TextEncoder().encode(hmacSecret),
          { name: 'HMAC', hash: 'SHA-256' },
          false,
          ['sign'],
        );
        const sig = await globalThis.crypto.subtle.sign('HMAC', key, bufferCopy);
        formatted = bufferToHex(sig, uppercase);
      } else {
        const digest = await globalThis.crypto.subtle.digest(algo, bufferCopy);
        formatted = bufferToHex(digest, uppercase);
      }
      hashes[algo] = formatted;
      if (expectedHash && formatted.toLowerCase() === expectedHash) {
        matchedAlgorithm = algo;
        anyMatch = true;
      }
    }

    items.push({
      name: input.name,
      byteSize: rawBytes.byteLength,
      hashes,
      matchedAlgorithm,
    });
  }

  const verificationStatus: 'none' | 'match' | 'mismatch' = !expectedHash
    ? 'none'
    : anyMatch
      ? 'match'
      : 'mismatch';

  let exportText: string;
  let filename: string;
  let mime: string;

  if (outputFormat === 'sha256sum') {
    const primaryAlgo = algorithms[0] ?? 'SHA-256';
    exportText = `${items
      .map((item) => `${item.hashes[primaryAlgo] ?? ''}  ${item.name}`)
      .join('\n')}\n`;
    filename = 'checksums.sha256.txt';
    mime = 'text/plain';
  } else {
    exportText = `${JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        expectedHash: expectedHash || null,
        verificationStatus,
        files: items,
      },
      null,
      2,
    )}\n`;
    filename = 'checksums.json';
    mime = 'application/json';
  }

  const encoded = new TextEncoder().encode(exportText);
  onProgress?.({ jobId, stage: 'writing', percent: 98, message: 'Finalizing checksum report' });

  return [
    {
      id: `${jobId}-output-0`,
      filename,
      mime,
      bytes: encoded.buffer,
      previewKind: 'checksum',
      previewData: {
        items,
        expectedHash,
        verificationStatus,
        exportText,
      },
    },
  ];
}
