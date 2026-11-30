import { structuredPatch } from 'diff';
import { unzipSync, zipSync } from 'fflate';
import { XMLParser } from 'fast-xml-parser';
import mammoth from 'mammoth';
import { marked, type Token, type Tokens } from 'marked';
import {
  Document,
  HeadingLevel,
  ImageRun,
  Packer,
  PageBreak,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { escapeXml, toWinAnsiSafe } from '../../tools/binary-helpers';
import {
  getInputBytes,
  getInputText,
  replaceExtension,
  toArrayBuffer,
  type LocalToolHandler,
} from '../../tools/runner';
import type { DiffHunkData, DiffLineEntry } from '../../worker/protocol';

const UTF8_DECODER = new TextDecoder('utf-8', { fatal: false });
const UTF8_ENCODER = new TextEncoder();

export function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, num) => String.fromCharCode(Number(num)))
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

export function stripTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, ''));
}

/** Pure-JS HTML-to-Markdown converter safe inside Web Workers without DOM access. */
export function htmlToMarkdown(rawHtml: string, options: { stripImages?: boolean } = {}): string {
  let html = rawHtml
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '');

  if (options.stripImages) {
    html = html.replace(/<img\b[^>]*>/gi, '');
  } else {
    html = html.replace(/<img\b[^>]*>/gi, (tag) => {
      const src = /src=["']([^"']*)["']/i.exec(tag)?.[1] ?? '';
      const alt = /alt=["']([^"']*)["']/i.exec(tag)?.[1] ?? '';
      return src ? `![${decodeHtmlEntities(alt)}](${src})` : '';
    });
  }

  html = html.replace(/<pre[^>]*>\s*(?:<code[^>]*>)?([\s\S]*?)(?:<\/code>)?\s*<\/pre>/gi, (_, code) => {
    return `\n\n\`\`\`\n${decodeHtmlEntities(code).trim()}\n\`\`\`\n\n`;
  });

  for (let level = 1; level <= 6; level += 1) {
    const regex = new RegExp(`<h${level}[^>]*>([\\s\\S]*?)<\\/h${level}>`, 'gi');
    html = html.replace(regex, (_, inner) => `\n\n${'#'.repeat(level)} ${stripTags(inner).trim()}\n\n`);
  }

  html = html.replace(/<a\b[^>]*href=["']([^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, href, label) => {
    return `[${stripTags(label).trim()}](${href})`;
  });
  html = html.replace(/<(strong|b)[^>]*>([\s\S]*?)<\/\1>/gi, (_, __, inner) => `**${stripTags(inner).trim()}**`);
  html = html.replace(/<(em|i)[^>]*>([\s\S]*?)<\/\1>/gi, (_, __, inner) => `*${stripTags(inner).trim()}*`);
  html = html.replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, (_, inner) => `\`${decodeHtmlEntities(inner).trim()}\``);

  html = html.replace(/<table[^>]*>([\s\S]*?)<\/table>/gi, (_, tableInner) => {
    const rows: string[][] = [];
    for (const rowMatch of tableInner.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
      const cells: string[] = [];
      for (const cellMatch of (rowMatch[1] ?? '').matchAll(/<(?:th|td)[^>]*>([\s\S]*?)<\/(?:th|td)>/gi)) {
        cells.push(stripTags(cellMatch[1] ?? '').replace(/\s+/g, ' ').trim());
      }
      if (cells.length > 0) rows.push(cells);
    }
    if (rows.length === 0) return '';
    const header = `| ${rows[0]!.join(' | ')} |`;
    const sep = `| ${rows[0]!.map(() => '---').join(' | ')} |`;
    const body = rows.slice(1).map((r) => `| ${r.join(' | ')} |`);
    return `\n\n${[header, sep, ...body].join('\n')}\n\n`;
  });

  html = html.replace(/<ol[^>]*>([\s\S]*?)<\/ol>/gi, (_, listInner) => {
    let idx = 0;
    const items = listInner.replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_m: string, li: string) => {
      idx += 1;
      return `${idx}. ${stripTags(li).replace(/\s+/g, ' ').trim()}\n`;
    });
    return `\n\n${stripTags(items).trim()}\n\n`;
  });
  html = html.replace(/<ul[^>]*>([\s\S]*?)<\/ul>/gi, (_, listInner) => {
    const items = listInner.replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_m: string, li: string) => {
      return `- ${stripTags(li).replace(/\s+/g, ' ').trim()}\n`;
    });
    return `\n\n${stripTags(items).trim()}\n\n`;
  });

  html = html.replace(/<blockquote[^>]*>([\s\S]*?)<\/blockquote>/gi, (_, inner) => {
    const lines = stripTags(inner)
      .trim()
      .split(/\r?\n/)
      .map((line) => `> ${line.trim()}`);
    return `\n\n${lines.join('\n')}\n\n`;
  });
  html = html.replace(/<hr\s*\/?>/gi, '\n\n---\n\n');
  html = html.replace(/<br\s*\/?>/gi, '  \n');
  html = html.replace(/<\/(p|div|section|article|header|footer)>/gi, '\n\n');

  const cleaned = stripTags(html)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return cleaned ? `${cleaned}\n` : '';
}

const HEADING_MAP: Record<number, (typeof HeadingLevel)[keyof typeof HeadingLevel]> = {
  1: HeadingLevel.HEADING_1,
  2: HeadingLevel.HEADING_2,
  3: HeadingLevel.HEADING_3,
  4: HeadingLevel.HEADING_4,
  5: HeadingLevel.HEADING_5,
  6: HeadingLevel.HEADING_6,
};

