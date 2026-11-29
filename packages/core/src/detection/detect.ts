import type { ToolDomain } from '../registry/schema';
import { detectBinaryMagic } from './signatures';

export interface DetectedFileInfo {
  mime: string;
  extension: string;
  domainHint: ToolDomain | 'unknown';
  confidence: 'magic' | 'heuristic' | 'fallback';
  declaredExtension: string | null;
  extensionMismatch: boolean;
}

const EXTENSION_ALIASES: Record<string, string[]> = {
  jpg: ['jpg', 'jpeg', 'jpe'],
  yaml: ['yaml', 'yml'],
  html: ['html', 'htm'],
  md: ['md', 'markdown'],
  tif: ['tif', 'tiff'],
  txt: ['txt', 'text', 'log', 'ini', 'env', 'conf', 'cfg', 'css', 'js', 'ts'],
  sqlite: ['sqlite', 'db', 'sqlite3'],
  pem: ['pem', 'crt', 'cer', 'key', 'pub'],
  eml: ['eml', 'mht'],
  ics: ['ics', 'ical', 'ifb'],
  tar: ['tar'],
  cbz: ['cbz'],
  toml: ['toml'],
  sql: ['sql'],
  json: ['json', 'har', 'webmanifest'],
  mp3: ['mp3'],
  wav: ['wav', 'wave'],
  m4a: ['m4a', 'mp4', 'm4b'],
  aac: ['aac', 'adts'],
  ogg: ['ogg', 'oga', 'opus'],
  flac: ['flac'],
  mp4: ['mp4', 'm4v'],
  mkv: ['mkv', 'mka'],
  mov: ['mov', 'qt'],
  webm: ['webm'],
  avi: ['avi'],
  srt: ['srt'],
  vtt: ['vtt'],
  lrc: ['lrc'],
  ass: ['ass', 'ssa'],
  psd: ['psd', 'psb'],
  tiff: ['tiff', 'tif'],
  eps: ['eps', 'ps'],
  mobi: ['mobi', 'azw', 'azw3', 'prc'],
};

function extractDeclaredExtension(filename?: string): string | null {
  if (!filename) return null;
  const trimmed = filename.trim().toLowerCase();
  const lastDot = trimmed.lastIndexOf('.');
  if (lastDot <= 0 || lastDot === trimmed.length - 1) return null;
  return trimmed.slice(lastDot + 1);
}

function extensionsCompatible(detectedExt: string, declaredExt: string | null): boolean {
  if (!declaredExt) return true;
  if (detectedExt === declaredExt) return true;
  const aliases = EXTENSION_ALIASES[detectedExt];
  if (aliases && aliases.includes(declaredExt)) return true;
  // Plain text files may carry specialized code/config extensions like .ts, .env, .ini
  if (detectedExt === 'txt' && declaredExt !== 'bin') return true;
  return false;
}

function decodeUtf8TextIfSafe(bytes: Uint8Array): string | null {
  // Strip UTF-8 BOM if present
  const hasBom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  const slice = hasBom ? bytes.subarray(3) : bytes;

  // Reject binary control characters (except tab, LF, CR, FF, BS)
  for (let i = 0; i < slice.length; i += 1) {
    const b = slice[i] ?? 0;
    if (b === 0) return null;
    if (b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d && b !== 0x0c && b !== 0x08) {
      return null;
    }
  }

  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(slice);
  } catch {
    return null;
  }
}

function detectCsvOrTsv(lines: string[], delimiter: ',' | '\t'): boolean {
  if (lines.length < 2) return false;
  const counts = lines.slice(0, 6).map((line) => line.split(delimiter).length);
  const firstCount = counts[0] ?? 0;
  if (firstCount < 2) return false;
  return counts.every((count) => count === firstCount);
}

