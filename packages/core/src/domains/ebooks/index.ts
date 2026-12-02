import { zipSync } from 'fflate';
import { PDFDocument } from 'pdf-lib';
import { marked } from 'marked';
import { buildZipOutputArtifact, escapeXml, normalizeWebPToPng } from '../../tools/binary-helpers';
import { boundedUnzipSync } from '../archives/tar-ops';
import type { ScratchStorage } from '../../storage/opfs';
import {
  createDomainEngineApi,
  getInputBytes,
  getInputText,
  replaceExtension,
  toArrayBuffer,
  type LocalToolHandler,
} from '../../tools/runner';
import { htmlToMarkdown } from '../docs/docx-ops';

const UTF8_DECODER = new TextDecoder('utf-8', { fatal: false });
const UTF8_ENCODER = new TextEncoder();

function resolveOpfRelativePath(opfDir: string, href: string): string {
  const cleanHref = decodeURIComponent(href.split('#')[0] ?? '').replace(/^\.\//, '');
  if (!opfDir) return cleanHref;
  const parts = `${opfDir}/${cleanHref}`.split('/');
  const resolved: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') resolved.pop();
    else resolved.push(part);
  }
  return resolved.join('/');
}

function parseAttributes(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const m of tag.matchAll(/([A-Za-z0-9_:-]+)\s*=\s*["']([^"']*)["']/g)) {
    attrs[m[1]!] = m[2]!;
  }
  return attrs;
}

