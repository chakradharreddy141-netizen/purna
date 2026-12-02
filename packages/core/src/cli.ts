#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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

function uniqueOutputTarget(outDir: string, rawFilename: string, used?: Set<string>): string {
  const base = path.basename(rawFilename) || 'output.bin';
  if (!used) return path.join(outDir, base);
  if (!used.has(base)) {
    used.add(base);
    return path.join(outDir, base);
  }
  const ext = path.extname(base);
  const stem = ext ? base.slice(0, -ext.length) : base;
  let idx = 2;
  while (used.has(`${stem}-${idx}${ext}`)) idx += 1;
  const candidate = `${stem}-${idx}${ext}`;
  used.add(candidate);
  return path.join(outDir, candidate);
}

function writeArtifactToDir(artifact: WorkerOutputArtifact, outDir: string, used?: Set<string>) {
  if (!artifact.bytes) {
    throw new Error(`Artifact "${artifact.filename}" did not return inline bytes.`);
  }
  fs.mkdirSync(outDir, { recursive: true });
  const target = uniqueOutputTarget(outDir, artifact.filename, used);
  fs.writeFileSync(target, Buffer.from(artifact.bytes));
  return {
    outputPath: target,
    filename: path.basename(target),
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
  const detected = detectFileType(view.subarray(0, 8192), path.basename(filePath));
  return {
    id: `cli-in-${index}`,
    name: path.basename(filePath),
    mime: detected.mime,
    bytes,
  };
}

interface ParsedCliArgs {
  positionals: string[];
  flags: Map<string, string>;
}

function parseCliArgs(args: string[], valueFlags: Set<string>): ParsedCliArgs {
  const positionals: string[] = [];
  const flags = new Map<string, string>();
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === '--') {
      positionals.push(...args.slice(i + 1));
      break;
    }
    if (arg.startsWith('--')) {
      const eqIdx = arg.indexOf('=');
      if (eqIdx !== -1) {
        const name = arg.slice(0, eqIdx);
        const value = arg.slice(eqIdx + 1);
        if (!valueFlags.has(name)) {
          throw new Error(`Unknown flag "${name}".`);
        }
        if (!value) {
          throw new Error(`Missing value after ${name}=.`);
        }
        flags.set(name, value);
        continue;
      }
      if (!valueFlags.has(arg)) {
        throw new Error(`Unknown flag "${arg}".`);
      }
      const next = args[i + 1];
      if (!next || next.startsWith('--')) {
        throw new Error(`Missing value after ${arg}.`);
      }
      flags.set(arg, next);
      i += 1;
      continue;
    }
    positionals.push(arg);
  }
  return { positionals, flags };
}

function parseParamsJson(rawParamsStr: string | undefined): Record<string, unknown> {
  if (!rawParamsStr) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawParamsStr);
  } catch (err) {
    throw new Error(`Invalid --params JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('--params must be a JSON object (e.g. \'{"targetFormat":"yaml"}\').');
  }
  return parsed as Record<string, unknown>;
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
    const { positionals, flags } = parseCliArgs(rest, new Set(['--domain']));
    if (positionals.length > 0) {
      throw new Error(`Unexpected argument "${positionals[0]}" for "purna list".`);
    }
    const domainFilter = flags.get('--domain');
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
    const { positionals, flags } = parseCliArgs(rest, new Set(['--out']));
    const [recipePath, inputPath] = positionals;
    if (!recipePath || !inputPath) {
      throw new Error('Usage: purna run <recipe.json> <inputFile> [--out <dir>]');
    }
    const outDir = path.resolve(flags.get('--out') ?? './purna-out');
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

    const maybeFinalOutputs = (result as { finalOutputs?: WorkerOutputArtifact[] }).finalOutputs;
    const artifactsToWrite =
      Array.isArray(maybeFinalOutputs) && maybeFinalOutputs.length > 0
        ? maybeFinalOutputs
        : result.stepOutputs.length > 0
          ? result.stepOutputs
          : [result.finalArtifact];
    const used = new Set<string>();
    const writtenOutputs = artifactsToWrite.map((art) => writeArtifactToDir(art, outDir, used));
    const finalWritten = writtenOutputs[writtenOutputs.length - 1]!;

    process.stdout.write(
      `${JSON.stringify(
        {
          status: 'ok',
          recipe: recipe.name,
          stepsExecuted: recipe.steps.length,
          durationMs: Math.round(result.durationMs * 100) / 100,
          ...finalWritten,
          outputs: writtenOutputs,
        },
        null,
        2,
      )}\n`,
    );
    return 0;
  }

  if (command === 'exec') {
    const { positionals, flags } = parseCliArgs(rest, new Set(['--out', '--params']));
    const [toolId, ...fileArgs] = positionals;
    const outDir = path.resolve(flags.get('--out') ?? './purna-out');
    const params = parseParamsJson(flags.get('--params'));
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

    const used = new Set<string>();
    const written = res.outputs.map((art) => writeArtifactToDir(art, outDir, used));
    process.stdout.write(`${JSON.stringify({ status: 'ok', toolId, outputs: written }, null, 2)}\n`);
    return 0;
  }

  throw new Error(`Unknown command "${command}". Run "purna --help" for usage.`);
}

const isEntrypoint = (() => {
  if (typeof process === 'undefined' || !Array.isArray(process.argv) || !process.argv[1]) {
    return false;
  }
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return /(?:cli\.(?:ts|mjs|js))$/.test(process.argv[1]);
  }
})();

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
