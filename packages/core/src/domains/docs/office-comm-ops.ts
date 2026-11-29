import { unzipSync, zipSync } from 'fflate';
import PostalMime from 'postal-mime';
import PptxGenJS from 'pptxgenjs';
import { escapeXml } from '../../tools/binary-helpers';
import {
  getInputBytes,
  getInputText,
  replaceExtension,
  toArrayBuffer,
  type LocalToolHandler,
} from '../../tools/runner';
import { decodeHtmlEntities, htmlToMarkdown } from './docx-ops';

const UTF8_DECODER = new TextDecoder('utf-8', { fatal: false });
const UTF8_ENCODER = new TextEncoder();

function extractXmlTagRuns(xml: string, tagRegex: RegExp): string[] {
  const runs: string[] = [];
  for (const m of xml.matchAll(tagRegex)) {
    const text = decodeHtmlEntities((m[1] ?? '').replace(/<[^>]+>/g, '')).trim();
    if (text) runs.push(text);
  }
  return runs;
}

export const runPptxToolkit: LocalToolHandler = async (jobId, inputs, rawParams, onProgress) => {
  const input = inputs[0];
  if (!input) throw new Error('PPTX Toolkit requires a .pptx presentation or Markdown slides file.');

  const mode =
    rawParams.mode === 'markdown-to-pptx' ||
    rawParams.mode === 'extract-assets' ||
    rawParams.mode === 'inspect-json'
      ? rawParams.mode
      : 'inspect-md';

  if (mode === 'markdown-to-pptx') {
    onProgress?.({ jobId, stage: 'reading', percent: 25, message: 'Parsing Markdown slide sections' });
    const md = getInputText(input);
    const chunks = md
      .split(/\r?\n---\r?\n/)
      .flatMap((part) => part.split(/(?=^#\s+)/m))
      .map((s) => s.trim())
      .filter(Boolean);
    const slidesSource = chunks.length > 0 ? chunks : [md.trim() || 'Empty presentation'];

    onProgress?.({ jobId, stage: 'processing', percent: 65, message: 'Building PPTX deck locally' });
    const pres = new PptxGenJS();
    pres.layout = 'LAYOUT_16x9';
    pres.title = typeof rawParams.title === 'string' && rawParams.title.trim() ? rawParams.title.trim() : input.name;

    for (const chunk of slidesSource) {
      const slide = pres.addSlide();
      const lines = chunk.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const titleLine = lines[0]?.replace(/^#+\s+/, '') || 'Slide';
      const bodyLines = lines.slice(1).map((l) => l.replace(/^[-*]\s+/, ''));

      slide.addText(titleLine, {
        x: 0.6,
        y: 0.5,
        w: 8.8,
        h: 0.85,
        fontSize: 26,
        bold: true,
        color: '14171C',
      });
      if (bodyLines.length > 0) {
        slide.addText(bodyLines.join('\n'), {
          x: 0.65,
          y: 1.55,
          w: 8.7,
          h: 3.6,
          fontSize: 15,
          color: '333A45',
          bullet: bodyLines.length > 1,
          valign: 'top',
        });
      }
    }

    const outBuffer = await pres.write({ outputType: 'uint8array' });
    const outBytes = outBuffer instanceof Uint8Array ? outBuffer : new Uint8Array(outBuffer as ArrayBuffer);

    return [
      {
        id: `${jobId}-pptx`,
        filename: replaceExtension(input.name, 'pptx'),
        mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        bytes: toArrayBuffer(outBytes),
        previewKind: 'file',
        previewData: {
          byteSize: outBytes.byteLength,
          summaryText: `Built ${slidesSource.length}-slide PowerPoint deck (.pptx) locally.`,
        },
      },
    ];
  }

  onProgress?.({ jobId, stage: 'reading', percent: 25, message: 'Unpacking PPTX presentation container' });
  const archive = unzipSync(getInputBytes(input));
  const slideEntries = Object.keys(archive)
    .filter((k) => /^ppt\/slides\/slide\d+\.xml$/i.test(k))
    .sort((a, b) => {
      const na = Number(a.match(/\d+/)?.[0] ?? 0);
      const nb = Number(b.match(/\d+/)?.[0] ?? 0);
      return na - nb;
    });

  if (slideEntries.length === 0) {
    throw new Error('Could not find ppt/slides/slide*.xml entries. Ensure the uploaded file is a valid .pptx.');
  }

  onProgress?.({ jobId, stage: 'processing', percent: 65, message: `Reading ${slideEntries.length} slides` });
  const slides = slideEntries.map((path, index) => {
    const xml = UTF8_DECODER.decode(archive[path]!);
    const paragraphs: string[] = [];
    for (const pMatch of xml.matchAll(/<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g)) {
      const runs = extractXmlTagRuns(pMatch[1] ?? '', /<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g);
      if (runs.length > 0) paragraphs.push(runs.join(' '));
    }
    const notesKey = `ppt/notesSlides/notesSlide${index + 1}.xml`;
    const notes = archive[notesKey]
      ? extractXmlTagRuns(UTF8_DECODER.decode(archive[notesKey]!), /<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g).join(' ')
      : '';
    return {
      slideNumber: index + 1,
      path,
      textBlocks: paragraphs,
      speakerNotes: notes,
    };
  });

  const mediaKeys = Object.keys(archive).filter((k) => k.startsWith('ppt/media/')).sort();
  const mdLines = slides.flatMap((s) => {
    const out = [`## Slide ${s.slideNumber}`, ''];
    if (s.textBlocks.length > 0) out.push(...s.textBlocks);
    else out.push('_(no text blocks)_');
    if (s.speakerNotes) out.push('', `> Notes: ${s.speakerNotes}`);
    out.push('');
    return out;
  });
  const markdown = `${mdLines.join('\n').trim()}\n`;

  if (mode === 'extract-assets') {
    const zipMap: Record<string, Uint8Array> = {
      'slides.md': UTF8_ENCODER.encode(markdown),
      'slides.json': UTF8_ENCODER.encode(`${JSON.stringify({ filename: input.name, slides, mediaCount: mediaKeys.length }, null, 2)}\n`),
    };
    for (const mediaPath of mediaKeys) {
      zipMap[`media/${mediaPath.slice('ppt/media/'.length)}`] = archive[mediaPath]!;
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
        id: `${jobId}-pptx-assets`,
        filename: `${input.name.replace(/\.pptx$/i, '')}-slides.zip`,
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
  }

  const outText =
    mode === 'inspect-json'
      ? `${JSON.stringify({ filename: input.name, slideCount: slides.length, mediaCount: mediaKeys.length, mediaFiles: mediaKeys, slides }, null, 2)}\n`
      : markdown;
  const outMime = mode === 'inspect-json' ? 'application/json' : 'text/markdown';
  const outExt = mode === 'inspect-json' ? 'json' : 'md';
  const encoded = UTF8_ENCODER.encode(outText);

  return [
    {
      id: `${jobId}-pptx-out`,
      filename: replaceExtension(input.name, outExt),
      mime: outMime,
      bytes: toArrayBuffer(encoded),
      previewKind: 'code',
      previewData: {
        text: outText,
        sourceFormat: 'pptx',
        targetFormat: outExt,
        mode,
        lineCount: outText.split(/\r?\n/).length,
        byteSize: encoded.byteLength,
      },
    },
  ];
};

const RTF_SKIP_DESTINATIONS = new Set([
  'fonttbl',
  'colortbl',
  'stylesheet',
  'info',
  'pict',
  'object',
  'fldinst',
  'header',
  'footer',
  'footnote',
  'listtable',
  'listoverridetable',
  'revtbl',
  'rsidtbl',
  'generator',
  'themedata',
  'colorschememapping',
  'latentstyles',
  'datastore',
]);

export function parseRtfToText(rtf: string): string {
  const stack: Array<{ uc: number; skip: boolean }> = [{ uc: 1, skip: false }];
  let out = '';
  let i = 0;
  let ignorable = false;

  while (i < rtf.length) {
    const ch = rtf[i]!;
    const top = stack[stack.length - 1]!;
    if (ch === '{') {
      stack.push({ uc: top.uc, skip: top.skip });
      ignorable = false;
      i += 1;
    } else if (ch === '}') {
      if (stack.length > 1) stack.pop();
      ignorable = false;
      i += 1;
    } else if (ch === '\\') {
      const next = rtf[i + 1] ?? '';
      if (next === '*' && !top.skip) {
        ignorable = true;
        i += 2;
      } else if (next === '\\' || next === '{' || next === '}') {
        if (!top.skip) out += next;
        i += 2;
      } else if (next === '\r' || next === '\n') {
        if (!top.skip) out += '\n';
        i += 2;
      } else if (next === "'") {
        const hex = rtf.slice(i + 2, i + 4);
        if (!top.skip && /^[0-9a-f]{2}$/i.test(hex)) {
          out += String.fromCharCode(parseInt(hex, 16));
        }
        i += 4;
      } else if (next === '~') {
        if (!top.skip) out += ' ';
        i += 2;
      } else {
        const match = /^\\([a-zA-Z]+)(-?\d+)? ?/.exec(rtf.slice(i));
        if (match) {
          const word = match[1]!;
          const param = match[2] !== undefined ? Number(match[2]) : undefined;
          i += match[0].length;
          if (ignorable || RTF_SKIP_DESTINATIONS.has(word)) {
            top.skip = true;
            ignorable = false;
          } else if (word === 'uc' && param !== undefined) {
            top.uc = param;
          } else if (word === 'u' && param !== undefined) {
            const code = param < 0 ? param + 65536 : param;
            if (!top.skip) out += String.fromCharCode(code);
            // Skip uc replacement chars
            let skipped = 0;
            while (skipped < top.uc && i < rtf.length && rtf[i] !== '{' && rtf[i] !== '}' && rtf[i] !== '\\') {
              i += 1;
              skipped += 1;
            }
          } else if (!top.skip) {
            if (word === 'par' || word === 'line') out += '\n';
            else if (word === 'tab') out += '\t';
            else if (word === 'emdash') out += '--';
            else if (word === 'endash') out += '-';
            else if (word === 'lquote' || word === 'rquote') out += "'";
            else if (word === 'ldblquote' || word === 'rdblquote') out += '"';
          }
        } else {
          i += 2;
        }
      }
    } else if (ch === '\r' || ch === '\n') {
      i += 1;
    } else {
      if (!top.skip) out += ch;
      ignorable = false;
      i += 1;
    }
  }
  return out.replace(/\n{3,}/g, '\n\n').trim() ? `${out.replace(/\n{3,}/g, '\n\n').trim()}\n` : '';
}

function encodeTextToRtf(text: string): string {
  const escaped = text
    .replace(/\\/g, '\\\\')
    .replace(/\{/g, '\\{')
    .replace(/\}/g, '\\}')
    .split(/\r?\n/)
    .map((line) => line.replace(/[^\x20-\x7E\t]/g, (c) => `\\u${c.charCodeAt(0)}?`))
    .join('\\par\n');
  return `{\\rtf1\\ansi\\deff0{\\fonttbl{\\f0 Helvetica;}}\\fs22\n${escaped}\n}\n`;
}

export const runOdtRtfToolkit: LocalToolHandler = async (jobId, inputs, rawParams, onProgress) => {
  const input = inputs[0];
  if (!input) throw new Error('ODT & RTF Toolkit requires a .odt, .rtf, or text/Markdown file.');

  const target =
    rawParams.targetFormat === 'rtf' ||
    rawParams.targetFormat === 'html' ||
    rawParams.targetFormat === 'text'
      ? rawParams.targetFormat
      : 'markdown';

  const bytes = getInputBytes(input);
  const isOdt =
    input.mime === 'application/vnd.oasis.opendocument.text' ||
    input.name.toLowerCase().endsWith('.odt') ||
    (bytes[0] === 0x50 && bytes[1] === 0x4b);
  const isRtf =
    input.mime === 'application/rtf' ||
    input.name.toLowerCase().endsWith('.rtf') ||
    UTF8_DECODER.decode(bytes.subarray(0, 16)).trim().startsWith('{\\rtf');

  let extractedMd = '';
  let extractedHtml = '';

  if (isOdt) {
    onProgress?.({ jobId, stage: 'reading', percent: 35, message: 'Unpacking ODT content.xml' });
    const archive = unzipSync(bytes);
    const contentXml = archive['content.xml'] ? UTF8_DECODER.decode(archive['content.xml']) : '';
    if (!contentXml) throw new Error('Missing content.xml inside OpenDocument file.');

    // Convert ODT blocks to simple HTML then reuse htmlToMarkdown cleanly
    const htmlBody = contentXml
      .replace(/<text:h[^>]*text:outline-level="(\d)"[^>]*>([\s\S]*?)<\/text:h>/gi, (_, lvl, inner) => `<h${lvl}>${inner}</h${lvl}>`)
      .replace(/<text:h[^>]*>([\s\S]*?)<\/text:h>/gi, (_, inner) => `<h2>${inner}</h2>`)
      .replace(/<text:p[^>]*>([\s\S]*?)<\/text:p>/gi, (_, inner) => `<p>${inner}</p>`)
      .replace(/<text:list-item[^>]*>([\s\S]*?)<\/text:list-item>/gi, (_, inner) => `<li>${inner}</li>`)
      .replace(/<text:list[^>]*>([\s\S]*?)<\/text:list>/gi, (_, inner) => `<ul>${inner}</ul>`)
      .replace(/<[^>]+>/g, (tag) => (/^<\/?(?:h[1-6]|p|li|ul)>$/i.test(tag) ? tag : ''));

    extractedHtml = `<!doctype html><html><head><meta charset="utf-8"><title>${escapeXml(input.name)}</title></head><body>${htmlBody}</body></html>`;
    extractedMd = htmlToMarkdown(extractedHtml);
  } else if (isRtf) {
    onProgress?.({ jobId, stage: 'processing', percent: 50, message: 'Parsing RTF control groups' });
    extractedMd = parseRtfToText(getInputText(input));
    extractedHtml = `<!doctype html><html><head><meta charset="utf-8"></head><body><pre>${escapeXml(extractedMd)}</pre></body></html>`;
  } else {
    extractedMd = getInputText(input);
    extractedHtml = `<!doctype html><html><head><meta charset="utf-8"></head><body><pre>${escapeXml(extractedMd)}</pre></body></html>`;
  }

  let outText = extractedMd;
  let mime = 'text/markdown';
  let ext = 'md';

  if (target === 'rtf') {
    outText = encodeTextToRtf(extractedMd);
    mime = 'application/rtf';
    ext = 'rtf';
  } else if (target === 'html') {
    outText = extractedHtml;
    mime = 'text/html';
    ext = 'html';
  } else if (target === 'text') {
    outText = extractedMd.replace(/^#+\s+/gm, '');
    mime = 'text/plain';
    ext = 'txt';
  }

  const encoded = UTF8_ENCODER.encode(outText);
  return [
    {
      id: `${jobId}-odt-rtf`,
      filename: replaceExtension(input.name, ext),
      mime,
      bytes: toArrayBuffer(encoded),
      previewKind: 'code',
      previewData: {
        text: outText,
        sourceFormat: isOdt ? 'odt' : isRtf ? 'rtf' : 'text',
        targetFormat: target,
        mode: 'converted',
        lineCount: outText.split(/\r?\n/).length,
        byteSize: encoded.byteLength,
      },
    },
  ];
};

function parseIcsEvents(icsText: string): Array<Record<string, string>> {
  const unfolded = icsText.replace(/\r?\n[ \t]/g, '');
  const events: Array<Record<string, string>> = [];
  for (const block of unfolded.matchAll(/BEGIN:VEVENT([\s\S]*?)END:VEVENT/gi)) {
    const evt: Record<string, string> = {};
    for (const line of (block[1] ?? '').split(/\r?\n/)) {
      const colonIdx = line.indexOf(':');
      if (colonIdx <= 0) continue;
      const keyPart = line.slice(0, colonIdx).split(';')[0]!.trim().toLowerCase();
      const val = line
        .slice(colonIdx + 1)
        .replace(/\\n/g, '\n')
        .replace(/\\,/g, ',')
        .replace(/\\;/g, ';')
        .trim();
      evt[keyPart] = val;
    }
    if (Object.keys(evt).length > 0) events.push(evt);
  }
  return events;
}

export const runEmlIcsToolkit: LocalToolHandler = async (jobId, inputs, rawParams, onProgress) => {
  const input = inputs[0];
  if (!input) throw new Error('Email & Calendar Toolkit requires an .eml email, .ics file, or event details.');

  const mode =
    rawParams.mode === 'extract-attachments' || rawParams.mode === 'generate-ics'
      ? rawParams.mode
      : 'inspect';

  if (mode === 'generate-ics') {
    const summary = (typeof rawParams.eventSummary === 'string' && rawParams.eventSummary.trim()) || 'Purna Meeting';
    const startRaw = (typeof rawParams.eventStart === 'string' && rawParams.eventStart.trim()) || '2026-12-01T10:00:00Z';
    const endRaw = (typeof rawParams.eventEnd === 'string' && rawParams.eventEnd.trim()) || '2026-12-01T11:00:00Z';
    const toIcsDate = (iso: string) =>
      iso.replace(/[-:]/g, '').replace(/\.\d{3}/, '').replace(/Z?$/, 'Z').slice(0, 16);

    const ics = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Purna Workbench//Local Engine//EN',
      'BEGIN:VEVENT',
      `UID:${jobId}@purna.local`,
      `DTSTAMP:${toIcsDate(new Date().toISOString())}`,
      `DTSTART:${toIcsDate(startRaw)}`,
      `DTEND:${toIcsDate(endRaw)}`,
      `SUMMARY:${summary}`,
      `DESCRIPTION:${getInputText(input).trim().slice(0, 500).replace(/\r?\n/g, '\\n')}`,
      'END:VEVENT',
      'END:VCALENDAR',
      '',
    ].join('\r\n');
    const encoded = UTF8_ENCODER.encode(ics);
    return [
      {
        id: `${jobId}-ics`,
        filename: replaceExtension(input.name, 'ics'),
        mime: 'text/calendar',
        bytes: toArrayBuffer(encoded),
        previewKind: 'code',
        previewData: {
          text: ics,
          sourceFormat: 'params',
          targetFormat: 'ics',
          mode: 'generated-calendar',
          lineCount: ics.split(/\r?\n/).length,
          byteSize: encoded.byteLength,
        },
      },
    ];
  }

  const textHead = getInputText(input).trim();
  const isIcs =
    input.mime === 'text/calendar' ||
    input.name.toLowerCase().endsWith('.ics') ||
    /^BEGIN:VCALENDAR/i.test(textHead);

  if (isIcs) {
    onProgress?.({ jobId, stage: 'processing', percent: 60, message: 'Parsing iCalendar VEVENT records' });
    const events = parseIcsEvents(textHead);
    const json = `${JSON.stringify({ filename: input.name, eventCount: events.length, events }, null, 2)}\n`;
    const encoded = UTF8_ENCODER.encode(json);
    return [
      {
        id: `${jobId}-ics-parsed`,
        filename: replaceExtension(input.name, 'json'),
        mime: 'application/json',
        bytes: toArrayBuffer(encoded),
        previewKind: 'code',
        previewData: {
          text: json,
          sourceFormat: 'ics',
          targetFormat: 'json',
          mode: 'calendar-inspect',
          lineCount: json.split(/\r?\n/).length,
          byteSize: encoded.byteLength,
        },
      },
    ];
  }

  onProgress?.({ jobId, stage: 'reading', percent: 35, message: 'Parsing RFC 822 MIME message' });
  const parsed = await PostalMime.parse(toArrayBuffer(getInputBytes(input)));

  if (mode === 'extract-attachments') {
    const zipMap: Record<string, Uint8Array> = {
      'email-summary.json': UTF8_ENCODER.encode(
        `${JSON.stringify(
          {
            subject: parsed.subject ?? '',
            from: parsed.from,
            to: parsed.to,
            date: parsed.date ?? '',
            text: parsed.text ?? '',
          },
          null,
          2,
        )}\n`,
      ),
    };
    if (parsed.html) {
      zipMap['body.html'] = UTF8_ENCODER.encode(parsed.html);
    }
    parsed.attachments.forEach((att, idx) => {
      const name = att.filename || `attachment-${idx + 1}.bin`;
      const content =
        typeof att.content === 'string'
          ? UTF8_ENCODER.encode(att.content)
          : new Uint8Array(att.content as ArrayBuffer);
      zipMap[`attachments/${name}`] = content;
    });
    const zipped = zipSync(zipMap);
    const entries = Object.entries(zipMap).map(([path, buf]) => ({
      path,
      size: buf.byteLength,
      compressedSize: buf.byteLength,
      isDirectory: false,
    }));
    return [
      {
        id: `${jobId}-eml-zip`,
        filename: `${input.name.replace(/\.eml$/i, '')}-bundle.zip`,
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
  }

  const emailReport = {
    subject: parsed.subject ?? '',
    from: parsed.from,
    to: parsed.to,
    cc: parsed.cc,
    date: parsed.date ?? '',
    messageId: parsed.messageId ?? '',
    attachments: parsed.attachments.map((a) => ({
      filename: a.filename ?? 'unnamed',
      mimeType: a.mimeType,
      byteSize: typeof a.content === 'string' ? a.content.length : (a.content as ArrayBuffer).byteLength,
    })),
    textBody: parsed.text ?? '',
    htmlPreviewMarkdown: parsed.html ? htmlToMarkdown(parsed.html) : '',
  };
  const json = `${JSON.stringify(emailReport, null, 2)}\n`;
  const encoded = UTF8_ENCODER.encode(json);
  return [
    {
      id: `${jobId}-eml-inspect`,
      filename: replaceExtension(input.name, 'json'),
      mime: 'application/json',
      bytes: toArrayBuffer(encoded),
      previewKind: 'code',
      previewData: {
        text: json,
        sourceFormat: 'eml',
        targetFormat: 'json',
        mode: 'email-inspect',
        lineCount: json.split(/\r?\n/).length,
        byteSize: encoded.byteLength,
      },
    },
  ];
};
