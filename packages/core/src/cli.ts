#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { detectFileType } from './detection/detect';
import { createArchivesEngineApi } from './domains/archives';
import { createDevTextEngineApi } from './domains/dev-text';
import { createDocsEngineApi } from './domains/docs';
import { createEbooksEngineApi } from './domains/ebooks';
import { createFontsEngineApi } from './domains/fonts';
import { createImagesEngineApi } from './domains/images';
import { createPdfEngineApi } from './domains/pdf';
import { createSpreadsheetsEngineApi } from './domains/spreadsheets';
import { executeWorkflowSteps, type LocalExecutorFn } from './graph/pipeline-runner';
import { defaultRegistry } from './registry/builtins';
import { buildDefaultParams, resolveToolTier, type ToolDomain } from './registry/schema';
import { MemoryScratchAdapter } from './storage/opfs';
import { toArrayBuffer } from './tools/runner';
import type { WorkerEngineApi, WorkerInputPayload, WorkerOutputArtifact } from './worker/protocol';
import { parseWorkflowRecipeJson } from './workflows/schema';

type DomainFactory = (scratch: MemoryScratchAdapter) => WorkerEngineApi;

function writeArtifactToDir(artifact: WorkerOutputArtifact, outDir: string) {
  if (!artifact.bytes) {
    throw new Error(`Artifact "${artifact.filename}" did not return inline bytes.`);
  }
  fs.mkdirSync(outDir, { recursive: true });
  const target = path.join(outDir, path.basename(artifact.filename));
  fs.writeFileSync(target, Buffer.from(artifact.bytes));
  return {
    outputPath: target,
    filename: artifact.filename,
    byteSize: artifact.bytes.byteLength,
  };
}

const NODE_DOMAIN_FACTORIES: Partial<Record<ToolDomain, DomainFactory>> = {
  'dev-text': createDevTextEngineApi,
  pdf: createPdfEngineApi,
  spreadsheets: createSpreadsheetsEngineApi,
  docs: createDocsEngineApi,
  archives: createArchivesEngineApi,
  ebooks: createEbooksEngineApi,
  fonts: createFontsEngineApi,
  images: createImagesEngineApi,
};

export function createNodeLocalExecutor(): LocalExecutorFn {
  const scratch = new MemoryScratchAdapter();
  const cache = new Map<ToolDomain, WorkerEngineApi>();

  return async (domain, request, onProgress) => {
    let api = cache.get(domain);
    if (!api) {
      const factory = NODE_DOMAIN_FACTORIES[domain];
      if (!factory) {
        throw new Error(
          `Domain "${domain}" requires browser WebCodecs/FFmpeg or cloud workers and cannot run in headless Node CLI.`,
        );
      }
      api = factory(scratch);
      cache.set(domain, api);
    }
    return api.runTool(request, onProgress);
  };
}

function loadInputPayload(filePath: string, index = 0): WorkerInputPayload {
  const rawBuf = fs.readFileSync(filePath);
  const view = new Uint8Array(rawBuf.buffer, rawBuf.byteOffset, rawBuf.byteLength);
  const bytes = toArrayBuffer(view);
  const detected = detectFileType(view.subarray(0, 64), path.basename(filePath));
  return {
    id: `cli-in-${index}`,
    name: path.basename(filePath),
    mime: detected.mime,
    bytes,
  };
}

function parseFlagValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1) return undefined;
  const val = args[idx + 1];
  if (!val || val.startsWith('--')) {
    throw new Error(`Missing value after ${flag}.`);
  }
  return val;
}

export async function runCli(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  if (!command || command === '--help' || command === '-h') {
    process.stdout.write(
      [
        'Purna Headless Workflow CLI (@purna/core)',
        '',
        'Usage:',
        '  purna list [--domain <domain>]',
        '  purna run <recipe.json> <inputFile> [--out <dir>]',
        '  purna exec <toolId> <inputFile...> [--params <json>] [--out <dir>]',
        '',
      ].join('\n'),
    );
    return 0;
  }

  if (command === 'list') {
    const domainFilter = parseFlagValue(rest, '--domain');
    const items = defaultRegistry
      .listAll()
      .filter((t) => !domainFilter || t.domain === domainFilter)
      .map((t) => ({
        id: t.id,
        domain: t.domain,
        tier: resolveToolTier(t),
        engineTarget: t.engineTarget,
      }));
    process.stdout.write(`${JSON.stringify({ count: items.length, tools: items }, null, 2)}\n`);
    return 0;
  }

  if (command === 'run') {
    const recipePath = rest[0];
    const inputPath = rest[1];
    if (!recipePath || !inputPath) {
      throw new Error('Usage: purna run <recipe.json> <inputFile> [--out <dir>]');
    }
    const outDir = path.resolve(parseFlagValue(rest, '--out') ?? './purna-out');
    const recipe = parseWorkflowRecipeJson(fs.readFileSync(recipePath, 'utf8'));
    const inputPayload = loadInputPayload(path.resolve(inputPath));
    const runLocal = createNodeLocalExecutor();

    const result = await executeWorkflowSteps({
      steps: recipe.steps.map((s) => ({
        toolId: s.toolId,
        label: s.label,
        params: s.params,
      })),
      initialInputs: [inputPayload],
      runLocal,
    });

    const written = writeArtifactToDir(result.finalArtifact, outDir);

    process.stdout.write(
      `${JSON.stringify(
        {
          status: 'ok',
          recipe: recipe.name,
          stepsExecuted: recipe.steps.length,
          durationMs: Math.round(result.durationMs * 100) / 100,
          ...written,
        },
        null,
        2,
      )}\n`,
    );
    return 0;
  }

  if (command === 'exec') {
    const toolId = rest[0];
    const outDir = path.resolve(parseFlagValue(rest, '--out') ?? './purna-out');
    const rawParamsStr = parseFlagValue(rest, '--params');
    const params: Record<string, unknown> = rawParamsStr ? JSON.parse(rawParamsStr) : {};
    const fileArgs: string[] = [];
    for (let i = 1; i < rest.length; i += 1) {
      if (rest[i] === '--out' || rest[i] === '--params') {
        i += 1;
        continue;
      }
      fileArgs.push(rest[i]!);
    }
    if (!toolId || fileArgs.length === 0) {
      throw new Error('Usage: purna exec <toolId> <inputFile...> [--params <json>] [--out <dir>]');
    }
    const tool = defaultRegistry.getById(toolId);
    if (!tool) {
      throw new Error(`Unknown tool "${toolId}".`);
    }
    const runLocal = createNodeLocalExecutor();
    const inputs = fileArgs.map((p, idx) => loadInputPayload(path.resolve(p), idx));
    const res = await runLocal(tool.domain, {
      jobId: `cli-${Date.now()}`,
      toolId: tool.id,
      inputs,
      params: { ...buildDefaultParams(tool), ...params },
    });

    const written = res.outputs.map((art) => writeArtifactToDir(art, outDir));
    process.stdout.write(`${JSON.stringify({ status: 'ok', toolId, outputs: written }, null, 2)}\n`);
    return 0;
  }

  throw new Error(`Unknown command "${command}". Run "purna --help" for usage.`);
}

const isEntrypoint =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  Boolean(process.argv[1]) &&
  /(?:cli\.(?:ts|mjs|js))$/.test(process.argv[1]!);

if (isEntrypoint) {
  runCli(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      process.stderr.write(`purna: ${msg}\n`);
      process.exit(1);
    },
  );
}
