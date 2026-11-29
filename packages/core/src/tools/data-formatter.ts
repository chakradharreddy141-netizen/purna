import { XMLBuilder, XMLParser, XMLValidator } from 'fast-xml-parser';
import yaml from 'js-yaml';
import { parse as parseToml, stringify as stringifyToml } from 'smol-toml';
import { detectFileType } from '../detection/detect';
import type {
  WorkerInputPayload,
  WorkerOutputArtifact,
  WorkerProgressEvent,
} from '../worker/protocol';

export type StructuredFormat = 'json' | 'yaml' | 'xml' | 'toml' | 'ini';

export interface DataFormatterParams {
  targetFormat?: 'auto' | StructuredFormat;
  mode?: 'pretty' | 'minify';
  indent?: number;
  sortKeys?: boolean;
}

function decodeInputText(input: WorkerInputPayload): string {
  if (typeof input.rawText === 'string') return input.rawText;
  if (input.bytes) return new TextDecoder('utf-8', { fatal: false }).decode(input.bytes);
  throw new Error('Data Formatter requires either file bytes or raw text input.');
}

function parseIni(text: string): Record<string, unknown> {
  const root: Record<string, unknown> = {};
  let section: Record<string, unknown> = root;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    const secMatch = /^\[([^\]]+)\]$/.exec(line);
    if (secMatch) {
      const name = secMatch[1]!.trim();
      const existing = root[name];
      section =
        existing && typeof existing === 'object' && !Array.isArray(existing)
          ? (existing as Record<string, unknown>)
          : {};
      root[name] = section;
      continue;
    }
    const eqIdx = line.indexOf('=');
    if (eqIdx > 0) {
      const key = line.slice(0, eqIdx).trim();
      let val: string | number | boolean = line.slice(eqIdx + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      } else if (val === 'true') val = true;
      else if (val === 'false') val = false;
      else if (/^-?\d+(?:\.\d+)?$/.test(val)) val = Number(val);
      section[key] = val;
    }
  }
  return root;
}

function stringifyIni(value: unknown): string {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return `value=${String(value ?? '')}\n`;
  }
  const obj = value as Record<string, unknown>;
  const rootLines: string[] = [];
  const sections: string[] = [];
  for (const [k, v] of Object.entries(obj)) {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const lines = [`[${k}]`];
      for (const [sk, sv] of Object.entries(v as Record<string, unknown>)) {
        lines.push(`${sk}=${typeof sv === 'object' ? JSON.stringify(sv) : String(sv ?? '')}`);
      }
      sections.push(lines.join('\n'));
    } else {
      rootLines.push(`${k}=${typeof v === 'object' ? JSON.stringify(v) : String(v ?? '')}`);
    }
  }
  return `${[...rootLines, ...sections].filter(Boolean).join('\n\n')}\n`;
}

function inferSourceFormat(input: WorkerInputPayload, text: string): StructuredFormat {
  const mime = input.mime.toLowerCase();
  const lowerName = input.name.toLowerCase();
  if (mime === 'application/json' || mime === 'application/har+json') return 'json';
  if (mime === 'application/toml' || lowerName.endsWith('.toml')) return 'toml';
  if (lowerName.endsWith('.ini') || lowerName.endsWith('.env') || lowerName.endsWith('.conf')) return 'ini';
  if (mime === 'text/yaml' || mime === 'application/yaml') return 'yaml';
  if (mime === 'application/xml' || mime === 'text/xml') return 'xml';

  const detected = detectFileType(new TextEncoder().encode(text), input.name);
  if (detected.mime === 'application/json' || detected.mime === 'application/har+json') return 'json';
  if (detected.mime === 'application/toml') return 'toml';
  if (detected.mime === 'text/yaml') return 'yaml';
  if (detected.mime === 'application/xml') return 'xml';

  const trimmed = text.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) return 'json';
  if (trimmed.startsWith('<')) return 'xml';
  if (/^[A-Za-z0-9_.-]+\s*=/m.test(trimmed)) return 'toml';
  return 'yaml';
}

function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortKeysDeep);
  }
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort((a, b) => a.localeCompare(b))) {
      sorted[key] = sortKeysDeep(record[key]);
    }
    return sorted;
  }
  return value;
}

