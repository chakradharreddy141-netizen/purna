import { describe, expect, it } from 'vitest';
import { detectFileType } from '../detection/detect';

function bytesOf(...vals: number[]): Uint8Array {
  return new Uint8Array(vals);
}

function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

describe('detectFileType magic-byte and heuristic detection', () => {
  it('detects PNG magic bytes even when misnamed as .jpg', () => {
    const pngHeader = bytesOf(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00);
    const detected = detectFileType(pngHeader, 'avatar.jpg');

    expect(detected.mime).toBe('image/png');
    expect(detected.extension).toBe('png');
    expect(detected.confidence).toBe('magic');
    expect(detected.declaredExtension).toBe('jpg');
    expect(detected.extensionMismatch).toBe(true);
  });

  it('detects PDF magic bytes even when disguised as .txt', () => {
    const pdfBytes = utf8('%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>');
    const detected = detectFileType(pdfBytes, 'notes.txt');

    expect(detected.mime).toBe('application/pdf');
    expect(detected.extension).toBe('pdf');
    expect(detected.domainHint).toBe('pdf');
    expect(detected.extensionMismatch).toBe(true);
  });

  it('accepts canonical extension aliases without flagging mismatch', () => {
    const jpegHeader = bytesOf(0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10);
    const detected = detectFileType(jpegHeader, 'photo.jpeg');

    expect(detected.mime).toBe('image/jpeg');
    expect(detected.extensionMismatch).toBe(false);
  });

  it('detects RIFF containers (WebP, WAV, AVI) and ISO BMFF (MP4, HEIC)', () => {
    const webp = utf8('RIFF1234WEBP');
    const wav = utf8('RIFF1234WAVE');
    const avi = utf8('RIFF1234AVI ');
    const mp4 = utf8('\x00\x00\x00\x18ftypisom\x00\x00\x02\x00');
    const heic = utf8('\x00\x00\x00\x18ftypheic\x00\x00\x00\x00');

    expect(detectFileType(webp).mime).toBe('image/webp');
    expect(detectFileType(wav).mime).toBe('audio/wav');
    expect(detectFileType(avi).mime).toBe('video/x-msvideo');
    expect(detectFileType(mp4).mime).toBe('video/mp4');
    expect(detectFileType(heic).mime).toBe('image/heic');
  });

  it('sniffs ZIP-backed containers (EPUB, DOCX, XLSX, generic ZIP)', () => {
    const zipPrefix = [0x50, 0x4b, 0x03, 0x04];
    const epub = new Uint8Array([...zipPrefix, ...utf8('  mimetypeapplication/epub+zip')]);
    const docx = new Uint8Array([...zipPrefix, ...utf8('  [Content_Types].xml word/document.xml')]);
    const xlsx = new Uint8Array([...zipPrefix, ...utf8('  [Content_Types].xml xl/workbook.xml')]);
    const plainZip = new Uint8Array([...zipPrefix, ...utf8('  readme.txt')]);

    expect(detectFileType(epub).mime).toBe('application/epub+zip');
    expect(detectFileType(docx).mime).toBe(
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    );
    expect(detectFileType(xlsx).mime).toBe(
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    expect(detectFileType(plainZip).mime).toBe('application/zip');
  });

  it('detects JSON, YAML, XML, SVG, CSV, SRT, and falls back safely for binary blobs', () => {
    expect(detectFileType(utf8('{"name":"purna","phase":1}'), 'data.txt').mime).toBe(
      'application/json',
    );
    expect(detectFileType(utf8('---\nname: purna\nphase: 1\n')).mime).toBe('text/yaml');
    expect(detectFileType(utf8('<?xml version="1.0"?><root><item>1</item></root>')).mime).toBe(
      'application/xml',
    );
    expect(detectFileType(utf8('<svg viewBox="0 0 10 10"><rect /></svg>')).mime).toBe(
      'image/svg+xml',
    );
    expect(detectFileType(utf8('id,name,role\n1,Asha,dev\n2,Ravi,ops')).mime).toBe('text/csv');
    expect(
      detectFileType(utf8('1\n00:00:01,000 --> 00:00:03,500\nHello world\n')).mime,
    ).toBe('application/x-subrip');
    expect(detectFileType(bytesOf(0x00, 0xff, 0x10, 0x02, 0x88)).mime).toBe(
      'application/octet-stream',
    );
  });
});