function inlineTokensToTextRuns(
  tokens: Token[] | undefined,
  sizeHalfPt: number,
  style: { bold?: boolean; italics?: boolean } = {},
): TextRun[] {
  if (!tokens || tokens.length === 0) {
    return [new TextRun({ text: '', size: sizeHalfPt, bold: style.bold, italics: style.italics })];
  }
  const runs: TextRun[] = [];
  for (const token of tokens) {
    if (token.type === 'strong') {
      const strong = token as Tokens.Strong;
      runs.push(
        ...(strong.tokens?.length
          ? inlineTokensToTextRuns(strong.tokens, sizeHalfPt, { ...style, bold: true })
          : [new TextRun({ text: strong.text, bold: true, italics: style.italics, size: sizeHalfPt })]),
      );
    } else if (token.type === 'em') {
      const em = token as Tokens.Em;
      runs.push(
        ...(em.tokens?.length
          ? inlineTokensToTextRuns(em.tokens, sizeHalfPt, { ...style, italics: true })
          : [new TextRun({ text: em.text, bold: style.bold, italics: true, size: sizeHalfPt })]),
      );
    } else if (token.type === 'codespan') {
      runs.push(
        new TextRun({
          text: (token as Tokens.Codespan).text,
          font: 'Courier New',
          bold: style.bold,
          italics: style.italics,
          size: sizeHalfPt,
        }),
      );
    } else if (token.type === 'link') {
      const link = token as Tokens.Link;
      runs.push(new TextRun({ text: `${link.text} (${link.href})`, bold: style.bold, italics: style.italics, size: sizeHalfPt }));
    } else if ('text' in token && typeof token.text === 'string') {
      runs.push(new TextRun({ text: token.text, bold: style.bold, italics: style.italics, size: sizeHalfPt }));
    }
  }
  return runs.length > 0 ? runs : [new TextRun({ text: '', size: sizeHalfPt })];
}

export function markdownTokensToDocxElements(mdText: string, sizeHalfPt: number): Array<Paragraph | Table> {
  const tokens = marked.lexer(mdText);
  const children: Array<Paragraph | Table> = [];

  for (const token of tokens) {
    if (token.type === 'heading') {
      const h = token as Tokens.Heading;
      children.push(
        new Paragraph({
          heading: HEADING_MAP[h.depth] ?? HeadingLevel.HEADING_1,
          spacing: { before: 160, after: 120 },
          children: inlineTokensToTextRuns(h.tokens, sizeHalfPt),
        }),
      );
    } else if (token.type === 'paragraph') {
      const p = token as Tokens.Paragraph;
      children.push(
        new Paragraph({
          spacing: { after: 140 },
          children: inlineTokensToTextRuns(p.tokens, sizeHalfPt),
        }),
      );
    } else if (token.type === 'list') {
      const list = token as Tokens.List;
      const startNum = typeof list.start === 'number' ? list.start : 1;
      list.items.forEach((item, idx) => {
        children.push(
          new Paragraph({
            spacing: { after: 120 },
            bullet: list.ordered ? undefined : { level: 0 },
            children: [
              ...(list.ordered
                ? [new TextRun({ text: `${startNum + idx}. `, bold: true, size: sizeHalfPt })]
                : []),
              ...inlineTokensToTextRuns(item.tokens, sizeHalfPt),
            ],
          }),
        );
      });
    } else if (token.type === 'code') {
      const code = token as Tokens.Code;
      for (const line of code.text.split(/\r?\n/)) {
        children.push(
          new Paragraph({
            children: [new TextRun({ text: line || ' ', font: 'Courier New', size: Math.max(16, sizeHalfPt - 2) })],
          }),
        );
      }
    } else if (token.type === 'blockquote') {
      const quote = token as Tokens.Blockquote;
      children.push(
        new Paragraph({
          indent: { left: 480 },
          children: [new TextRun({ text: quote.text, italics: true, size: sizeHalfPt })],
        }),
      );
    } else if (token.type === 'table') {
      const tbl = token as Tokens.Table;
      const rows = [
        new TableRow({
          children: tbl.header.map(
            (cell) =>
              new TableCell({
                children: [
                  new Paragraph({
                    children: [new TextRun({ text: cell.text, bold: true, size: sizeHalfPt })],
                  }),
                ],
              }),
          ),
        }),
        ...tbl.rows.map(
          (row) =>
            new TableRow({
              children: row.map(
                (cell) =>
                  new TableCell({
                    children: [new Paragraph({ children: [new TextRun({ text: cell.text, size: sizeHalfPt })] })],
                  }),
              ),
            }),
        ),
      ];
      children.push(new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows }));
    }
  }

  return children.length > 0 ? children : [new Paragraph({ children: [new TextRun({ text: mdText, size: sizeHalfPt })] })];
}

function asMammothInput(bytes: Uint8Array) {
  return typeof Buffer !== 'undefined' ? { buffer: Buffer.from(bytes) } : { arrayBuffer: toArrayBuffer(bytes) };
}

function extractXmlComments(entries: Record<string, Uint8Array>): Array<{ id: string; author: string; date: string; text: string }> {
  const raw = entries['word/comments.xml'];
  if (!raw) return [];
  const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '' });
  const parsed = parser.parse(UTF8_DECODER.decode(raw)) as {
    'w:comments'?: { 'w:comment'?: unknown };
  };
  const commentNode = parsed['w:comments']?.['w:comment'];
  const list = Array.isArray(commentNode) ? commentNode : commentNode ? [commentNode] : [];

  return list.map((item, idx) => {
    const rec = item as Record<string, unknown>;
    const collectText = (node: unknown): string => {
      if (typeof node === 'string' || typeof node === 'number') return String(node);
      if (Array.isArray(node)) return node.map(collectText).join('');
      if (node && typeof node === 'object') {
        const obj = node as Record<string, unknown>;
        if ('#text' in obj) return String(obj['#text']);
        return Object.entries(obj)
          .filter(([k]) => k !== 'w:id' && k !== 'w:author' && k !== 'w:date' && k !== 'w:initials')
          .map(([, v]) => collectText(v))
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim();
      }
      return '';
    };
    return {
      id: String(rec['w:id'] ?? idx + 1),
      author: String(rec['w:author'] ?? ''),
      date: String(rec['w:date'] ?? ''),
      text: collectText(rec),
    };
  });
}

