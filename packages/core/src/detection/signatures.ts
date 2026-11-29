import type { ToolDomain } from '../registry/schema';

export interface MagicSignatureMatch {
  mime: string;
  extension: string;
  domainHint: ToolDomain | 'unknown';
}

function matchesBytesAt(bytes: Uint8Array, offset: number, pattern: number[]): boolean {
  if (bytes.length < offset + pattern.length) return false;
  for (let i = 0; i < pattern.length; i += 1) {
    if (bytes[offset + i] !== pattern[i]) return false;
  }
  return true;
}

function asciiAt(bytes: Uint8Array, offset: number, length: number): string {
  if (bytes.length < offset + length) return '';
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += String.fromCharCode(bytes[offset + i] ?? 0);
  }
  return out;
}

function asciiIncludes(bytes: Uint8Array, needle: string, maxScan = 512): boolean {
  const limit = Math.min(bytes.length, maxScan);
  let slice = '';
  for (let i = 0; i < limit; i += 1) {
    const code = bytes[i] ?? 0;
    slice += code >= 32 && code <= 126 ? String.fromCharCode(code) : ' ';
  }
  return slice.includes(needle);
}

export function detectBinaryMagic(bytes: Uint8Array): MagicSignatureMatch | null {
  if (bytes.length === 0) return null;

  // PDF: %PDF-
  if (matchesBytesAt(bytes, 0, [0x25, 0x50, 0x44, 0x46, 0x2d])) {
    return { mime: 'application/pdf', extension: 'pdf', domainHint: 'pdf' };
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (matchesBytesAt(bytes, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return { mime: 'image/png', extension: 'png', domainHint: 'images' };
  }

  // JPEG: FF D8 FF
  if (matchesBytesAt(bytes, 0, [0xff, 0xd8, 0xff])) {
    return { mime: 'image/jpeg', extension: 'jpg', domainHint: 'images' };
  }

  // GIF87a / GIF89a
  if (
    matchesBytesAt(bytes, 0, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) ||
    matchesBytesAt(bytes, 0, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61])
  ) {
    return { mime: 'image/gif', extension: 'gif', domainHint: 'images' };
  }

  // RIFF containers: WEBP, WAVE, AVI
  if (matchesBytesAt(bytes, 0, [0x52, 0x49, 0x46, 0x46]) && bytes.length >= 12) {
    const subType = asciiAt(bytes, 8, 4);
    if (subType === 'WEBP') return { mime: 'image/webp', extension: 'webp', domainHint: 'images' };
    if (subType === 'WAVE') return { mime: 'audio/wav', extension: 'wav', domainHint: 'audio' };
    if (subType === 'AVI ') return { mime: 'video/x-msvideo', extension: 'avi', domainHint: 'video' };
  }

  // ISO BMFF (ftyp at offset 4): AVIF, HEIC, MOV, M4A, MP4
  if (asciiAt(bytes, 4, 4) === 'ftyp' && bytes.length >= 12) {
    const brand = asciiAt(bytes, 8, 4);
    if (brand === 'avif' || brand === 'avis') {
      return { mime: 'image/avif', extension: 'avif', domainHint: 'images' };
    }
    if (brand === 'heic' || brand === 'heix' || brand === 'mif1' || brand === 'msf1') {
      return { mime: 'image/heic', extension: 'heic', domainHint: 'images' };
    }
    if (brand === 'qt  ') {
      return { mime: 'video/quicktime', extension: 'mov', domainHint: 'video' };
    }
    if (brand === 'M4A ') {
      return { mime: 'audio/mp4', extension: 'm4a', domainHint: 'audio' };
    }
    if (['mp41', 'mp42', 'isom', 'iso2', 'avc1', 'mp71'].includes(brand)) {
      return { mime: 'video/mp4', extension: 'mp4', domainHint: 'video' };
    }
  }

  // EBML (Matroska / WebM): 1A 45 DF A3
  if (matchesBytesAt(bytes, 0, [0x1a, 0x45, 0xdf, 0xa3])) {
    if (asciiIncludes(bytes, 'webm', 128)) {
      return { mime: 'video/webm', extension: 'webm', domainHint: 'video' };
    }
    return { mime: 'video/x-matroska', extension: 'mkv', domainHint: 'video' };
  }

  // Audio: FLAC, OGG, ADTS AAC, MP3 (ID3 or MPEG Layer I-III frame sync)
  if (matchesBytesAt(bytes, 0, [0x66, 0x4c, 0x61, 0x43])) {
    return { mime: 'audio/flac', extension: 'flac', domainHint: 'audio' };
  }
  if (matchesBytesAt(bytes, 0, [0x4f, 0x67, 0x67, 0x53])) {
    return { mime: 'audio/ogg', extension: 'ogg', domainHint: 'audio' };
  }
  if (bytes.length >= 7 && bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xf6) === 0xf0) {
    return { mime: 'audio/aac', extension: 'aac', domainHint: 'audio' };
  }
  if (
    matchesBytesAt(bytes, 0, [0x49, 0x44, 0x33]) ||
    (bytes.length >= 2 &&
      bytes[0] === 0xff &&
      ((bytes[1] ?? 0) & 0xe0) === 0xe0 &&
      ((bytes[1] ?? 0) & 0x06) !== 0x00)
  ) {
    return { mime: 'audio/mpeg', extension: 'mp3', domainHint: 'audio' };
  }

  // Archives & ZIP-backed containers (EPUB, ODT, DOCX, XLSX, PPTX, ZIP)
  if (matchesBytesAt(bytes, 0, [0x50, 0x4b, 0x03, 0x04])) {
    if (asciiIncludes(bytes, 'application/epub+zip', 128)) {
      return { mime: 'application/epub+zip', extension: 'epub', domainHint: 'ebooks' };
    }
    if (asciiIncludes(bytes, 'application/vnd.oasis.opendocument.text', 128)) {
      return { mime: 'application/vnd.oasis.opendocument.text', extension: 'odt', domainHint: 'docs' };
    }
    if (asciiIncludes(bytes, 'word/', 2048)) {
      return {
        mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        extension: 'docx',
        domainHint: 'docs',
      };
    }
    if (asciiIncludes(bytes, 'xl/', 2048)) {
      return {
        mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        extension: 'xlsx',
        domainHint: 'spreadsheets',
      };
    }
    if (asciiIncludes(bytes, 'ppt/', 2048)) {
      return {
        mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        extension: 'pptx',
        domainHint: 'docs',
      };
    }
    return { mime: 'application/zip', extension: 'zip', domainHint: 'archives' };
  }

  // RAR, 7Z, GZIP, TAR
  if (matchesBytesAt(bytes, 0, [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07])) {
    return { mime: 'application/vnd.rar', extension: 'rar', domainHint: 'archives' };
  }
  if (matchesBytesAt(bytes, 0, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])) {
    return { mime: 'application/x-7z-compressed', extension: '7z', domainHint: 'archives' };
  }
  if (matchesBytesAt(bytes, 0, [0x1f, 0x8b])) {
    return { mime: 'application/gzip', extension: 'gz', domainHint: 'archives' };
  }
  if (asciiAt(bytes, 257, 5) === 'ustar') {
    return { mime: 'application/x-tar', extension: 'tar', domainHint: 'archives' };
  }

  // Photoshop PSD, TIFF (II* / MM*), PostScript/EPS, and Palm/MOBI e-book
  if (matchesBytesAt(bytes, 0, [0x38, 0x42, 0x50, 0x53])) {
    return { mime: 'image/vnd.adobe.photoshop', extension: 'psd', domainHint: 'images' };
  }
  if (matchesBytesAt(bytes, 0, [0x49, 0x49, 0x2a, 0x00]) || matchesBytesAt(bytes, 0, [0x4d, 0x4d, 0x00, 0x2a])) {
    return { mime: 'image/tiff', extension: 'tiff', domainHint: 'images' };
  }
  if (asciiAt(bytes, 0, 10) === '%!PS-Adobe') {
    return { mime: 'application/postscript', extension: 'eps', domainHint: 'images' };
  }
  if (asciiAt(bytes, 60, 8) === 'BOOKMOBI') {
    return { mime: 'application/x-mobipocket-ebook', extension: 'mobi', domainHint: 'ebooks' };
  }

  // Spreadsheets & Data binary formats: Parquet, SQLite
  if (matchesBytesAt(bytes, 0, [0x50, 0x41, 0x52, 0x31])) {
    return { mime: 'application/vnd.apache.parquet', extension: 'parquet', domainHint: 'spreadsheets' };
  }
  if (asciiAt(bytes, 0, 15) === 'SQLite format 3') {
    return { mime: 'application/vnd.sqlite3', extension: 'sqlite', domainHint: 'spreadsheets' };
  }

  // Windows ICO
  if (matchesBytesAt(bytes, 0, [0x00, 0x00, 0x01, 0x00])) {
    return { mime: 'image/x-icon', extension: 'ico', domainHint: 'images' };
  }

  // Web & Desktop Fonts: WOFF2, WOFF, OTF, TTF
  if (matchesBytesAt(bytes, 0, [0x77, 0x4f, 0x46, 0x32])) {
    return { mime: 'font/woff2', extension: 'woff2', domainHint: 'fonts' };
  }
  if (matchesBytesAt(bytes, 0, [0x77, 0x4f, 0x46, 0x46])) {
    return { mime: 'font/woff', extension: 'woff', domainHint: 'fonts' };
  }
  if (matchesBytesAt(bytes, 0, [0x4f, 0x54, 0x54, 0x4f])) {
    return { mime: 'font/otf', extension: 'otf', domainHint: 'fonts' };
  }
  if (
    matchesBytesAt(bytes, 0, [0x00, 0x01, 0x00, 0x00]) &&
    bytes.length >= 16 &&
    (bytes[4] ?? 0) === 0 &&
    (bytes[5] ?? 0) >= 4 &&
    (bytes[5] ?? 0) <= 64 &&
    /^[A-Za-z0-9/ ]{4}$/.test(asciiAt(bytes, 12, 4))
  ) {
    return { mime: 'font/ttf', extension: 'ttf', domainHint: 'fonts' };
  }

  return null;
}