function looksLikeYaml(text: string): boolean {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.trim() !== '' && !line.trim().startsWith('#'));
  if (lines.length === 0) return false;
  if (lines[0]?.trim() === '---') return true;

  const kvLines = lines.filter((line) => /^[A-Za-z0-9_.-]+:\s*(.+)?$/.test(line.trim()));
  const listLines = lines.filter((line) => /^-\s+\S+/.test(line.trim()));
  return kvLines.length >= 2 || (kvLines.length >= 1 && listLines.length >= 1);
}

function looksLikeToml(text: string): boolean {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'));
  if (lines.length === 0) return false;
  const assignCount = lines.filter((line) =>
    /^[A-Za-z0-9_.-]+\s*=\s*(?:"[^"]*"|'[^']*'|\[|\{|\d+|true|false)/.test(line),
  ).length;
  const tableHeader = lines.some((line) => /^\[[A-Za-z0-9_.-]+\]$/.test(line));
  return assignCount >= 2 || (tableHeader && assignCount >= 1);
}

function looksLikeEml(text: string): boolean {
  const head = text.split(/\r?\n\r?\n/, 1)[0] ?? '';
  const headerMatches = head.match(
    /^(?:From|To|Subject|Date|MIME-Version|Content-Type|Message-ID|Return-Path|Delivered-To):\s*.+/gim,
  );
  return (headerMatches?.length ?? 0) >= 2;
}

function detectTextHeuristic(
  text: string,
  declaredExtension: string | null,
): {
  mime: string;
  extension: string;
  domainHint: ToolDomain;
} {
  const trimmed = text.trim();
  if (!trimmed) {
    return { mime: 'text/plain', extension: 'txt', domainHint: 'dev-text' };
  }

  // Subtitles: WebVTT / SRT / LRC / ASS
  if (/^WEBVTT(?:\s|$)/i.test(trimmed)) {
    return { mime: 'text/vtt', extension: 'vtt', domainHint: 'video' };
  }
  if (/^\d+\r?\n\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}\s+-->\s+\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}/.test(trimmed)) {
    return { mime: 'application/x-subrip', extension: 'srt', domainHint: 'video' };
  }
  if (/^\[(?:Script Info|V4\+? Styles|Events)\]/im.test(trimmed)) {
    return { mime: 'text/x-ssa', extension: 'ass', domainHint: 'video' };
  }
  if (/^\[(?:\d{1,3}:\d{2}(?:\.\d{1,3})?)\]/m.test(trimmed)) {
    return { mime: 'text/lrc', extension: 'lrc', domainHint: 'video' };
  }

  // RTF, iCalendar (.ics), PEM Certificates/Keys, RFC822 Email (.eml)
  if (/^\{\\rtf\d*/i.test(trimmed)) {
    return { mime: 'application/rtf', extension: 'rtf', domainHint: 'docs' };
  }
  if (/^BEGIN:VCALENDAR/i.test(trimmed)) {
    return { mime: 'text/calendar', extension: 'ics', domainHint: 'docs' };
  }
  if (/^-----BEGIN (?:[A-Z0-9 ]+)-----/m.test(trimmed)) {
    return { mime: 'application/x-pem-file', extension: 'pem', domainHint: 'dev-text' };
  }
  if (looksLikeEml(trimmed)) {
    return { mime: 'message/rfc822', extension: 'eml', domainHint: 'docs' };
  }

  // SVG / HTML / XML
  if (/^<(?:!DOCTYPE\s+svg|\?xml[^>]*>\s*<svg|svg[\s>])/i.test(trimmed) || /<svg[\s>][\s\S]*<\/svg>/i.test(trimmed)) {
    return { mime: 'image/svg+xml', extension: 'svg', domainHint: 'images' };
  }
  if (/^<!doctype\s+html/i.test(trimmed) || /^<html[\s>]/i.test(trimmed)) {
    return { mime: 'text/html', extension: 'html', domainHint: 'docs' };
  }
  if (/^<\?xml[\s?]/i.test(trimmed) || /^<([A-Za-z_][\w.-]*)(?:\s[^>]*)?>[\s\S]*<\/\1>\s*$/.test(trimmed)) {
    return { mime: 'application/xml', extension: 'xml', domainHint: 'dev-text' };
  }

  // JSON (including .har HTTP archives)
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed === 'object' && parsed !== null) {
        return {
          mime: declaredExtension === 'har' ? 'application/har+json' : 'application/json',
          extension: declaredExtension === 'har' ? 'har' : 'json',
          domainHint: 'dev-text',
        };
      }
    } catch {
      if (trimmed.length >= 7500 && /^(\{\s*"[^"]+"\s*:|\[\s*[\{"\d\-tfn])/.test(trimmed)) {
        return {
          mime: declaredExtension === 'har' ? 'application/har+json' : 'application/json',
          extension: declaredExtension === 'har' ? 'har' : 'json',
          domainHint: 'dev-text',
        };
      }
    }
  }

  const nonEmptyLines = trimmed
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  if (detectCsvOrTsv(nonEmptyLines, '\t')) {
    return { mime: 'text/tab-separated-values', extension: 'tsv', domainHint: 'spreadsheets' };
  }
  if (detectCsvOrTsv(nonEmptyLines, ',')) {
    return { mime: 'text/csv', extension: 'csv', domainHint: 'spreadsheets' };
  }

  if (looksLikeToml(trimmed)) {
    return { mime: 'application/toml', extension: 'toml', domainHint: 'dev-text' };
  }

  if (looksLikeYaml(trimmed)) {
    return { mime: 'text/yaml', extension: 'yaml', domainHint: 'dev-text' };
  }

  if (
    declaredExtension === 'sql' ||
    /^(?:SELECT|INSERT\s+INTO|UPDATE\s+\S+\s+SET|DELETE\s+FROM|CREATE\s+(?:OR\s+REPLACE\s+)?(?:TABLE|VIEW|INDEX)|WITH\s+\S+\s+AS|ALTER\s+TABLE)\b/i.test(
      trimmed,
    )
  ) {
    return { mime: 'application/sql', extension: 'sql', domainHint: 'dev-text' };
  }

  // Markdown
  if (/^#{1,6}\s+\S+/m.test(trimmed) || /^```/m.test(trimmed) || /\[[^\]]+\]\([^)]+\)/.test(trimmed)) {
    return { mime: 'text/markdown', extension: 'md', domainHint: 'docs' };
  }

  return { mime: 'text/plain', extension: 'txt', domainHint: 'dev-text' };
}

