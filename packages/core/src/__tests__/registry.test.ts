import { describe, expect, it } from 'vitest';
import { createBuiltinRegistry } from '../registry/builtins';
import { PluginRegistry } from '../registry/registry';
import { resolvePrivacyStatus, ToolConfigSchema } from '../registry/schema';

describe('PluginRegistry & ToolConfig Zod validation', () => {
  it('validates and registers all Phase 1 and Phase 2 built-in tools', () => {
    const registry = createBuiltinRegistry();
    expect(registry.listAll().length).toBeGreaterThanOrEqual(23);
    expect(registry.getById('data-formatter')?.domain).toBe('dev-text');
    expect(registry.getById('pdf-split')?.interactiveMode).toBe('pdf-pages');
    expect(registry.getById('duckdb-sql')?.interactiveMode).toBe('sql-query');
    expect(registry.getById('checksum-verifier')?.acceptedInputs).toContain('*/*');
    expect(registry.getById('text-diff')?.inputSlots.min).toBe(2);
  });

  it('rejects malformed configs and duplicate IDs', () => {
    const registry = new PluginRegistry();
    expect(() =>
      ToolConfigSchema.parse({
        id: 'Bad ID',
        name: 'Bad',
        description: 'Invalid kebab id',
        domain: 'dev-text',
        acceptedInputs: ['text/plain'],
        outputFormats: ['text/plain'],
        parameterSchema: [],
        engineTarget: 'wasm-worker',
        cloudFallbackThresholdMB: { mobile: 10, desktop: 50 },
      }),
    ).toThrow();

    const valid = createBuiltinRegistry().getById('data-formatter')!;
    registry.register(valid);
    expect(() => registry.register(valid)).toThrow(/Duplicate tool registration/);
  });

  it('filters compatible tools by dropped MIME types and downstream chaining outputs', () => {
    const registry = createBuiltinRegistry();

    const binaryCompatible = registry.findCompatibleForMimes(['application/pdf']);
    expect(binaryCompatible.map((t) => t.id)).toContain('pdf-split');
    expect(binaryCompatible.map((t) => t.id)).toContain('checksum-verifier');
    expect(binaryCompatible.map((t) => t.id)).toContain('archive-create');
    expect(binaryCompatible.map((t) => t.id)).not.toContain('data-formatter');

    const twoJsonCompatible = registry.findCompatibleForMimes([
      'application/json',
      'application/json',
    ]);
    expect(twoJsonCompatible.map((t) => t.id)).toContain('text-diff');
    expect(twoJsonCompatible.map((t) => t.id)).toContain('checksum-verifier');
    expect(twoJsonCompatible.map((t) => t.id)).not.toContain('data-formatter');

    const chainFromPatch = registry.findDownstreamChainingTools('text/x-patch', 'text-diff');
    expect(chainFromPatch.map((t) => t.id)).toContain('checksum-verifier');

    const pngCompatible = registry.findCompatibleForMimes(['image/png']);
    expect(pngCompatible[0]?.domain).toBe('images');
    expect(['image-convert', 'image-resize']).toContain(pngCompatible[0]?.id);
  });

  it('searches by natural intent keywords and resolves privacy indicators', () => {
    const registry = createBuiltinRegistry();
    expect(registry.search('sha256')[0]?.id).toBe('checksum-verifier');
    expect(registry.search('yaml')[0]?.id).toBe('data-formatter');
    expect(registry.search('diff viewer')[0]?.id).toBe('text-diff');
    expect(registry.search('patch').map((t) => t.id)).toEqual(
      expect.arrayContaining(['text-diff', 'docx-compare', 'pdf-compare']),
    );

    expect(
      resolvePrivacyStatus(
        { engineTarget: 'wasm-worker', cloudFallbackThresholdMB: { mobile: 10, desktop: 50 } },
        1024,
        false,
      ).label,
    ).toBe('Processed locally on your device');

    expect(
      resolvePrivacyStatus(
        { engineTarget: 'hybrid', cloudFallbackThresholdMB: { mobile: 10, desktop: 50 } },
        20 * 1024 * 1024,
        true,
      ).label,
    ).toBe('Encrypted cloud conversion (auto-deleted in 60m)');
  });
});