function parseInputData(sourceFormat: StructuredFormat, text: string): unknown {
  if (!text.trim()) {
    throw new Error('Input is empty. Provide valid JSON, YAML, TOML, INI, or XML.');
  }

  if (sourceFormat === 'json') {
    try {
      return JSON.parse(text);
    } catch (error) {
      throw new Error(`Invalid JSON: ${(error as Error).message}`);
    }
  }

  if (sourceFormat === 'toml') {
    try {
      return parseToml(text);
    } catch (error) {
      throw new Error(`Invalid TOML: ${(error as Error).message}`);
    }
  }

  if (sourceFormat === 'ini') {
    return parseIni(text);
  }

  if (sourceFormat === 'yaml') {
    try {
      const parsed = yaml.load(text);
      if (parsed === undefined) {
        throw new Error('YAML document produced an empty value.');
      }
      return parsed;
    } catch (error) {
      throw new Error(`Invalid YAML: ${(error as Error).message}`);
    }
  }

  const validation = XMLValidator.validate(text);
  if (validation !== true) {
    const err = validation.err;
    throw new Error(`Invalid XML (line ${err.line}, col ${err.col}): ${err.msg}`);
  }
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    trimValues: true,
    parseTagValue: true,
  });
  return parser.parse(text);
}

function ensureSingleXmlRoot(value: unknown): Record<string, unknown> {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    const keys = Object.keys(value as Record<string, unknown>).filter((k) => !k.startsWith('?'));
    if (keys.length === 1) {
      return value as Record<string, unknown>;
    }
    return { root: value };
  }
  return { root: { item: value } };
}

function serializeOutput(
  value: unknown,
  targetFormat: StructuredFormat,
  mode: 'pretty' | 'minify',
  indent: number,
): { text: string; mime: string; ext: string } {
  if (targetFormat === 'json') {
    const text =
      mode === 'minify' ? JSON.stringify(value) : `${JSON.stringify(value, null, indent)}\n`;
    return { text, mime: 'application/json', ext: 'json' };
  }

  if (targetFormat === 'toml') {
    const tableObj =
      value !== null && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : { value };
    const text = `${stringifyToml(tableObj).trim()}\n`;
    return { text, mime: 'application/toml', ext: 'toml' };
  }

  if (targetFormat === 'ini') {
    return { text: stringifyIni(value), mime: 'text/plain', ext: 'ini' };
  }

  if (targetFormat === 'yaml') {
    const text = yaml.dump(value, {
      indent,
      flowLevel: mode === 'minify' ? 0 : -1,
      lineWidth: -1,
      noRefs: true,
    });
    return { text, mime: 'text/yaml', ext: 'yaml' };
  }

  const builder = new XMLBuilder({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    format: mode === 'pretty',
    indentBy: ' '.repeat(indent),
    suppressEmptyNode: true,
  });
  const xmlBody = builder.build(ensureSingleXmlRoot(value));
  const text = mode === 'pretty' ? `${xmlBody.trimEnd()}\n` : xmlBody.trim();
  return { text, mime: 'application/xml', ext: 'xml' };
}

function replaceExtension(filename: string, nextExt: string): string {
  const base = filename.replace(/\.[^.]+$/, '') || 'formatted';
  return `${base}.${nextExt}`;
}

export async function runDataFormatter(
  jobId: string,
  inputs: WorkerInputPayload[],
  rawParams: Record<string, unknown>,
  onProgress?: (event: WorkerProgressEvent) => void,
): Promise<WorkerOutputArtifact[]> {
  const input = inputs[0];
  if (!input) {
    throw new Error('Data Formatter requires one input file or text block.');
  }

  onProgress?.({ jobId, stage: 'reading', percent: 15, message: 'Inspecting source structure' });
  const rawText = decodeInputText(input);
  const sourceFormat = inferSourceFormat(input, rawText);

  const params: DataFormatterParams = {
    targetFormat: (rawParams.targetFormat as DataFormatterParams['targetFormat']) ?? 'auto',
    mode: (rawParams.mode as DataFormatterParams['mode']) ?? 'pretty',
    indent: typeof rawParams.indent === 'number' ? rawParams.indent : 2,
    sortKeys: Boolean(rawParams.sortKeys),
  };

  onProgress?.({ jobId, stage: 'processing', percent: 55, message: `Parsing ${sourceFormat.toUpperCase()}` });
  const parsed = parseInputData(sourceFormat, rawText);
  const normalized = params.sortKeys ? sortKeysDeep(parsed) : parsed;

  const targetFormat: StructuredFormat =
    params.targetFormat && params.targetFormat !== 'auto' ? params.targetFormat : sourceFormat;
  const mode = params.mode === 'minify' ? 'minify' : 'pretty';
  const indent = Math.max(2, Math.min(8, params.indent ?? 2));

  const serialized = serializeOutput(normalized, targetFormat, mode, indent);
  const encoded = new TextEncoder().encode(serialized.text);

  onProgress?.({ jobId, stage: 'writing', percent: 95, message: 'Preparing formatted output' });

  return [
    {
      id: `${jobId}-output-0`,
      filename: replaceExtension(input.name, serialized.ext),
      mime: serialized.mime,
      bytes: encoded.buffer,
      previewKind: 'code',
      previewData: {
        text: serialized.text,
        sourceFormat,
        targetFormat,
        mode,
        lineCount: serialized.text.split(/\r?\n/).length,
        byteSize: encoded.byteLength,
      },
    },
  ];
}