function extractXmlLinks(entries: Record<string, Uint8Array>): Array<{ id: string; target: string }> {
  const relRaw = entries['word/_rels/document.xml.rels'];
  if (!relRaw) return [];
  const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '' });
  const parsed = parser.parse(UTF8_DECODER.decode(relRaw)) as {
    Relationships?: { Relationship?: unknown };
  };
  const relNode = parsed.Relationships?.Relationship;
  const list = Array.isArray(relNode) ? relNode : relNode ? [relNode] : [];
  return list
    .map((item) => item as Record<string, unknown>)
    .filter((rec) => String(rec.TargetMode ?? '').toLowerCase() === 'external')
    .map((rec) => ({ id: String(rec.Id ?? ''), target: String(rec.Target ?? '') }));
}

function extractDocxCoreProps(entries: Record<string, Uint8Array>): Record<string, unknown> {
  const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '' });
  const coreRaw = entries['docProps/core.xml'];
  const appRaw = entries['docProps/app.xml'];
  const core = coreRaw ? (parser.parse(UTF8_DECODER.decode(coreRaw)) as Record<string, unknown>)['cp:coreProperties'] : {};
  const app = appRaw ? (parser.parse(UTF8_DECODER.decode(appRaw)) as Record<string, unknown>).Properties : {};
  return {
    core: core ?? {},
    app: app ?? {},
  };
}

export const runDocxConvert: LocalToolHandler = async (jobId, inputs, rawParams, onProgress) => {
  const input = inputs[0];
  if (!input) throw new Error('DOCX Converter requires one .docx file.');

  onProgress?.({ jobId, stage: 'reading', percent: 25, message: 'Reading DOCX package' });
  const bytes = getInputBytes(input);
  const mammothInput = asMammothInput(bytes);
  const targetFormat =
    rawParams.targetFormat === 'html' || rawParams.targetFormat === 'text' || rawParams.targetFormat === 'ast'
      ? rawParams.targetFormat
      : 'markdown';

  onProgress?.({ jobId, stage: 'processing', percent: 60, message: 'Extracting document content' });
  let outputText: string;
  let mime: string;
  let ext: string;

  if (targetFormat === 'text') {
    const raw = await mammoth.extractRawText(mammothInput);
    outputText = raw.value.trim() ? `${raw.value.trim()}\n` : '';
    mime = 'text/plain';
    ext = 'txt';
  } else {
    const result = await mammoth.convertToHtml(mammothInput);
    if (targetFormat === 'html') {
      outputText = `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8" />\n<title>${escapeXml(input.name)}</title>\n<style>body{font-family:system-ui,sans-serif;max-width:740px;margin:2rem auto;line-height:1.6;padding:0 1rem;color:#111}table{border-collapse:collapse;width:100%}td,th{border:1px solid #d4d4d8;padding:.45rem .6rem;text-align:left}</style>\n</head>\n<body>\n${result.value}\n</body>\n</html>\n`;
      mime = 'text/html';
      ext = 'html';
    } else if (targetFormat === 'ast') {
      const md = htmlToMarkdown(result.value);
      const tokens = marked.lexer(md).map((t) => ({ type: t.type, raw: t.raw.trim() }));
      outputText = `${JSON.stringify({ filename: input.name, warnings: result.messages, blocks: tokens }, null, 2)}\n`;
      mime = 'application/json';
      ext = 'json';
    } else {
      outputText = htmlToMarkdown(result.value);
      mime = 'text/markdown';
      ext = 'md';
    }
  }

  const encoded = UTF8_ENCODER.encode(outputText);
  return [
    {
      id: `${jobId}-doc`,
      filename: replaceExtension(input.name, ext),
      mime,
      bytes: toArrayBuffer(encoded),
      previewKind: 'code',
      previewData: {
        text: outputText,
        sourceFormat: 'docx',
        targetFormat,
        mode: 'converted',
        lineCount: outputText.split(/\r?\n/).length,
        byteSize: encoded.byteLength,
      },
    },
  ];
};