export const runEpubInspectorExtract: LocalToolHandler = async (jobId, inputs, rawParams, onProgress) => {
  const input = inputs[0];
  if (!input) throw new Error('EPUB Inspector & Extractor requires an .epub file.');

  onProgress?.({ jobId, stage: 'reading', percent: 25, message: 'Unpacking EPUB OCF container' });
  const archive = boundedUnzipSync(getInputBytes(input));
  const containerRaw = archive['META-INF/container.xml'];
  if (!containerRaw) throw new Error('Missing META-INF/container.xml in EPUB archive.');

  const containerXml = UTF8_DECODER.decode(containerRaw);
  const opfPath = /full-path=["']([^"']+)["']/i.exec(containerXml)?.[1];
  if (!opfPath || !archive[opfPath]) {
    throw new Error('Could not locate OPF package manifest inside EPUB.');
  }

  const opfDir = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/')) : '';
  const opfXml = UTF8_DECODER.decode(archive[opfPath]!);

  const metaTag = (name: string) =>
    new RegExp(`<dc:${name}[^>]*>([\\s\\S]*?)<\\/dc:${name}>`, 'i').exec(opfXml)?.[1]?.trim() ?? '';

  const metadata = {
    title: metaTag('title') || input.name,
    creator: metaTag('creator'),
    language: metaTag('language'),
    publisher: metaTag('publisher'),
    identifier: metaTag('identifier'),
    date: metaTag('date'),
  };

  const manifestById = new Map<string, { href: string; mediaType: string; properties?: string }>();
  for (const m of opfXml.matchAll(/<item\b([^>]+?)\/?\s*>/gi)) {
    const attrs = parseAttributes(m[1] ?? '');
    if (attrs.id && attrs.href) {
      manifestById.set(attrs.id, {
        href: resolveOpfRelativePath(opfDir, attrs.href),
        mediaType: attrs['media-type'] ?? '',
        properties: attrs.properties,
      });
    }
  }

  const spineIds = Array.from(opfXml.matchAll(/<itemref\b([^>]+?)\/?\s*>/gi))
    .map((m) => parseAttributes(m[1] ?? '').idref)
    .filter((id): id is string => Boolean(id));

  onProgress?.({ jobId, stage: 'processing', percent: 60, message: `Reading ${spineIds.length} chapters` });
  const chapters: Array<{ index: number; path: string; markdown: string; html: string }> = [];
  for (let i = 0; i < spineIds.length; i += 1) {
    const entry = manifestById.get(spineIds[i]!);
    if (!entry || !archive[entry.href]) continue;
    const html = UTF8_DECODER.decode(archive[entry.href]!);
    const md = htmlToMarkdown(html);
    if (md.trim()) {
      chapters.push({ index: i + 1, path: entry.href, markdown: md.trim(), html });
    }
  }

  const target =
    rawParams.targetFormat === 'html' ||
    rawParams.targetFormat === 'text' ||
    rawParams.targetFormat === 'json' ||
    rawParams.targetFormat === 'assets-zip'
      ? rawParams.targetFormat
      : 'markdown';

  if (target === 'assets-zip') {
    const zipMap: Record<string, Uint8Array> = {
      'metadata.json': UTF8_ENCODER.encode(`${JSON.stringify({ metadata, chapterCount: chapters.length }, null, 2)}\n`),
      'book.md': UTF8_ENCODER.encode(`${chapters.map((c) => c.markdown).join('\n\n---\n\n')}\n`),
    };
    for (const item of manifestById.values()) {
      if (item.mediaType.startsWith('image/') && archive[item.href]) {
        zipMap[`images/${item.href.split('/').pop() ?? 'img'}`] = archive[item.href]!;
      }
    }
    return [buildZipOutputArtifact(`${jobId}-epub-zip`, `${input.name.replace(/\.epub$/i, '')}-extracted.zip`, zipMap)];
  }

  if (target === 'json') {
    const totalWords = chapters.reduce(
      (s, c) => s + (c.markdown.trim() ? c.markdown.trim().split(/\s+/).length : 0),
      0,
    );
    const json = `${JSON.stringify({ filename: input.name, metadata, chapterCount: chapters.length, totalWords, chapters: chapters.map((c) => ({ index: c.index, path: c.path, preview: c.markdown.slice(0, 400) })) }, null, 2)}\n`;
    const encoded = UTF8_ENCODER.encode(json);
    return [
      {
        id: `${jobId}-epub-json`,
        filename: replaceExtension(input.name, 'json'),
        mime: 'application/json',
        bytes: toArrayBuffer(encoded),
        previewKind: 'code',
        previewData: {
          text: json,
          sourceFormat: 'epub',
          targetFormat: 'json',
          mode: 'epub-inspect',
          lineCount: json.split(/\r?\n/).length,
          byteSize: encoded.byteLength,
        },
      },
    ];
  }

  if (target === 'html') {
    const bodies = chapters.map((c) => {
      const m = /<body[^>]*>([\s\S]*?)<\/body>/i.exec(c.html);
      return `<section data-chapter="${c.index}">\n${m ? m[1] : c.html}\n</section>`;
    });
    const docHtml = `<!doctype html>\n<html lang="${escapeXml(metadata.language || 'en')}">\n<head>\n<meta charset="utf-8" />\n<title>${escapeXml(metadata.title)}</title>\n</head>\n<body>\n<h1>${escapeXml(metadata.title)}</h1>\n${bodies.join('\n<hr />\n')}\n</body>\n</html>\n`;
    const encoded = UTF8_ENCODER.encode(docHtml);
    return [
      {
        id: `${jobId}-epub-html`,
        filename: replaceExtension(input.name, 'html'),
        mime: 'text/html',
        bytes: toArrayBuffer(encoded),
        previewKind: 'code',
        previewData: {
          text: docHtml,
          sourceFormat: 'epub',
          targetFormat: 'html',
          mode: 'converted',
          lineCount: docHtml.split(/\r?\n/).length,
          byteSize: encoded.byteLength,
        },
      },
    ];
  }

  const mdOut = `# ${metadata.title}\n\n${metadata.creator ? `_By ${metadata.creator}_\n\n` : ''}${chapters.map((c) => c.markdown).join('\n\n')}\n`;
  const finalOut = target === 'text' ? mdOut.replace(/^#+\s+/gm, '') : mdOut;
  const encoded = UTF8_ENCODER.encode(finalOut);
  return [
    {
      id: `${jobId}-epub-md`,
      filename: replaceExtension(input.name, target === 'text' ? 'txt' : 'md'),
      mime: target === 'text' ? 'text/plain' : 'text/markdown',
      bytes: toArrayBuffer(encoded),
      previewKind: 'code',
      previewData: {
        text: finalOut,
        sourceFormat: 'epub',
        targetFormat: target,
        mode: 'converted',
        lineCount: finalOut.split(/\r?\n/).length,
        byteSize: encoded.byteLength,
      },
    },
  ];
};

export const runMarkdownToEpub: LocalToolHandler = async (jobId, inputs, rawParams, onProgress) => {
  const input = inputs[0];
  if (!input) throw new Error('Markdown to EPUB requires a Markdown, HTML, or text file.');

  const source = getInputText(input);
  const title = (typeof rawParams.title === 'string' && rawParams.title.trim()) || input.name.replace(/\.[^.]+$/, '');
  const author = (typeof rawParams.author === 'string' && rawParams.author.trim()) || 'Purna Author';
  const language = (typeof rawParams.language === 'string' && rawParams.language.trim()) || 'en';

  onProgress?.({ jobId, stage: 'processing', percent: 45, message: 'Splitting chapters and generating XHTML' });
  const rawChapters = source.split(/(?=^#\s+)/m).map((s) => s.trim()).filter(Boolean);
  const sections = rawChapters.length > 0 ? rawChapters : [source.trim() || `# ${title}`];
  const isHtml = input.mime === 'text/html' || input.name.toLowerCase().endsWith('.html');

  const manifestItems: string[] = [
    '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>',
  ];
  const spineItems: string[] = [];
  const navLinks: string[] = [];

  // OCF spec mandates mimetype stored uncompressed as the very first entry
  const epubFiles: Record<string, Uint8Array | [Uint8Array, { level: 0 }]> = {
    mimetype: [UTF8_ENCODER.encode('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': UTF8_ENCODER.encode(
      '<?xml version="1.0" encoding="UTF-8"?>\n<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/package.opf" media-type="application/oebps-package+xml"/></rootfiles></container>\n',
    ),
  };

  for (let i = 0; i < sections.length; i += 1) {
    const sec = sections[i]!;
    const chId = `ch${i + 1}`;
    const filename = `chapter-${String(i + 1).padStart(2, '0')}.xhtml`;
    const firstLine = sec.split(/\r?\n/)[0]?.replace(/^#+\s+/, '').trim() || `Chapter ${i + 1}`;
    const body = isHtml ? sec : await marked.parse(sec);
    const xhtml = `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE html>\n<html xmlns="http://www.w3.org/1999/xhtml" lang="${escapeXml(language)}">\n<head><title>${escapeXml(firstLine)}</title></head>\n<body>\n${body}\n</body>\n</html>\n`;
    epubFiles[`OEBPS/${filename}`] = UTF8_ENCODER.encode(xhtml);
    manifestItems.push(`<item id="${chId}" href="${filename}" media-type="application/xhtml+xml"/>`);
    spineItems.push(`<itemref idref="${chId}"/>`);
    navLinks.push(`<li><a href="${filename}">${escapeXml(firstLine)}</a></li>`);
  }

  epubFiles['OEBPS/nav.xhtml'] = UTF8_ENCODER.encode(
    `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE html>\n<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${escapeXml(language)}">\n<head><title>${escapeXml(title)}</title></head>\n<body><nav epub:type="toc"><h1>Contents</h1><ol>${navLinks.join('')}</ol></nav></body>\n</html>\n`,
  );

  const modifiedIso = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  epubFiles['OEBPS/package.opf'] = UTF8_ENCODER.encode(
    `<?xml version="1.0" encoding="UTF-8"?>\n<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">\n<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="bookid">urn:uuid:${jobId}</dc:identifier><dc:title>${escapeXml(title)}</dc:title><dc:creator>${escapeXml(author)}</dc:creator><dc:language>${escapeXml(language)}</dc:language><meta property="dcterms:modified">${modifiedIso}</meta></metadata>\n<manifest>${manifestItems.join('')}</manifest>\n<spine>${spineItems.join('')}</spine>\n</package>\n`,
  );

  const packed = zipSync(epubFiles as Record<string, Uint8Array>);
  return [
    {
      id: `${jobId}-epub`,
      filename: replaceExtension(input.name, 'epub'),
      mime: 'application/epub+zip',
      bytes: toArrayBuffer(packed),
      previewKind: 'file',
      previewData: {
        byteSize: packed.byteLength,
        summaryText: `Generated EPUB 3 package (${sections.length} chapter(s)) locally.`,
      },
    },
  ];
};

export const runCbzComicToolkit: LocalToolHandler = async (jobId, inputs, rawParams, onProgress) => {
  const mode = rawParams.mode === 'images-to-cbz' || rawParams.mode === 'cbz-to-pdf' ? rawParams.mode : 'inspect';

  if (mode === 'images-to-cbz') {
    if (inputs.length === 0) throw new Error('Images to CBZ requires at least one image.');
    const zipMap: Record<string, Uint8Array> = {};
    inputs.forEach((img, idx) => {
      const ext = img.name.split('.').pop()?.toLowerCase() || 'png';
      zipMap[`page-${String(idx + 1).padStart(3, '0')}.${ext}`] = getInputBytes(img);
    });
    const packed = zipSync(zipMap);
    return [
      {
        id: `${jobId}-cbz`,
        filename: `${inputs[0]!.name.replace(/\.[^.]+$/, '')}-comic.cbz`,
        mime: 'application/x-cbz',
        bytes: toArrayBuffer(packed),
        previewKind: 'file',
        previewData: {
          byteSize: packed.byteLength,
          summaryText: `Packed ${inputs.length} page image(s) into a .cbz comic archive.`,
        },
      },
    ];
  }

  const input = inputs[0];
  if (!input) throw new Error('CBZ Toolkit requires a .cbz or .zip comic archive.');
  const archive = boundedUnzipSync(getInputBytes(input));
  const imageNames = Object.keys(archive)
    .filter((k) => /\.(png|jpe?g|webp)$/i.test(k) && !k.startsWith('__MACOSX/'))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

  if (mode === 'cbz-to-pdf') {
    onProgress?.({ jobId, stage: 'processing', percent: 50, message: `Building PDF from ${imageNames.length} comic pages` });
    const pdfDoc = await PDFDocument.create();
    for (const imgName of imageNames) {
      const data = archive[imgName]!;
      const lower = imgName.toLowerCase();
      if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) {
        const jpg = await pdfDoc.embedJpg(data);
        const page = pdfDoc.addPage([jpg.width, jpg.height]);
        page.drawImage(jpg, { x: 0, y: 0, width: jpg.width, height: jpg.height });
      } else if (lower.endsWith('.png')) {
        const png = await pdfDoc.embedPng(data);
        const page = pdfDoc.addPage([png.width, png.height]);
        page.drawImage(png, { x: 0, y: 0, width: png.width, height: png.height });
      } else if (lower.endsWith('.webp')) {
        const pngBytes = await normalizeWebPToPng(data);
        const png = await pdfDoc.embedPng(pngBytes);
        const page = pdfDoc.addPage([png.width, png.height]);
        page.drawImage(png, { x: 0, y: 0, width: png.width, height: png.height });
      }
    }
    if (pdfDoc.getPageCount() === 0) {
      throw new Error('No PNG, JPEG, or WebP comic pages found inside archive.');
    }
    const pdfBytes = await pdfDoc.save();
    return [
      {
        id: `${jobId}-cbz-pdf`,
        filename: replaceExtension(input.name, 'pdf'),
        mime: 'application/pdf',
        bytes: toArrayBuffer(pdfBytes),
        previewKind: 'pdf',
        previewData: {
          pageCount: pdfDoc.getPageCount(),
          originalByteSize: getInputBytes(input).byteLength,
          outputByteSize: pdfBytes.byteLength,
          summaryText: `Converted ${pdfDoc.getPageCount()} comic page(s) from .cbz into PDF.`,
        },
      },
    ];
  }

  const entries = imageNames.map((path) => ({
    path,
    size: archive[path]!.byteLength,
    compressedSize: archive[path]!.byteLength,
    isDirectory: false,
  }));
  const json = `${JSON.stringify({ archive: input.name, pageCount: entries.length, pages: entries }, null, 2)}\n`;
  const encoded = UTF8_ENCODER.encode(json);
  return [
    {
      id: `${jobId}-cbz-inspect`,
      filename: replaceExtension(input.name, 'json'),
      mime: 'application/json',
      bytes: toArrayBuffer(encoded),
      previewKind: 'archive',
      previewData: {
        operation: 'inspect',
        totalEntries: entries.length,
        totalUncompressedBytes: entries.reduce((s, e) => s + e.size, 0),
        totalCompressedBytes: getInputBytes(input).byteLength,
        entries,
      },
    },
  ];
};

export const EBOOKS_HANDLERS: Record<string, LocalToolHandler> = {
  'epub-inspector-extract': runEpubInspectorExtract,
  'markdown-to-epub': runMarkdownToEpub,
  'cbz-comic-toolkit': runCbzComicToolkit,
};

export function createEbooksEngineApi(scratch?: ScratchStorage) {
  return createDomainEngineApi(EBOOKS_HANDLERS, scratch);
}