export function detectFileType(bytes: Uint8Array, filename?: string): DetectedFileInfo {
  const declaredExtension = extractDeclaredExtension(filename);
  const headerSlice = bytes.subarray(0, 8192);

  const magic = detectBinaryMagic(headerSlice);
  if (magic) {
    if (magic.mime === 'application/zip' && declaredExtension === 'cbz') {
      return {
        mime: 'application/x-cbz',
        extension: 'cbz',
        domainHint: 'ebooks',
        confidence: 'magic',
        declaredExtension,
        extensionMismatch: false,
      };
    }
    return {
      mime: magic.mime,
      extension: magic.extension,
      domainHint: magic.domainHint,
      confidence: 'magic',
      declaredExtension,
      extensionMismatch: !extensionsCompatible(magic.extension, declaredExtension),
    };
  }

  const utf8Text = decodeUtf8TextIfSafe(headerSlice);
  if (utf8Text !== null) {
    const heuristic = detectTextHeuristic(utf8Text, declaredExtension);
    return {
      mime: heuristic.mime,
      extension: heuristic.extension,
      domainHint: heuristic.domainHint,
      confidence: heuristic.mime === 'text/plain' ? 'fallback' : 'heuristic',
      declaredExtension,
      extensionMismatch:
        heuristic.mime !== 'text/plain' && !extensionsCompatible(heuristic.extension, declaredExtension),
    };
  }

  return {
    mime: 'application/octet-stream',
    extension: declaredExtension ?? 'bin',
    domainHint: 'unknown',
    confidence: 'fallback',
    declaredExtension,
    extensionMismatch: false,
  };
}
