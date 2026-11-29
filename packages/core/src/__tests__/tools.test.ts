import { describe, expect, it } from 'vitest';
import { MemoryScratchAdapter } from '../storage/opfs';
import { createDevTextEngineApi as createLocalEngineApi } from '../domains/dev-text';

function toBuffer(text: string): ArrayBuffer {
  return new TextEncoder().encode(text).buffer;
}

function fromBuffer(buffer: ArrayBuffer): string {
  return new TextDecoder().decode(buffer);
}

describe('Phase 1 local worker tools (end-to-end)', () => {
  it('cross-converts JSON -> YAML -> XML -> JSON and minifies/sorts keys', async () => {
    const scratch = new MemoryScratchAdapter();
    const engine = createLocalEngineApi(scratch);
    const ping = await engine.ping();
    expect(ping.ready).toBe(true);

    const jsonInput = JSON.stringify({ z: 2, a: { nested: 'purna' } });
    const yamlRes = await engine.runTool({
      jobId: 'job-fmt-1',
      toolId: 'data-formatter',
      inputs: [{ id: '1', name: 'sample.json', mime: 'application/json', bytes: toBuffer(jsonInput) }],
      params: { targetFormat: 'yaml', mode: 'pretty', indent: 2, sortKeys: true },
    });

    const yamlOut = yamlRes.outputs[0]!;
    expect(yamlOut.mime).toBe('text/yaml');
    expect(yamlOut.filename).toBe('sample.yaml');
    const yamlText = fromBuffer(yamlOut.bytes!);
    expect(yamlText.indexOf('a:')).toBeLessThan(yamlText.indexOf('z:'));

    const xmlRes = await engine.runTool({
      jobId: 'job-fmt-2',
      toolId: 'data-formatter',
      inputs: [{ id: '2', name: yamlOut.filename, mime: yamlOut.mime, bytes: yamlOut.bytes }],
      params: { targetFormat: 'xml', mode: 'pretty', indent: 2, sortKeys: false },
    });
    const xmlOut = xmlRes.outputs[0]!;
    expect(xmlOut.mime).toBe('application/xml');
    expect(fromBuffer(xmlOut.bytes!)).toContain('<nested>purna</nested>');

    const backToJson = await engine.runTool({
      jobId: 'job-fmt-3',
      toolId: 'data-formatter',
      inputs: [{ id: '3', name: xmlOut.filename, mime: xmlOut.mime, bytes: xmlOut.bytes }],
      params: { targetFormat: 'json', mode: 'minify', indent: 2, sortKeys: false },
    });
    expect(JSON.parse(fromBuffer(backToJson.outputs[0]!.bytes!)).root.a.nested).toBe('purna');
  });

  it('computes Web Crypto SHA-256/512/1 hashes and verifies expected digests', async () => {
    const engine = createLocalEngineApi(new MemoryScratchAdapter());
    // Standard NIST SHA-256 test vector for "abc"
    const expectedAbcSha256 = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';

    const matchRes = await engine.runTool({
      jobId: 'job-hash-match',
      toolId: 'checksum-verifier',
      inputs: [{ id: '1', name: 'abc.txt', mime: 'text/plain', bytes: toBuffer('abc') }],
      params: {
        algorithms: 'all',
        uppercase: false,
        outputFormat: 'json',
        expectedHash: expectedAbcSha256,
      },
    });

    const out = matchRes.outputs[0]!;
    expect(out.previewKind).toBe('checksum');
    if (out.previewKind === 'checksum') {
      expect(out.previewData.verificationStatus).toBe('match');
      expect(out.previewData.items[0]?.hashes['SHA-256']).toBe(expectedAbcSha256);
      expect(out.previewData.items[0]?.matchedAlgorithm).toBe('SHA-256');
    }

    const mismatchRes = await engine.runTool({
      jobId: 'job-hash-mismatch',
      toolId: 'checksum-verifier',
      inputs: [{ id: '1', name: 'abc.txt', mime: 'text/plain', bytes: toBuffer('abc') }],
      params: {
        algorithms: 'sha256',
        uppercase: true,
        outputFormat: 'sha256sum',
        expectedHash: '0000',
      },
    });

    const mismatchOut = mismatchRes.outputs[0]!;
    expect(mismatchOut.mime).toBe('text/plain');
    if (mismatchOut.previewKind === 'checksum') {
      expect(mismatchOut.previewData.verificationStatus).toBe('mismatch');
      expect(mismatchOut.previewData.items[0]?.hashes['SHA-256']).toBe(
        expectedAbcSha256.toUpperCase(),
      );
    }
  });

  it('generates structured split/unified diffs and downloadable .patch output', async () => {
    const engine = createLocalEngineApi(new MemoryScratchAdapter());
    const res = await engine.runTool({
      jobId: 'job-diff-1',
      toolId: 'text-diff',
      inputs: [
        { id: 'a', name: 'before.txt', mime: 'text/plain', rawText: 'alpha\nbeta\ngamma\n' },
        { id: 'b', name: 'after.txt', mime: 'text/plain', rawText: 'alpha\nBETA_EDIT\ngamma\ndelta\n' },
      ],
      params: { viewMode: 'split', contextLines: 2, ignoreWhitespace: false, ignoreCase: false },
    });

    const out = res.outputs[0]!;
    expect(out.mime).toBe('text/x-patch');
    expect(out.filename).toBe('changes.patch');
    expect(out.previewKind).toBe('diff');
    if (out.previewKind === 'diff') {
      expect(out.previewData.additions).toBe(2);
      expect(out.previewData.deletions).toBe(1);
      expect(out.previewData.patchText).toContain('-beta');
      expect(out.previewData.patchText).toContain('+BETA_EDIT');
    }

    const wsRes = await engine.runTool({
      jobId: 'job-diff-ws',
      toolId: 'text-diff',
      inputs: [
        { id: 'a', name: 'a.txt', mime: 'text/plain', rawText: '  hello   world  \n' },
        { id: 'b', name: 'b.txt', mime: 'text/plain', rawText: 'hello world\n' },
      ],
      params: { viewMode: 'split', contextLines: 3, ignoreWhitespace: true, ignoreCase: false },
    });
    const wsOut = wsRes.outputs[0]!;
    if (wsOut.previewKind === 'diff') {
      expect(wsOut.previewData.identical).toBe(true);
    }
  });

  it('cleans up OPFS/memory scratch space even when a job fails or cancels', async () => {
    const scratch = new MemoryScratchAdapter();
    const engine = createLocalEngineApi(scratch);
    await scratch.writeBytes('job-fail', 'temp.bin', new Uint8Array([1, 2, 3]));

    await expect(
      engine.runTool({
        jobId: 'job-fail',
        toolId: 'non-existent-tool',
        inputs: [],
        params: {},
      }),
    ).rejects.toThrow();

    await expect(scratch.readBytes('purna-scratch/job-fail/temp.bin')).rejects.toThrow();
  });
});
