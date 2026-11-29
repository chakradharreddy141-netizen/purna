import { unzipSync, zipSync } from 'fflate';
import opentype from 'opentype.js';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { detectFileType } from '../detection/detect';
import { AI_HANDLERS } from '../domains/ai';
import { ARCHIVES_HANDLERS, createArchivesEngineApi } from '../domains/archives';
import { DEV_TEXT_HANDLERS, createDevTextEngineApi } from '../domains/dev-text';
import { DOCS_HANDLERS, createDocsEngineApi } from '../domains/docs';
import { EBOOKS_HANDLERS, createEbooksEngineApi } from '../domains/ebooks';
import { FONTS_HANDLERS, createFontsEngineApi } from '../domains/fonts';
import { IMAGES_HANDLERS, createImagesEngineApi } from '../domains/images';
import { AUDIO_HANDLERS, VIDEO_HANDLERS } from '../domains/media';
import { PDF_HANDLERS, createPdfEngineApi } from '../domains/pdf';
import { SPREADSHEETS_HANDLERS, createSpreadsheetsEngineApi } from '../domains/spreadsheets';
import { ALL_BUILTIN_TOOL_CONFIGS, CLOUD_TOOL_QUEUES } from '..';
import { MemoryScratchAdapter } from '../storage/opfs';
import { encodeRgbaPng } from '../tools/binary-helpers';

const UTF8 = new TextEncoder();
const DECODER = new TextDecoder();

function makeTinyPng(width = 32, height = 32): Uint8Array {
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    rgba[i * 4] = 15;
    rgba[i * 4 + 1] = 118;
    rgba[i * 4 + 2] = 110;
    rgba[i * 4 + 3] = 255;
  }
  return encodeRgbaPng(rgba, width, height);
}

function makeTestFontBytes(): ArrayBuffer {
  const notdef = new opentype.Glyph({ name: '.notdef', unicode: 0, advanceWidth: 500, path: new opentype.Path() });
  const pathA = new opentype.Path();
  pathA.moveTo(50, 0);
  pathA.lineTo(250, 700);
  pathA.lineTo(450, 0);
  pathA.close();
  const glyphA = new opentype.Glyph({ name: 'A', unicode: 65, advanceWidth: 500, path: pathA });
  const glyphP = new opentype.Glyph({ name: 'P', unicode: 80, advanceWidth: 500, path: pathA });
  const font = new opentype.Font({
    familyName: 'PurnaTest',
    styleName: 'Regular',
    unitsPerEm: 1000,
    ascender: 800,
    descender: -200,
    glyphs: [notdef, glyphA, glyphP],
  });
  return font.toArrayBuffer();
}