export const runDocxInspector: LocalToolHandler = async (jobId, inputs, _rawParams, onProgress) => {
  const input = inputs[0];
  if (!input) throw new Error('DOCX Inspector requires one .docx file.');

  onProgress?.({ jobId, stage: 'reading', percent: 25, message: 'Unpacking OOXML container' });
  const bytes = getInputBytes(input);
  const archive = unzipSync(bytes);
  const mammothInput = asMammothInput(bytes);
  const [{ value: rawText }, { value: html }] = await Promise.all([
    mammoth.extractRawText(mammothInput),
    mammoth.convertToHtml(mammothInput),
  ]);

  onProgress?.({ jobId, stage: 'processing', percent: 75, message: 'Analyzing document structure' });
  const md = htmlToMarkdown(html);
  const headings = md
    .split(/\r?\n/)
    .filter((l) => /^#{1,6}\s+/.test(l))
    .map((l) => ({ level: l.match(/^#+/)?.[0].length ?? 1, text: l.replace(/^#+\s+/, '').trim() }));
  const tableCount = (html.match(/<table\b/gi) ?? []).length;
  const mediaFiles = Object.entries(archive)
    .filter(([k]) => k.startsWith('word/media/'))
    .map(([path, buf]) => ({ path, byteSize: buf.byteLength }));
  const comments = extractXmlComments(archive);
  const links = extractXmlLinks(archive);
  const properties = extractDocxCoreProps(archive);
  const words = rawText.trim() ? rawText.trim().split(/\s+/).length : 0;

  const report = {
    filename: input.name,
    byteSize: bytes.byteLength,
    statistics: {
      words,
      characters: rawText.length,
      nonEmptyLines: rawText.split(/\r?\n/).filter((l) => l.trim().length > 0).length,
      headingsCount: headings.length,
      tablesCount: tableCount,
      mediaCount: mediaFiles.length,
      commentsCount: comments.length,
      externalLinksCount: links.length,
    },
    properties,
    headings,
    comments,
    externalLinks: links,
    mediaFiles,
    archiveParts: Object.keys(archive).sort(),
  };

  const json = `${JSON.stringify(report, null, 2)}\n`;
  const encoded = UTF8_ENCODER.encode(json);
  return [
    {
      id: `${jobId}-inspect`,
      filename: `${input.name.replace(/\.docx$/i, '')}-report.json`,
      mime: 'application/json',
      bytes: toArrayBuffer(encoded),
      previewKind: 'code',
      previewData: {
        text: json,
        sourceFormat: 'docx',
        targetFormat: 'json',
        mode: 'ooxml-inspect',
        lineCount: json.split(/\r?\n/).length,
        byteSize: encoded.byteLength,
      },
    },
  ];
};

export const runDocxExtractAssets: LocalToolHandler = async (jobId, inputs, _rawParams, onProgress) => {
  const input = inputs[0];
  if (!input) throw new Error('DOCX Asset Extractor requires one .docx file.');

  onProgress?.({ jobId, stage: 'reading', percent: 30, message: 'Reading DOCX archive' });
  const bytes = getInputBytes(input);
  const archive = unzipSync(bytes);
  const { value: html } = await mammoth.convertToHtml(asMammothInput(bytes));

  onProgress?.({ jobId, stage: 'processing', percent: 70, message: 'Extracting media, tables, comments, and links' });
  const zipMap: Record<string, Uint8Array> = {};
  for (const [entryPath, content] of Object.entries(archive)) {
    if (entryPath.startsWith('word/media/') && content.byteLength > 0) {
      const base = entryPath.slice('word/media/'.length);
      zipMap[`media/${base}`] = content;
    }
  }

  let tableIdx = 0;
  for (const tableMatch of html.matchAll(/<table[^>]*>([\s\S]*?)<\/table>/gi)) {
    tableIdx += 1;
    const csvRows: string[] = [];
    for (const rowMatch of (tableMatch[1] ?? '').matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
      const cells: string[] = [];
      for (const cellMatch of (rowMatch[1] ?? '').matchAll(/<(?:th|td)[^>]*>([\s\S]*?)<\/(?:th|td)>/gi)) {
        const clean = stripTags(cellMatch[1] ?? '').replace(/\s+/g, ' ').trim().replace(/"/g, '""');
        cells.push(`"${clean}"`);
      }
      if (cells.length > 0) csvRows.push(cells.join(','));
    }
    if (csvRows.length > 0) {
      zipMap[`tables/table-${String(tableIdx).padStart(2, '0')}.csv`] = UTF8_ENCODER.encode(`${csvRows.join('\n')}\n`);
    }
  }

  const comments = extractXmlComments(archive);
  if (comments.length > 0) {
    zipMap['comments.json'] = UTF8_ENCODER.encode(`${JSON.stringify(comments, null, 2)}\n`);
  }
  const links = extractXmlLinks(archive);
  if (links.length > 0) {
    const csv = ['id,url', ...links.map((l) => `"${l.id}","${l.target.replace(/"/g, '""')}"`)].join('\n');
    zipMap['hyperlinks.csv'] = UTF8_ENCODER.encode(`${csv}\n`);
  }
  if (Object.keys(zipMap).length === 0) {
    zipMap['manifest.txt'] = UTF8_ENCODER.encode('No embedded media, tables, comments, or hyperlinks were present.\n');
  }

  const zipped = zipSync(zipMap);
  const entries = Object.entries(zipMap).map(([path, buf]) => ({
    path,
    size: buf.byteLength,
    compressedSize: buf.byteLength,
    isDirectory: false,
  }));

  return [
    {
      id: `${jobId}-assets`,
      filename: `${input.name.replace(/\.docx$/i, '')}-assets.zip`,
      mime: 'application/zip',
      bytes: toArrayBuffer(zipped),
      previewKind: 'archive',
      previewData: {
        operation: 'create',
        totalEntries: entries.length,
        totalUncompressedBytes: entries.reduce((s, e) => s + e.size, 0),
        totalCompressedBytes: zipped.byteLength,
        entries,
      },
    },
  ];
};

function upsertCoreTag(xml: string, tag: string, value: string, scrubIfEmpty: boolean): string {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>[\\s\\S]*?<\\/${tag}>`, 'gi');
  if (!value && scrubIfEmpty) {
    return xml.replace(re, '');
  }
  if (!value) return xml;
  const escaped = escapeXml(value);
  if (re.test(xml)) {
    return xml.replace(re, `<${tag}>${escaped}</${tag}>`);
  }
  return xml.replace(/<\/cp:coreProperties>/i, `<${tag}>${escaped}</${tag}></cp:coreProperties>`);
}

export const runDocxMetadataSanitize: LocalToolHandler = async (jobId, inputs, rawParams, onProgress) => {
  const input = inputs[0];
  if (!input) throw new Error('DOCX Metadata & Sanitize requires one .docx file.');

  onProgress?.({ jobId, stage: 'reading', percent: 25, message: 'Unpacking DOCX OOXML XML' });
  const archive = unzipSync(getInputBytes(input));
  const scrubAll = rawParams.scrubAll === true;
  const stripComments = rawParams.stripComments !== false;
  const acceptRevisions = rawParams.acceptRevisions !== false;

  const coreDefault =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"></cp:coreProperties>';
  let coreXml = archive['docProps/core.xml'] ? UTF8_DECODER.decode(archive['docProps/core.xml']) : coreDefault;

  const title = typeof rawParams.title === 'string' ? rawParams.title.trim() : '';
  const author = typeof rawParams.author === 'string' ? rawParams.author.trim() : '';
  const keywords = typeof rawParams.keywords === 'string' ? rawParams.keywords.trim() : '';

  if (scrubAll) {
    coreXml = coreDefault;
    if (archive['docProps/app.xml']) {
      archive['docProps/app.xml'] = UTF8_ENCODER.encode(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"></Properties>',
      );
    }
  }
  coreXml = upsertCoreTag(coreXml, 'dc:title', title, scrubAll);
  coreXml = upsertCoreTag(coreXml, 'dc:creator', author, scrubAll);
  coreXml = upsertCoreTag(coreXml, 'cp:lastModifiedBy', author, scrubAll);
  coreXml = upsertCoreTag(coreXml, 'cp:keywords', keywords, scrubAll);
  archive['docProps/core.xml'] = UTF8_ENCODER.encode(coreXml);

  if (stripComments) {
    delete archive['word/comments.xml'];
    delete archive['word/commentsExtended.xml'];
    if (archive['word/document.xml']) {
      let docXml = UTF8_DECODER.decode(archive['word/document.xml']);
      docXml = docXml
        .replace(/<w:commentRangeStart\b[^>]*\/>/g, '')
        .replace(/<w:commentRangeEnd\b[^>]*\/>/g, '')
        .replace(/<w:commentReference\b[^>]*\/>/g, '');
      archive['word/document.xml'] = UTF8_ENCODER.encode(docXml);
    }
  }

  if (acceptRevisions && archive['word/document.xml']) {
    let docXml = UTF8_DECODER.decode(archive['word/document.xml']);
    docXml = docXml
      .replace(/<w:del\b[\s\S]*?<\/w:del>/g, '')
      .replace(/<w:ins\b[^>]*>/g, '')
      .replace(/<\/w:ins>/g, '');
    archive['word/document.xml'] = UTF8_ENCODER.encode(docXml);
  }

  onProgress?.({ jobId, stage: 'writing', percent: 85, message: 'Repacking sanitized DOCX' });
  const rebuilt = zipSync(archive);
  return [
    {
      id: `${jobId}-sanitized`,
      filename: `${input.name.replace(/\.docx$/i, '')}-sanitized.docx`,
      mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      bytes: toArrayBuffer(rebuilt),
      previewKind: 'file',
      previewData: {
        byteSize: rebuilt.byteLength,
        summaryText: `Updated DOCX metadata${stripComments ? ', removed comments' : ''}${acceptRevisions ? ', flattened tracked revisions' : ''} while preserving layout XML.`,
      },
    },
  ];
};

export const runDocxMerge: LocalToolHandler = async (jobId, inputs, rawParams, onProgress) => {
  if (inputs.length < 2) throw new Error('Merge DOCX requires at least 2 .docx files.');
  const addPageBreaks = rawParams.pageBreaks !== false;
  const elements: Array<Paragraph | Table> = [];

  for (let i = 0; i < inputs.length; i += 1) {
    const input = inputs[i]!;
    onProgress?.({
      jobId,
      stage: 'processing',
      percent: Math.round(((i + 0.5) / inputs.length) * 75) + 10,
      message: `Merging ${input.name}`,
    });
    const { value: html } = await mammoth.convertToHtml(asMammothInput(getInputBytes(input)));
    const md = htmlToMarkdown(html);
    if (i > 0 && addPageBreaks) {
      elements.push(new Paragraph({ children: [new PageBreak()] }));
    }
    elements.push(...markdownTokensToDocxElements(md, 22));
  }

  const doc = new Document({ sections: [{ children: elements }] });
  const out = new Uint8Array(await Packer.toArrayBuffer(doc));
  return [
    {
      id: `${jobId}-merged`,
      filename: 'merged.docx',
      mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      bytes: toArrayBuffer(out),
      previewKind: 'file',
      previewData: {
        byteSize: out.byteLength,
        summaryText: `Merged ${inputs.length} DOCX documents (${addPageBreaks ? 'with page breaks' : 'continuous'}).`,
      },
    },
  ];
};

export const runDocxSplit: LocalToolHandler = async (jobId, inputs, rawParams, onProgress) => {
  const input = inputs[0];
  if (!input) throw new Error('Split DOCX requires one .docx file.');

  onProgress?.({ jobId, stage: 'reading', percent: 25, message: 'Parsing document sections' });
  const { value: html } = await mammoth.convertToHtml(asMammothInput(getInputBytes(input)));
  const md = htmlToMarkdown(html);
  const splitBy = rawParams.splitBy === 'h2' ? 'h2' : 'h1';
  const outFmt = rawParams.outputFormat === 'markdown' ? 'markdown' : 'docx';
  const headingRegex = splitBy === 'h2' ? /^#{1,2}\s+/ : /^#\s+/;

  const chunks: Array<{ title: string; body: string }> = [];
  let currentLines: string[] = [];
  let currentTitle = 'section-01';

  for (const line of md.split(/\r?\n/)) {
    if (headingRegex.test(line) && currentLines.some((l) => l.trim().length > 0)) {
      chunks.push({ title: currentTitle, body: currentLines.join('\n').trim() });
      currentLines = [line];
      currentTitle = `section-${String(chunks.length + 1).padStart(2, '0')}-${line.replace(/^#+\s+/, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 28) || 'part'}`;
    } else {
      if (headingRegex.test(line) && currentLines.length === 0) {
        currentTitle = `section-01-${line.replace(/^#+\s+/, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 28) || 'part'}`;
      }
      currentLines.push(line);
    }
  }
  if (currentLines.some((l) => l.trim().length > 0)) {
    chunks.push({ title: currentTitle, body: currentLines.join('\n').trim() });
  }
  if (chunks.length === 0) {
    chunks.push({ title: 'section-01', body: md.trim() || '(empty document)' });
  }

  onProgress?.({ jobId, stage: 'writing', percent: 75, message: `Packaging ${chunks.length} section(s)` });
  const zipMap: Record<string, Uint8Array> = {};
  for (const chunk of chunks) {
    if (outFmt === 'markdown') {
      zipMap[`${chunk.title}.md`] = UTF8_ENCODER.encode(`${chunk.body}\n`);
    } else {
      const doc = new Document({ sections: [{ children: markdownTokensToDocxElements(chunk.body, 22) }] });
      zipMap[`${chunk.title}.docx`] = new Uint8Array(await Packer.toArrayBuffer(doc));
    }
  }

  const zipped = zipSync(zipMap);
  const entries = Object.entries(zipMap).map(([path, buf]) => ({
    path,
    size: buf.byteLength,
    compressedSize: buf.byteLength,
    isDirectory: false,
  }));

  return [
    {
      id: `${jobId}-split`,
      filename: `${input.name.replace(/\.docx$/i, '')}-sections.zip`,
      mime: 'application/zip',
      bytes: toArrayBuffer(zipped),
      previewKind: 'archive',
      previewData: {
        operation: 'create',
        totalEntries: entries.length,
        totalUncompressedBytes: entries.reduce((s, e) => s + e.size, 0),
        totalCompressedBytes: zipped.byteLength,
        entries,
      },
    },
  ];
};

export const runDocxCompare: LocalToolHandler = async (jobId, inputs, rawParams, onProgress) => {
  if (inputs.length < 2) throw new Error('Compare DOCX requires 2 .docx files.');
  const [left, right] = [inputs[0]!, inputs[1]!];

  onProgress?.({ jobId, stage: 'reading', percent: 30, message: 'Extracting text from both DOCX files' });
  const [leftHtml, rightHtml] = await Promise.all([
    mammoth.convertToHtml(asMammothInput(getInputBytes(left))),
    mammoth.convertToHtml(asMammothInput(getInputBytes(right))),
  ]);
  const leftMd = htmlToMarkdown(leftHtml.value);
  const rightMd = htmlToMarkdown(rightHtml.value);

  const viewMode = rawParams.viewMode === 'unified' ? 'unified' : 'split';
  const patch = structuredPatch(left.name, right.name, leftMd, rightMd, 'Original', 'Revised', { context: 3 });

  let additions = 0;
  let deletions = 0;
  const hunks: DiffHunkData[] = patch.hunks.map((h) => {
    let oldLine = h.oldStart;
    let newLine = h.newStart;
    const lines: DiffLineEntry[] = [];
    for (const raw of h.lines) {
      const marker = raw[0];
      const content = raw.slice(1);
      if (marker === '+') {
        additions += 1;
        lines.push({ type: 'add', oldLineNumber: null, newLineNumber: newLine++, content });
      } else if (marker === '-') {
        deletions += 1;
        lines.push({ type: 'remove', oldLineNumber: oldLine++, newLineNumber: null, content });
      } else {
        lines.push({ type: 'context', oldLineNumber: oldLine++, newLineNumber: newLine++, content });
      }
    }
    return {
      header: `@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`,
      oldStart: h.oldStart,
      oldLines: h.oldLines,
      newStart: h.newStart,
      newLines: h.newLines,
      lines,
    };
  });

  const patchLines = [`--- ${left.name}`, `+++ ${right.name}`];
  for (const h of hunks) {
    patchLines.push(h.header);
    for (const l of h.lines) {
      patchLines.push(`${l.type === 'add' ? '+' : l.type === 'remove' ? '-' : ' '}${l.content}`);
    }
  }
  const patchText = `${patchLines.join('\n')}\n`;
  const encoded = UTF8_ENCODER.encode(patchText);

  return [
    {
      id: `${jobId}-diff`,
      filename: `${left.name.replace(/\.docx$/i, '')}-compare.patch`,
      mime: 'text/x-patch',
      bytes: toArrayBuffer(encoded),
      previewKind: 'diff',
      previewData: {
        leftName: left.name,
        rightName: right.name,
        viewMode,
        additions,
        deletions,
        identical: additions === 0 && deletions === 0,
        patchText,
        hunks,
      },
    },
  ];
};

async function renderMarkdownToPdfBytes(mdText: string, docTitle?: string): Promise<{ bytes: Uint8Array; pageCount: number }> {
  const pdfDoc = await PDFDocument.create();
  if (docTitle) pdfDoc.setTitle(docTitle);
  const regular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const bold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  const pageWidth = 595.28;
  const pageHeight = 841.89;
  const margin = 52;
  const maxWidth = pageWidth - margin * 2;
  let page = pdfDoc.addPage([pageWidth, pageHeight]);
  let y = pageHeight - margin;

  const ensureSpace = (needed: number) => {
    if (y - needed < margin) {
      page = pdfDoc.addPage([pageWidth, pageHeight]);
      y = pageHeight - margin;
    }
  };

  const drawWrapped = (text: string, font: typeof regular, size: number, lineHeight: number, color = rgb(0.1, 0.12, 0.14)) => {
    const clean = toWinAnsiSafe(text.trim());
    if (!clean) {
      y -= lineHeight * 0.5;
      return;
    }
    const words = clean.split(/\s+/);
    let line = '';
    for (const word of words) {
      const candidate = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(candidate, size) > maxWidth && line) {
        ensureSpace(lineHeight);
        page.drawText(line, { x: margin, y, size, font, color });
        y -= lineHeight;
        line = word;
      } else {
        line = candidate;
      }
    }
    if (line) {
      ensureSpace(lineHeight);
      page.drawText(line, { x: margin, y, size, font, color });
      y -= lineHeight;
    }
  };

  const tokens = marked.lexer(mdText);
  for (const token of tokens) {
    if (token.type === 'heading') {
      const h = token as Tokens.Heading;
      const size = Math.max(12, 22 - h.depth * 2);
      y -= 6;
      drawWrapped(h.text, bold, size, size * 1.35);
      y -= 4;
    } else if (token.type === 'paragraph') {
      drawWrapped((token as Tokens.Paragraph).text, regular, 10.5, 15);
      y -= 6;
    } else if (token.type === 'list') {
      const list = token as Tokens.List;
      list.items.forEach((item, idx) => {
        const prefix = list.ordered ? `${idx + 1}. ` : '* ';
        drawWrapped(`${prefix}${item.text}`, regular, 10.5, 15);
      });
      y -= 5;
    } else if (token.type === 'code') {
      const code = token as Tokens.Code;
      for (const codeLine of code.text.split(/\r?\n/)) {
        drawWrapped(`  ${codeLine}`, regular, 9, 13, rgb(0.25, 0.28, 0.34));
      }
      y -= 6;
    } else if ('text' in token && typeof token.text === 'string' && token.text.trim()) {
      drawWrapped(token.text, regular, 10.5, 15);
      y -= 4;
    }
  }

  return { bytes: await pdfDoc.save(), pageCount: pdfDoc.getPageCount() };
}

export const runDocxToPdf: LocalToolHandler = async (jobId, inputs, _rawParams, onProgress) => {
  const input = inputs[0];
  if (!input) throw new Error('DOCX to PDF requires one .docx file.');
  onProgress?.({ jobId, stage: 'reading', percent: 30, message: 'Reading DOCX content' });
  const rawBytes = getInputBytes(input);
  const { value: html } = await mammoth.convertToHtml(asMammothInput(rawBytes));
  const md = htmlToMarkdown(html);
  onProgress?.({ jobId, stage: 'processing', percent: 70, message: 'Typesetting paginated PDF locally' });
  const { bytes, pageCount } = await renderMarkdownToPdfBytes(md, input.name);

  return [
    {
      id: `${jobId}-pdf`,
      filename: replaceExtension(input.name, 'pdf'),
      mime: 'application/pdf',
      bytes: toArrayBuffer(bytes),
      previewKind: 'pdf',
      previewData: {
        pageCount,
        originalByteSize: rawBytes.byteLength,
        outputByteSize: bytes.byteLength,
        summaryText: `Rendered ${pageCount}-page reflowed PDF locally from DOCX text and headings.`,
      },
    },
  ];
};

export const runMarkdownHtmlPdf: LocalToolHandler = async (jobId, inputs, rawParams, onProgress) => {
  const input = inputs[0];
  if (!input) throw new Error('Markdown Publisher requires a Markdown or text file.');
  const mdText = getInputText(input);
  const target = rawParams.targetFormat === 'pdf' ? 'pdf' : 'html';
  const title = (typeof rawParams.title === 'string' && rawParams.title.trim()) || input.name;

  if (target === 'pdf') {
    onProgress?.({ jobId, stage: 'processing', percent: 65, message: 'Typesetting Markdown to PDF' });
    const { bytes, pageCount } = await renderMarkdownToPdfBytes(mdText, title);
    return [
      {
        id: `${jobId}-pdf`,
        filename: replaceExtension(input.name, 'pdf'),
        mime: 'application/pdf',
        bytes: toArrayBuffer(bytes),
        previewKind: 'pdf',
        previewData: {
          pageCount,
          originalByteSize: UTF8_ENCODER.encode(mdText).byteLength,
          outputByteSize: bytes.byteLength,
          summaryText: `Rendered ${pageCount}-page PDF from Markdown.`,
        },
      },
    ];
  }

  onProgress?.({ jobId, stage: 'processing', percent: 65, message: 'Rendering styled HTML page' });
  const bodyHtml = await marked.parse(mdText);
  const docHtml = `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8" />\n<meta name="viewport" content="width=device-width,initial-scale=1" />\n<title>${escapeXml(title)}</title>\n<style>body{font-family:system-ui,-apple-system,sans-serif;max-width:760px;margin:2.5rem auto;padding:0 1.25rem;line-height:1.65;color:#18181b;background:#fafafa}pre,code{font-family:ui-monospace,monospace;background:#f4f4f5;border-radius:4px}pre{padding:.9rem;overflow:auto}code{padding:.1rem .3rem}table{border-collapse:collapse;width:100%;margin:1rem 0}th,td{border:1px solid #d4d4d8;padding:.5rem;text-align:left}blockquote{border-left:3px solid #0f766e;margin:1rem 0;padding-left:1rem;color:#52525b}</style>\n</head>\n<body>\n${bodyHtml}\n</body>\n</html>\n`;
  const encoded = UTF8_ENCODER.encode(docHtml);
  return [
    {
      id: `${jobId}-html`,
      filename: replaceExtension(input.name, 'html'),
      mime: 'text/html',
      bytes: toArrayBuffer(encoded),
      previewKind: 'code',
      previewData: {
        text: docHtml,
        sourceFormat: 'markdown',
        targetFormat: 'html',
        mode: 'styled-html',
        lineCount: docHtml.split(/\r?\n/).length,
        byteSize: encoded.byteLength,
      },
    },
  ];
};

function readPngDimensions(png: Uint8Array): { width: number; height: number } {
  if (png.byteLength >= 24 && png[0] === 0x89 && png[1] === 0x50) {
    const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
    const width = view.getUint32(16, false);
    const height = view.getUint32(20, false);
    if (width > 0 && height > 0) return { width, height };
  }
  return { width: 1200, height: 1550 };
}

export const runMarkdownToDocx: LocalToolHandler = async (jobId, inputs, rawParams, onProgress) => {
  const input = inputs[0];
  if (!input) throw new Error('Markdown to DOCX requires a Markdown file or pasted text.');

  const title = typeof rawParams.title === 'string' ? rawParams.title.trim() : '';

  if (rawParams.embedImagesMode === 'visual-pages') {
    onProgress?.({ jobId, stage: 'processing', percent: 65, message: 'Embedding high-DPI page layouts into Word (.docx)' });
    const rawBytes = getInputBytes(input);
    const pageImages: Uint8Array[] = [];
    if (input.mime === 'application/zip' || input.name.toLowerCase().endsWith('.zip')) {
      const entries = unzipSync(rawBytes);
      for (const entryName of Object.keys(entries).sort()) {
        if (entryName.toLowerCase().endsWith('.png')) {
          pageImages.push(entries[entryName]!);
        }
      }
    } else {
      pageImages.push(rawBytes);
    }
    if (pageImages.length === 0) {
      throw new Error('No rendered PDF page images were available to embed in Word.');
    }

    const children: Paragraph[] = [];
    pageImages.forEach((png, idx) => {
      const dims = readPngDimensions(png);
      const targetWidth = 620;
      const targetHeight = Math.max(120, Math.round((dims.height / dims.width) * targetWidth));
      children.push(
        new Paragraph({
          children: [
            new ImageRun({
              type: 'png',
              data: png,
              transformation: { width: targetWidth, height: targetHeight },
            }),
            ...(idx < pageImages.length - 1 ? [new PageBreak()] : []),
          ],
        }),
      );
    });

    const visualDoc = new Document({
      title: title || undefined,
      sections: [
        {
          properties: {
            page: { margin: { top: 480, right: 480, bottom: 480, left: 480 } },
          },
          children,
        },
      ],
    });
    const docBytes = new Uint8Array(await Packer.toArrayBuffer(visualDoc));
    const baseName = input.name.replace(/(?:-page-\d+)?\.(?:png|zip|pdf)$/i, '.docx');
    return [
      {
        id: `${jobId}-docx`,
        filename: baseName.endsWith('.docx') ? baseName : replaceExtension(input.name, 'docx'),
        mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        bytes: toArrayBuffer(docBytes),
        previewKind: 'file',
        previewData: {
          byteSize: docBytes.byteLength,
          summaryText: `Generated layout-preserved .docx (${pageImages.length} high-DPI page(s)) locally.`,
        },
      },
    ];
  }

  onProgress?.({ jobId, stage: 'reading', percent: 25, message: 'Lexing document blocks' });
  const mdText = getInputText(input);
  const fontSizePt = typeof rawParams.fontSizePt === 'number' ? rawParams.fontSizePt : 11;
  const sizeHalfPt = Math.max(16, Math.min(32, Math.round(fontSizePt * 2)));

  onProgress?.({ jobId, stage: 'processing', percent: 70, message: 'Building OOXML Word document' });
  const children: Array<Paragraph | Table> =
    rawParams.sourceKind === 'pdf-layout'
      ? mdText
          .replace(/\r\n/g, '\n')
          .split(/\n{2,}|\n(?=\s*(?:\d{1,3}\.\s|[a-zA-Z]\)\s))/)
          .map((block) => block.replace(/\s*\n\s*/g, ' ').trim())
          .filter(Boolean)
          .map((block) => {
            const match = /^(\d{1,3}\.\s+|[a-zA-Z]\)\s+)(.*)$/.exec(block);
            if (match) {
              return new Paragraph({
                spacing: { after: 140 },
                children: [
                  new TextRun({ text: match[1]!, bold: true, size: sizeHalfPt }),
                  new TextRun({ text: match[2]!, size: sizeHalfPt }),
                ],
              });
            }
            return new Paragraph({
              spacing: { after: 140 },
              children: [new TextRun({ text: block, size: sizeHalfPt })],
            });
          })
      : markdownTokensToDocxElements(mdText, sizeHalfPt);
  const doc = new Document({
    title: title || undefined,
    sections: [{ children }],
  });
  const docBytes = new Uint8Array(await Packer.toArrayBuffer(doc));

  return [
    {
      id: `${jobId}-docx`,
      filename: replaceExtension(input.name, 'docx'),
      mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      bytes: toArrayBuffer(docBytes),
      previewKind: 'file',
      previewData: {
        byteSize: docBytes.byteLength,
        summaryText: `Generated .docx package (${children.length} block elements) locally.`,
      },
    },
  ];
};

export const runHtmlToMarkdown: LocalToolHandler = async (jobId, inputs, rawParams, onProgress) => {
  const input = inputs[0];
  if (!input) throw new Error('HTML to Markdown requires an HTML file or pasted markup.');

  onProgress?.({ jobId, stage: 'processing', percent: 70, message: 'Converting HTML tags to Markdown' });
  const rawHtml = getInputText(input);
  const markdown = htmlToMarkdown(rawHtml, { stripImages: Boolean(rawParams.stripImages) });
  const encoded = UTF8_ENCODER.encode(markdown);

  return [
    {
      id: `${jobId}-md`,
      filename: replaceExtension(input.name, 'md'),
      mime: 'text/markdown',
      bytes: toArrayBuffer(encoded),
      previewKind: 'code',
      previewData: {
        text: markdown,
        sourceFormat: 'html',
        targetFormat: 'markdown',
        mode: 'converted',
        lineCount: markdown.split(/\r?\n/).length,
        byteSize: encoded.byteLength,
      },
    },
  ];
};