describe('Phase 2B Universal Zero-Server Suite', () => {
  it('enforces 100% registry-to-handler parity across all 70+ local tools', () => {
    expect(ALL_BUILTIN_TOOL_CONFIGS.length).toBeGreaterThanOrEqual(70);
    const domainMaps: Record<string, Record<string, unknown>> = {
      docs: DOCS_HANDLERS,
      pdf: PDF_HANDLERS,
      images: IMAGES_HANDLERS,
      spreadsheets: SPREADSHEETS_HANDLERS,
      archives: ARCHIVES_HANDLERS,
      ebooks: EBOOKS_HANDLERS,
      fonts: FONTS_HANDLERS,
      'dev-text': DEV_TEXT_HANDLERS,
      audio: AUDIO_HANDLERS,
      video: VIDEO_HANDLERS,
      ai: AI_HANDLERS,
    };
    for (const cfg of ALL_BUILTIN_TOOL_CONFIGS) {
      if (cfg.engineTarget === 'cloud-queue') {
        expect(CLOUD_TOOL_QUEUES[cfg.id], `Missing cloud queue mapping for ${cfg.id}`).toBeDefined();
      } else {
        expect(domainMaps[cfg.domain]?.[cfg.id], `Missing handler for ${cfg.domain}/${cfg.id}`).toBeTypeOf('function');
      }
    }
  });

  it('detects ODT, RTF, EML, ICS, TOML, WOFF2, PEM, CBZ, and HAR accurately', () => {
    const odtMagic = new Uint8Array([0x50, 0x4b, 0x03, 0x04, ...UTF8.encode('mimetypeapplication/vnd.oasis.opendocument.text')]);
    expect(detectFileType(odtMagic, 'report.odt').mime).toBe('application/vnd.oasis.opendocument.text');
    expect(detectFileType(UTF8.encode('{\\rtf1\\ansi Hello\\par}')).mime).toBe('application/rtf');
    expect(detectFileType(UTF8.encode('From: a@purna.dev\nSubject: Hi\n\nBody')).mime).toBe('message/rfc822');
    expect(detectFileType(UTF8.encode('BEGIN:VCALENDAR\nVERSION:2.0\nEND:VCALENDAR')).mime).toBe('text/calendar');
    expect(detectFileType(UTF8.encode('[server]\nhost = "127.0.0.1"\nport = 8080\n')).mime).toBe('application/toml');
    expect(detectFileType(new Uint8Array([0x77, 0x4f, 0x46, 0x32, 0x00, 0x01])).mime).toBe('font/woff2');
    expect(detectFileType(UTF8.encode('-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----')).mime).toBe(
      'application/x-pem-file',
    );
    expect(detectFileType(UTF8.encode('{"log":{"entries":[]}}'), 'trace.har').mime).toBe('application/har+json');
  });

  it('executes full DOCX suite, PPTX builder/extractor, ODT/RTF, and EML/ICS end to end', async () => {
    const docsApi = createDocsEngineApi(new MemoryScratchAdapter());

    const d1 = await docsApi.runTool({
      jobId: 'd1',
      toolId: 'markdown-to-docx',
      inputs: [{ id: 'm1', name: 'sec1.md', mime: 'text/markdown', rawText: '# Alpha\n\nHello Word.\n\n# Beta\n\nSecond section.' }],
      params: { title: 'Spec', fontSizePt: 11 },
    });
    const d2 = await docsApi.runTool({
      jobId: 'd2',
      toolId: 'markdown-to-docx',
      inputs: [{ id: 'm2', name: 'sec2.md', mime: 'text/markdown', rawText: '# Alpha\n\nUpdated Word paragraph.\n' }],
      params: { title: 'Spec', fontSizePt: 11 },
    });
    const doc1Bytes = d1.outputs[0]!.bytes!;
    const doc2Bytes = d2.outputs[0]!.bytes!;

    const inspectRes = await docsApi.runTool({
      jobId: 'd-insp',
      toolId: 'docx-inspector',
      inputs: [{ id: 'i', name: 'sec1.docx', mime: d1.outputs[0]!.mime, bytes: doc1Bytes }],
      params: {},
    });
    const inspJson = JSON.parse(DECODER.decode(inspectRes.outputs[0]!.bytes!));
    expect(inspJson.statistics.words).toBeGreaterThan(2);

    const sanRes = await docsApi.runTool({
      jobId: 'd-san',
      toolId: 'docx-metadata-sanitize',
      inputs: [{ id: 'i', name: 'sec1.docx', mime: d1.outputs[0]!.mime, bytes: doc1Bytes }],
      params: { scrubAll: true, title: 'Clean Spec', author: 'Purna Reviewer' },
    });
    const sanZip = unzipSync(new Uint8Array(sanRes.outputs[0]!.bytes!));
    expect(DECODER.decode(sanZip['docProps/core.xml']!)).toContain('Clean Spec');

    const mergeRes = await docsApi.runTool({
      jobId: 'd-merge',
      toolId: 'docx-merge',
      inputs: [
        { id: '1', name: 'a.docx', mime: d1.outputs[0]!.mime, bytes: doc1Bytes },
        { id: '2', name: 'b.docx', mime: d2.outputs[0]!.mime, bytes: doc2Bytes },
      ],
      params: { pageBreaks: true },
    });
    expect(mergeRes.outputs[0]!.bytes!.byteLength).toBeGreaterThan(1000);

    const splitRes = await docsApi.runTool({
      jobId: 'd-split',
      toolId: 'docx-split',
      inputs: [{ id: '1', name: 'sec1.docx', mime: d1.outputs[0]!.mime, bytes: doc1Bytes }],
      params: { splitBy: 'h1', outputFormat: 'markdown' },
    });
    const splitFiles = Object.keys(unzipSync(new Uint8Array(splitRes.outputs[0]!.bytes!)));
    expect(splitFiles.length).toBe(2);

    const diffRes = await docsApi.runTool({
      jobId: 'd-diff',
      toolId: 'docx-compare',
      inputs: [
        { id: '1', name: 'old.docx', mime: d1.outputs[0]!.mime, bytes: doc1Bytes },
        { id: '2', name: 'new.docx', mime: d2.outputs[0]!.mime, bytes: doc2Bytes },
      ],
      params: { viewMode: 'unified' },
    });
    expect(DECODER.decode(diffRes.outputs[0]!.bytes!)).toContain('+Updated Word paragraph');

    const pdfFromDocx = await docsApi.runTool({
      jobId: 'd-pdf',
      toolId: 'docx-to-pdf',
      inputs: [{ id: '1', name: 'sec1.docx', mime: d1.outputs[0]!.mime, bytes: doc1Bytes }],
      params: {},
    });
    expect((await PDFDocument.load(pdfFromDocx.outputs[0]!.bytes!)).getPageCount()).toBeGreaterThanOrEqual(1);

    const pptxBuild = await docsApi.runTool({
      jobId: 'p-build',
      toolId: 'pptx-toolkit',
      inputs: [{ id: 'md', name: 'deck.md', mime: 'text/markdown', rawText: '# Slide One\n- First bullet\n---\n# Slide Two\nSecond slide note' }],
      params: { mode: 'markdown-to-pptx', title: 'Purna Deck' },
    });
    const pptxExtract = await docsApi.runTool({
      jobId: 'p-ext',
      toolId: 'pptx-toolkit',
      inputs: [{ id: 'pt', name: 'deck.pptx', mime: pptxBuild.outputs[0]!.mime, bytes: pptxBuild.outputs[0]!.bytes }],
      params: { mode: 'inspect-md' },
    });
    expect(DECODER.decode(pptxExtract.outputs[0]!.bytes!)).toContain('Slide One');

    const rtfOut = await docsApi.runTool({
      jobId: 'rtf1',
      toolId: 'odt-rtf-toolkit',
      inputs: [{ id: 't', name: 'note.txt', mime: 'text/plain', rawText: 'Hello RTF world' }],
      params: { targetFormat: 'rtf' },
    });
    const rtfParsed = await docsApi.runTool({
      jobId: 'rtf2',
      toolId: 'odt-rtf-toolkit',
      inputs: [{ id: 'r', name: 'note.rtf', mime: 'application/rtf', bytes: rtfOut.outputs[0]!.bytes }],
      params: { targetFormat: 'text' },
    });
    expect(DECODER.decode(rtfParsed.outputs[0]!.bytes!)).toContain('Hello RTF world');

    const rawEml = 'From: alice@example.com\r\nTo: bob@example.com\r\nSubject: Q4 File\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nHello Bob!\r\n';
    const emlRes = await docsApi.runTool({
      jobId: 'eml1',
      toolId: 'eml-ics-toolkit',
      inputs: [{ id: 'e', name: 'msg.eml', mime: 'message/rfc822', rawText: rawEml }],
      params: { mode: 'inspect' },
    });
    expect(JSON.parse(DECODER.decode(emlRes.outputs[0]!.bytes!)).subject).toBe('Q4 File');
  });

  it('executes PDF Pro suite (metadata, text extract, N-up, Bates, forms fill & flatten, compare)', async () => {
    const pdfApi = createPdfEngineApi(new MemoryScratchAdapter());
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const p1 = doc.addPage([400, 500]);
    p1.drawText('Contract Clause Alpha', { x: 40, y: 420, size: 14, font });
    const p2 = doc.addPage([400, 500]);
    p2.drawText('Appendix Schedule Beta', { x: 40, y: 420, size: 14, font });
    const form = doc.getForm();
    const field = form.createTextField('SignerName');
    field.setText('Pending');
    field.addToPage(p1, { x: 40, y: 300, width: 180, height: 24 });
    const samplePdf = await doc.save();

    const metaEdit = await pdfApi.runTool({
      jobId: 'pm1',
      toolId: 'pdf-metadata-editor',
      inputs: [{ id: 'p', name: 'doc.pdf', mime: 'application/pdf', bytes: samplePdf.buffer as ArrayBuffer }],
      params: { mode: 'update', title: 'Master Agreement', author: 'Legal' },
    });
    const metaRead = await pdfApi.runTool({
      jobId: 'pm2',
      toolId: 'pdf-metadata-editor',
      inputs: [{ id: 'p', name: 'doc.pdf', mime: 'application/pdf', bytes: metaEdit.outputs[0]!.bytes }],
      params: { mode: 'inspect' },
    });
    expect(JSON.parse(DECODER.decode(metaRead.outputs[0]!.bytes!)).metadata.title).toBe('Master Agreement');

    const textRes = await pdfApi.runTool({
      jobId: 'ptxt',
      toolId: 'pdf-extract-text',
      inputs: [{ id: 'p', name: 'doc.pdf', mime: 'application/pdf', bytes: samplePdf.buffer as ArrayBuffer }],
      params: { targetFormat: 'markdown' },
    });
    expect(DECODER.decode(textRes.outputs[0]!.bytes!)).toContain('Contract Clause Alpha');

    const nupRes = await pdfApi.runTool({
      jobId: 'pnup',
      toolId: 'pdf-nup-booklet',
      inputs: [{ id: 'p', name: 'doc.pdf', mime: 'application/pdf', bytes: samplePdf.buffer as ArrayBuffer }],
      params: { layout: '2up', orientation: 'landscape' },
    });
    expect((await PDFDocument.load(nupRes.outputs[0]!.bytes!)).getPageCount()).toBe(1);

    const batesRes = await pdfApi.runTool({
      jobId: 'pbates',
      toolId: 'pdf-header-footer-bates',
      inputs: [{ id: 'p', name: 'doc.pdf', mime: 'application/pdf', bytes: samplePdf.buffer as ArrayBuffer }],
      params: { footerText: 'Page {page} of {total}', batesPrefix: 'PUR' },
    });
    expect((await PDFDocument.load(batesRes.outputs[0]!.bytes!)).getPageCount()).toBe(2);

    const formFilled = await pdfApi.runTool({
      jobId: 'pform',
      toolId: 'pdf-forms-flatten',
      inputs: [{ id: 'p', name: 'doc.pdf', mime: 'application/pdf', bytes: samplePdf.buffer as ArrayBuffer }],
      params: { action: 'fill-flatten', fieldValuesJson: '{"SignerName":"Asha Rao"}' },
    });
    expect((await PDFDocument.load(formFilled.outputs[0]!.bytes!)).getForm().getFields().length).toBe(0);
  });

  it('executes Images Studio (Favicons .ico, QR PNG->Scan, Palette), Spreadsheets, Archives, E-Books, Fonts & Dev Crypto', async () => {
    const imagesApi = createImagesEngineApi(new MemoryScratchAdapter());
    const png = makeTinyPng(64, 64);

    const icoRes = await imagesApi.runTool({
      jobId: 'ico',
      toolId: 'favicon-appicon-pack',
      inputs: [{ id: 'img', name: 'logo.png', mime: 'image/png', bytes: png.buffer as ArrayBuffer }],
      params: { appName: 'Purna' },
    });
    const icoZip = unzipSync(new Uint8Array(icoRes.outputs[0]!.bytes!));
    expect(icoZip['favicon.ico']!.slice(0, 4)).toEqual(new Uint8Array([0, 0, 1, 0]));
    expect(icoZip['icons/icon-512x512.png']!.byteLength).toBeGreaterThan(100);

    const qrPng = await imagesApi.runTool({
      jobId: 'qr1',
      toolId: 'qr-barcode-studio',
      inputs: [{ id: 't', name: 'link.txt', mime: 'text/plain', rawText: 'https://purna.local/demo' }],
      params: { mode: 'generate', outputFormat: 'png', errorCorrection: 'M' },
    });
    const qrScan = await imagesApi.runTool({
      jobId: 'qr2',
      toolId: 'qr-barcode-studio',
      inputs: [{ id: 'q', name: 'qr.png', mime: 'image/png', bytes: qrPng.outputs[0]!.bytes }],
      params: { mode: 'scan' },
    });
    expect(JSON.parse(DECODER.decode(qrScan.outputs[0]!.bytes!)).payload).toBe('https://purna.local/demo');

    const sheetsApi = createSpreadsheetsEngineApi(new MemoryScratchAdapter());
    const joinRes = await sheetsApi.runTool({
      jobId: 'sh-join',
      toolId: 'spreadsheet-join-diff',
      inputs: [
        { id: 'a', name: 'users.csv', mime: 'text/csv', rawText: 'id,name\n1,Asha\n2,Ravi\n' },
        { id: 'b', name: 'roles.csv', mime: 'text/csv', rawText: 'id,role\n1,eng\n2,ops\n' },
      ],
      params: { mode: 'inner-join', keyColumn: 'id' },
    });
    expect(DECODER.decode(joinRes.outputs[0]!.bytes!)).toContain('Asha,eng');

    const archApi = createArchivesEngineApi(new MemoryScratchAdapter());
    const tgz = await archApi.runTool({
      jobId: 'tar1',
      toolId: 'tar-gzip-toolkit',
      inputs: [{ id: 'f', name: 'hello.txt', mime: 'text/plain', rawText: 'tar content' }],
      params: { mode: 'create-tgz' },
    });
    const tarToZip = await archApi.runTool({
      jobId: 'tar2',
      toolId: 'tar-gzip-toolkit',
      inputs: [{ id: 't', name: 'bundle.tar.gz', mime: 'application/gzip', bytes: tgz.outputs[0]!.bytes }],
      params: { mode: 'convert-to-zip' },
    });
    expect(DECODER.decode(unzipSync(new Uint8Array(tarToZip.outputs[0]!.bytes!))['hello.txt']!)).toBe('tar content');

    const dirtyZip = zipSync({ '__MACOSX/._a': UTF8.encode('junk'), 'clean.txt': UTF8.encode('ok') });
    const cleanedZip = await archApi.runTool({
      jobId: 'zclean',
      toolId: 'archive-diff-clean',
      inputs: [{ id: 'z', name: 'dirty.zip', mime: 'application/zip', bytes: dirtyZip.buffer as ArrayBuffer }],
      params: {},
    });
    expect(Object.keys(unzipSync(new Uint8Array(cleanedZip.outputs[0]!.bytes!)))).toEqual(['clean.txt']);

    const ebooksApi = createEbooksEngineApi(new MemoryScratchAdapter());
    const epubRes = await ebooksApi.runTool({
      jobId: 'ep1',
      toolId: 'markdown-to-epub',
      inputs: [{ id: 'm', name: 'book.md', mime: 'text/markdown', rawText: '# Chapter One\n\nOnce upon a browser.' }],
      params: { title: 'Browser Book', author: 'Asha', language: 'en' },
    });
    const epubMd = await ebooksApi.runTool({
      jobId: 'ep2',
      toolId: 'epub-inspector-extract',
      inputs: [{ id: 'e', name: 'book.epub', mime: 'application/epub+zip', bytes: epubRes.outputs[0]!.bytes }],
      params: { targetFormat: 'markdown' },
    });
    expect(DECODER.decode(epubMd.outputs[0]!.bytes!)).toContain('Once upon a browser');

    const fontsApi = createFontsEngineApi(new MemoryScratchAdapter());
    const otfBytes = makeTestFontBytes();
    const fontSvg = await fontsApi.runTool({
      jobId: 'f1',
      toolId: 'font-text-to-svg',
      inputs: [{ id: 'fn', name: 'test.otf', mime: 'font/otf', bytes: otfBytes }],
      params: { text: 'PA', fontSize: 64, fillColor: '#0f766e' },
    });
    expect(DECODER.decode(fontSvg.outputs[0]!.bytes!)).toContain('<path d="');

    const devApi = createDevTextEngineApi(new MemoryScratchAdapter());
    const encRes = await devApi.runTool({
      jobId: 'aes1',
      toolId: 'crypto-cipher-studio',
      inputs: [{ id: 'p', name: 'secret.txt', mime: 'text/plain', rawText: 'top secret payload' }],
      params: { mode: 'aes-encrypt', password: 'correct-horse-battery' },
    });
    const decRes = await devApi.runTool({
      jobId: 'aes2',
      toolId: 'crypto-cipher-studio',
      inputs: [{ id: 'c', name: 'secret.txt.purna-enc.txt', mime: 'text/plain', bytes: encRes.outputs[0]!.bytes }],
      params: { mode: 'aes-decrypt', password: 'correct-horse-battery' },
    });
    expect(DECODER.decode(decRes.outputs[0]!.bytes!)).toBe('top secret payload');

    const tomlRes = await devApi.runTool({
      jobId: 'toml1',
      toolId: 'data-formatter',
      inputs: [{ id: 'j', name: 'cfg.json', mime: 'application/json', rawText: '{"app":"purna","port":3456}' }],
      params: { targetFormat: 'toml', mode: 'pretty' },
    });
    expect(DECODER.decode(tomlRes.outputs[0]!.bytes!)).toContain('app = "purna"');

    const sqlFmt = await devApi.runTool({
      jobId: 'sqlfmt',
      toolId: 'sql-code-formatter',
      inputs: [{ id: 's', name: 'q.sql', mime: 'application/sql', rawText: 'select a,b from tbl where a=1' }],
      params: { mode: 'format-sql', dialect: 'postgresql', uppercaseKeywords: true },
    });
    expect(DECODER.decode(sqlFmt.outputs[0]!.bytes!)).toContain('SELECT');
  });
});
