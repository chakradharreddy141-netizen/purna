import { format as formatSql } from 'sql-formatter';
import { getInputBytes, getInputText, replaceExtension, toArrayBuffer, type LocalToolHandler } from '../../tools/runner';

const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: false });

function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/-/g, '+').replace(/_/g, '/').replace(/\s+/g, '');
  const pad = clean.length % 4 ? '='.repeat(4 - (clean.length % 4)) : '';
  const bin = atob(clean + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function bytesToBase32(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31]!;
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32_ALPHABET[(value << (5 - bits)) & 31]!;
  while (out.length % 8 !== 0) out += '=';
  return out;
}

function base32ToBytes(str: string): Uint8Array {
  const clean = str.toUpperCase().replace(/=+$/, '').replace(/\s+/g, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx < 0) throw new Error(`Invalid Base32 character "${ch}".`);
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

export const runEncodingCascade: LocalToolHandler = async (jobId, inputs, rawParams) => {
  const input = inputs[0];
  if (!input) throw new Error('Encoding Cascade requires a file or pasted text.');
  const op = typeof rawParams.operation === 'string' ? rawParams.operation : 'base64-encode';
  const bytes = getInputBytes(input);
  const text = getInputText(input);

  let outText = '';
  if (op === 'base64-encode') outText = bytesToBase64(bytes);
  else if (op === 'base64url-encode') outText = bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  else if (op === 'base64-decode') outText = UTF8_DECODER.decode(base64ToBytes(text.trim()));
  else if (op === 'base32-encode') outText = bytesToBase32(bytes);
  else if (op === 'base32-decode') outText = UTF8_DECODER.decode(base32ToBytes(text.trim()));
  else if (op === 'hex-encode') outText = Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
  else if (op === 'hex-decode') {
    const clean = text.replace(/\s+/g, '');
    if (clean.length % 2 !== 0 || /[^0-9a-fA-F]/.test(clean)) throw new Error('Invalid hex string.');
    const dec = new Uint8Array(clean.length / 2);
    for (let i = 0; i < dec.length; i += 1) dec[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
    outText = UTF8_DECODER.decode(dec);
  } else if (op === 'binary-encode') outText = Array.from(bytes).map((b) => b.toString(2).padStart(8, '0')).join(' ');
  else if (op === 'url-encode') outText = encodeURIComponent(text);
  else if (op === 'url-decode') outText = decodeURIComponent(text);
  else if (op === 'html-encode') {
    outText = text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
  } else if (op === 'html-decode') {
    outText = text.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'");
  } else if (op === 'data-uri') {
    outText = `data:${input.mime || 'application/octet-stream'};base64,${bytesToBase64(bytes)}`;
  }

  const encoded = UTF8_ENCODER.encode(outText.endsWith('\n') ? outText : `${outText}\n`);
  return [
    {
      id: `${jobId}-encoded`,
      filename: replaceExtension(input.name, 'txt'),
      mime: 'text/plain',
      bytes: toArrayBuffer(encoded),
      previewKind: 'code',
      previewData: {
        text: `${outText}\n`,
        sourceFormat: input.mime,
        targetFormat: op,
        mode: op,
        lineCount: outText.split(/\r?\n/).length,
        byteSize: encoded.byteLength,
      },
    },
  ];
};

export const runJwtTokenInspector: LocalToolHandler = async (jobId, inputs, rawParams) => {
  const input = inputs[0];
  if (!input) throw new Error('JWT Inspector requires a token string or file.');
  const token = getInputText(input).trim().replace(/^Bearer\s+/i, '');
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('Invalid JWT format. Expected header.payload.signature.');

  const header = JSON.parse(UTF8_DECODER.decode(base64ToBytes(parts[0]!))) as Record<string, unknown>;
  const payload = JSON.parse(UTF8_DECODER.decode(base64ToBytes(parts[1]!))) as Record<string, unknown>;
  const secret = typeof rawParams.hmacSecret === 'string' ? rawParams.hmacSecret : '';
  let signatureValid: boolean | null = null;

  if (secret && typeof header.alg === 'string' && header.alg.startsWith('HS')) {
    const hashAlg = header.alg === 'HS512' ? 'SHA-512' : header.alg === 'HS384' ? 'SHA-384' : 'SHA-256';
    const key = await globalThis.crypto.subtle.importKey(
      'raw',
      UTF8_ENCODER.encode(secret),
      { name: 'HMAC', hash: hashAlg },
      false,
      ['verify'],
    );
    const sigBytes = base64ToBytes(parts[2]!);
    const dataBytes = UTF8_ENCODER.encode(`${parts[0]}.${parts[1]}`);
    signatureValid = await globalThis.crypto.subtle.verify(
      'HMAC',
      key,
      toArrayBuffer(sigBytes),
      toArrayBuffer(dataBytes),
    );
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const exp = typeof payload.exp === 'number' ? payload.exp : null;
  const nbf = typeof payload.nbf === 'number' ? payload.nbf : null;
  const iat = typeof payload.iat === 'number' ? payload.iat : null;

  const report = {
    validStructure: true,
    signatureVerified: signatureValid === null ? 'unverified (provide HMAC secret to verify HS*)' : signatureValid,
    timing: {
      expired: exp !== null ? nowSec > exp : false,
      notBeforeActive: nbf !== null ? nowSec >= nbf : true,
      issuedAtIso: iat !== null ? new Date(iat * 1000).toISOString() : null,
      expiresAtIso: exp !== null ? new Date(exp * 1000).toISOString() : null,
    },
    header,
    payload,
  };

  const json = `${JSON.stringify(report, null, 2)}\n`;
  const encoded = UTF8_ENCODER.encode(json);
  return [
    {
      id: `${jobId}-jwt`,
      filename: 'jwt-decoded.json',
      mime: 'application/json',
      bytes: toArrayBuffer(encoded),
      previewKind: 'code',
      previewData: {
        text: json,
        sourceFormat: 'jwt',
        targetFormat: 'json',
        mode: 'jwt-inspect',
        lineCount: json.split(/\r?\n/).length,
        byteSize: encoded.byteLength,
      },
    },
  ];
};

async function deriveAesKey(password: string, salt: Uint8Array, usages: Array<'encrypt' | 'decrypt'>) {
  const baseKey = await globalThis.crypto.subtle.importKey(
    'raw',
    UTF8_ENCODER.encode(password),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return globalThis.crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: toArrayBuffer(salt), iterations: 100_000, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    usages,
  );
}

export const runCryptoCipherStudio: LocalToolHandler = async (jobId, inputs, rawParams) => {
  const mode =
    rawParams.mode === 'aes-decrypt' || rawParams.mode === 'keygen-ecdsa' || rawParams.mode === 'keygen-rsa'
      ? rawParams.mode
      : 'aes-encrypt';

  if (mode === 'keygen-ecdsa' || mode === 'keygen-rsa') {
    const pair =
      mode === 'keygen-rsa'
        ? await globalThis.crypto.subtle.generateKey(
            { name: 'RSA-OAEP', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
            true,
            ['encrypt', 'decrypt'],
          )
        : await globalThis.crypto.subtle.generateKey(
            { name: 'ECDSA', namedCurve: 'P-256' },
            true,
            ['sign', 'verify'],
          );
    const spki = new Uint8Array(await globalThis.crypto.subtle.exportKey('spki', pair.publicKey));
    const pkcs8 = new Uint8Array(await globalThis.crypto.subtle.exportKey('pkcs8', pair.privateKey));
    const wrapPem = (label: string, der: Uint8Array) =>
      `-----BEGIN ${label}-----\n${(bytesToBase64(der).match(/.{1,64}/g) ?? []).join('\n')}\n-----END ${label}-----`;
    const bundle = `${wrapPem('PUBLIC KEY', spki)}\n\n${wrapPem('PRIVATE KEY', pkcs8)}\n`;
    const encoded = UTF8_ENCODER.encode(bundle);
    return [
      {
        id: `${jobId}-keys`,
        filename: `${mode === 'keygen-rsa' ? 'rsa-2048' : 'ecdsa-p256'}.pem`,
        mime: 'application/x-pem-file',
        bytes: toArrayBuffer(encoded),
        previewKind: 'code',
        previewData: {
          text: bundle,
          sourceFormat: 'webcrypto',
          targetFormat: 'pem',
          mode,
          lineCount: bundle.split(/\r?\n/).length,
          byteSize: encoded.byteLength,
        },
      },
    ];
  }

  const input = inputs[0];
  if (!input) throw new Error('AES-GCM Encrypt/Decrypt requires an input file or text block.');
  const password = typeof rawParams.password === 'string' ? rawParams.password : '';
  if (!password) throw new Error('Enter a passphrase for AES-256-GCM PBKDF2 encryption/decryption.');

  if (mode === 'aes-encrypt') {
    const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
    const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
    const key = await deriveAesKey(password, salt, ['encrypt']);
    const plain = getInputBytes(input);
    const cipher = new Uint8Array(
      await globalThis.crypto.subtle.encrypt({ name: 'AES-GCM', iv: toArrayBuffer(iv) }, key, toArrayBuffer(plain)),
    );
    const envelope = `PURNA1.${bytesToBase64(salt)}.${bytesToBase64(iv)}.${bytesToBase64(cipher)}\n`;
    const encoded = UTF8_ENCODER.encode(envelope);
    return [
      {
        id: `${jobId}-enc`,
        filename: `${input.name}.purna-enc.txt`,
        mime: 'text/plain',
        bytes: toArrayBuffer(encoded),
        previewKind: 'code',
        previewData: {
          text: envelope,
          sourceFormat: input.mime,
          targetFormat: 'aes-256-gcm',
          mode,
          lineCount: 1,
          byteSize: encoded.byteLength,
        },
      },
    ];
  }

  const envelope = getInputText(input).trim();
  const [magic, saltB64, ivB64, cipherB64] = envelope.split('.');
  if (magic !== 'PURNA1' || !saltB64 || !ivB64 || !cipherB64) {
    throw new Error('Invalid encrypted envelope. Expected PURNA1.<salt>.<iv>.<ciphertext>.');
  }
  const key = await deriveAesKey(password, base64ToBytes(saltB64), ['decrypt']);
  const plainBuf = await globalThis.crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(base64ToBytes(ivB64)) },
    key,
    toArrayBuffer(base64ToBytes(cipherB64)),
  );
  const plainBytes = new Uint8Array(plainBuf);
  const plainText = UTF8_DECODER.decode(plainBytes);
  return [
    {
      id: `${jobId}-dec`,
      filename: input.name.replace(/\.purna-enc\.txt$/i, '') || 'decrypted.txt',
      mime: 'text/plain',
      bytes: toArrayBuffer(plainBytes),
      previewKind: 'code',
      previewData: {
        text: plainText,
        sourceFormat: 'aes-256-gcm',
        targetFormat: 'plaintext',
        mode,
        lineCount: plainText.split(/\r?\n/).length,
        byteSize: plainBytes.byteLength,
      },
    },
  ];
};

// Minimal pure-TS ASN.1 DER TLV parser for X.509 certificate inspection
interface Asn1Node {
  tag: number;
  start: number;
  headerLen: number;
  length: number;
  valueBytes: Uint8Array;
  children: Asn1Node[];
}

function readAsn1(bytes: Uint8Array, offset = 0, end = bytes.length, depth = 0): Asn1Node {
  if (depth > 64) {
    throw new Error('ASN.1 certificate exceeds maximum nesting depth.');
  }
  if (offset + 2 > end) {
    throw new Error('Truncated ASN.1 header in certificate.');
  }
  const tag = bytes[offset]!;
  const lenByte = bytes[offset + 1]!;
  let pos = offset + 2;
  let length = lenByte;
  if (lenByte & 0x80) {
    const numOctets = lenByte & 0x7f;
    if (numOctets === 0 || numOctets > 4 || pos + numOctets > end) {
      throw new Error('Invalid or unsupported ASN.1 DER length encoding in certificate.');
    }
    length = 0;
    for (let i = 0; i < numOctets; i += 1) {
      length = length * 256 + bytes[pos++]!;
    }
  }
  if (length < 0 || pos + length > end) {
    throw new Error('Truncated or out-of-bounds ASN.1 element length in certificate.');
  }
  const headerLen = pos - offset;
  const valEnd = pos + length;
  const valueBytes = bytes.subarray(pos, valEnd);
  const isConstructed = (tag & 0x20) !== 0;
  const children: Asn1Node[] = [];
  if (isConstructed) {
    let cur = pos;
    while (cur < valEnd) {
      const child = readAsn1(bytes, cur, valEnd, depth + 1);
      const step = child.headerLen + child.length;
      if (step <= 0) {
        throw new Error('Malformed zero-length ASN.1 child element.');
      }
      children.push(child);
      cur += step;
    }
  }
  return { tag, start: offset, headerLen, length, valueBytes, children };
}

function decodeOid(bytes: Uint8Array): string {
  if (bytes.length === 0) return '';
  const first = bytes[0]!;
  const parts = [Math.floor(first / 40), first % 40];
  let val = 0;
  for (let i = 1; i < bytes.length; i += 1) {
    const b = bytes[i]!;
    val = (val << 7) | (b & 0x7f);
    if ((b & 0x80) === 0) {
      parts.push(val);
      val = 0;
    }
  }
  return parts.join('.');
}

const OID_NAMES: Record<string, string> = {
  '2.5.4.3': 'CN',
  '2.5.4.6': 'C',
  '2.5.4.7': 'L',
  '2.5.4.8': 'ST',
  '2.5.4.10': 'O',
  '2.5.4.11': 'OU',
  '1.2.840.113549.1.1.11': 'sha256WithRSAEncryption',
  '1.2.840.113549.1.1.12': 'sha384WithRSAEncryption',
  '1.2.840.10045.4.3.2': 'ecdsa-with-SHA256',
  '1.2.840.113549.1.1.1': 'rsaEncryption',
  '1.2.840.10045.2.1': 'ecPublicKey',
};

function parseDistinguishedName(node: Asn1Node): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rdn of node.children) {
    const seq = rdn.children[0];
    if (seq && seq.children.length >= 2) {
      const oid = decodeOid(seq.children[0]!.valueBytes);
      const val = UTF8_DECODER.decode(seq.children[1]!.valueBytes);
      out[OID_NAMES[oid] ?? oid] = val;
    }
  }
  return out;
}

function parseAsn1Time(node: Asn1Node): string {
  const s = UTF8_DECODER.decode(node.valueBytes);
  if (node.tag === 0x17 && s.length >= 12) {
    const yy = Number(s.slice(0, 2));
    const year = yy >= 50 ? 1900 + yy : 2000 + yy;
    return `${year}-${s.slice(2, 4)}-${s.slice(4, 6)}T${s.slice(6, 8)}:${s.slice(8, 10)}:${s.slice(10, 12)}Z`;
  }
  if (node.tag === 0x18 && s.length >= 14) {
    return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T${s.slice(8, 10)}:${s.slice(10, 12)}:${s.slice(12, 14)}Z`;
  }
  return s;
}

export const runX509CertInspector: LocalToolHandler = async (jobId, inputs) => {
  const input = inputs[0];
  if (!input) throw new Error('X.509 Certificate Inspector requires a .pem, .crt, or .der certificate.');
  const rawBytes = getInputBytes(input);
  const rawText = UTF8_DECODER.decode(rawBytes);

  const pemMatch = /-----BEGIN CERTIFICATE-----([\s\S]+?)-----END CERTIFICATE-----/i.exec(rawText);
  const der = pemMatch ? base64ToBytes(pemMatch[1]!) : rawBytes;
  const sha256 = Array.from(new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', toArrayBuffer(der))))
    .map((b) => b.toString(16).padStart(2, '0').toUpperCase())
    .join(':');

  const root = readAsn1(der);
  const tbs = root.children[0];
  if (!tbs || tbs.children.length < 6) {
    throw new Error('Could not parse ASN.1 TBSCertificate sequence. Ensure file is a valid X.509 certificate.');
  }

  let idx = 0;
  let version = 1;
  if (tbs.children[0]!.tag === 0xa0) {
    version = (tbs.children[0]!.children[0]?.valueBytes[0] ?? 0) + 1;
    idx = 1;
  }
  const serialHex = Array.from(tbs.children[idx++]!.valueBytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join(':');
  const sigAlgOid = decodeOid(tbs.children[idx++]!.children[0]?.valueBytes ?? new Uint8Array());
  const issuer = parseDistinguishedName(tbs.children[idx++]!);
  const validity = tbs.children[idx++]!;
  const notBefore = validity.children[0] ? parseAsn1Time(validity.children[0]) : '';
  const notAfter = validity.children[1] ? parseAsn1Time(validity.children[1]) : '';
  const subject = parseDistinguishedName(tbs.children[idx++]!);
  const spkiNode = tbs.children[idx];
  const pubAlgOid = decodeOid(spkiNode?.children[0]?.children[0]?.valueBytes ?? new Uint8Array());

  const report = {
    filename: input.name,
    version: `v${version}`,
    serialNumber: serialHex,
    signatureAlgorithm: OID_NAMES[sigAlgOid] ?? sigAlgOid,
    publicKeyAlgorithm: OID_NAMES[pubAlgOid] ?? pubAlgOid,
    subject,
    issuer,
    validity: { notBefore, notAfter },
    sha256Fingerprint: sha256,
    derBytes: der.byteLength,
  };

  const json = `${JSON.stringify(report, null, 2)}\n`;
  const encoded = UTF8_ENCODER.encode(json);
  return [
    {
      id: `${jobId}-x509`,
      filename: replaceExtension(input.name, 'json'),
      mime: 'application/json',
      bytes: toArrayBuffer(encoded),
      previewKind: 'code',
      previewData: {
        text: json,
        sourceFormat: 'x509',
        targetFormat: 'json',
        mode: 'cert-inspect',
        lineCount: json.split(/\r?\n/).length,
        byteSize: encoded.byteLength,
      },
    },
  ];
};

const BUILTIN_EXTRACTORS: Record<string, RegExp> = {
  emails: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
  urls: /https?:\/\/[^\s"'<>)\]]+/gi,
  ipv4: /\b(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\b/g,
  dates: /\b\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?)?\b/g,
};

export const runRegexIocExtractor: LocalToolHandler = async (jobId, inputs, rawParams) => {
  const input = inputs[0];
  if (!input) throw new Error('Regex, IoC & Text Workbench requires an input file or text.');
  const text = getInputText(input);
  const mode = typeof rawParams.mode === 'string' ? rawParams.mode : 'regex';

  let outText = '';
  let ext = 'json';
  let mime = 'application/json';

  if (mode === 'sort-unique' || mode === 'reverse-lines' || mode === 'case-transform') {
    const lines = text.split(/\r?\n/);
    if (mode === 'sort-unique') {
      const unique = Array.from(new Set(lines.map((l) => l.trim()).filter(Boolean))).sort((a, b) => a.localeCompare(b));
      outText = `${unique.join('\n')}\n`;
    } else if (mode === 'reverse-lines') {
      outText = `${[...lines].reverse().join('\n')}\n`;
    } else {
      const targetCase = rawParams.targetCase;
      outText =
        targetCase === 'upper'
          ? text.toUpperCase()
          : targetCase === 'lower'
            ? text.toLowerCase()
            : targetCase === 'snake'
              ? text.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[\s-]+/g, '_').toLowerCase()
              : text.replace(/\b\w/g, (c) => c.toUpperCase());
    }
    ext = 'txt';
    mime = 'text/plain';
  } else {
    const pattern =
      mode === 'regex'
        ? new RegExp(
            (typeof rawParams.pattern === 'string' && rawParams.pattern) || '\\w+',
            typeof rawParams.flags === 'string' ? rawParams.flags : 'g',
          )
        : BUILTIN_EXTRACTORS[mode] ?? BUILTIN_EXTRACTORS.emails!;
    const matches = Array.from(text.matchAll(pattern.global ? pattern : new RegExp(pattern.source, `${pattern.flags}g`))).map(
      (m) => m[0],
    );
    const unique = rawParams.dedupe !== false ? Array.from(new Set(matches)) : matches;
    outText = `${JSON.stringify({ mode, totalMatches: matches.length, uniqueCount: unique.length, matches: unique }, null, 2)}\n`;
  }

  const encoded = UTF8_ENCODER.encode(outText);
  return [
    {
      id: `${jobId}-regex`,
      filename: replaceExtension(input.name, ext),
      mime,
      bytes: toArrayBuffer(encoded),
      previewKind: 'code',
      previewData: {
        text: outText,
        sourceFormat: input.mime,
        targetFormat: mode,
        mode,
        lineCount: outText.split(/\r?\n/).length,
        byteSize: encoded.byteLength,
      },
    },
  ];
};

export const runSqlCodeFormatter: LocalToolHandler = async (jobId, inputs, rawParams) => {
  const input = inputs[0];
  if (!input) throw new Error('SQL & Code Formatter requires SQL or CSS text input.');
  const raw = getInputText(input);
  const dialect = typeof rawParams.dialect === 'string' ? rawParams.dialect : 'postgresql';
  const mode = rawParams.mode === 'minify-css' || rawParams.mode === 'minify-sql' ? rawParams.mode : 'format-sql';

  let outText: string;
  let ext = 'sql';
  let mime = 'application/sql';

  if (mode === 'minify-css') {
    outText = `${raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ').replace(/\s*([{}:;,])\s*/g, '$1').trim()}\n`;
    ext = 'css';
    mime = 'text/css';
  } else if (mode === 'minify-sql') {
    outText = `${raw.replace(/--.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ').trim()}\n`;
  } else {
    outText = `${formatSql(raw, {
      language: dialect as 'postgresql' | 'mysql' | 'sqlite' | 'duckdb' | 'bigquery' | 'transactsql',
      keywordCase: rawParams.uppercaseKeywords === false ? 'preserve' : 'upper',
    }).trim()}\n`;
  }

  const encoded = UTF8_ENCODER.encode(outText);
  return [
    {
      id: `${jobId}-sql-fmt`,
      filename: replaceExtension(input.name, ext),
      mime,
      bytes: toArrayBuffer(encoded),
      previewKind: 'code',
      previewData: {
        text: outText,
        sourceFormat: ext,
        targetFormat: mode,
        mode,
        lineCount: outText.split(/\r?\n/).length,
        byteSize: encoded.byteLength,
      },
    },
  ];
};

const SENSITIVE_HEADERS = new Set(['authorization', 'cookie', 'set-cookie', 'x-api-key', 'proxy-authorization']);

export const runHarNetworkInspector: LocalToolHandler = async (jobId, inputs, rawParams) => {
  const input = inputs[0];
  if (!input) throw new Error('HAR Network Inspector requires a .har JSON capture file.');
  const parsed = JSON.parse(getInputText(input)) as {
    log?: { entries?: Array<{ startedDateTime?: string; time?: number; request?: { method?: string; url?: string; headers?: Array<{ name: string; value: string }>; cookies?: unknown[] }; response?: { status?: number; bodySize?: number; headers?: Array<{ name: string; value: string }>; cookies?: unknown[] } }> };
  };
  const entries = parsed.log?.entries ?? [];
  const mode = rawParams.mode === 'sanitize-har' ? 'sanitize-har' : 'summary';

  if (mode === 'sanitize-har') {
    const scrubHeaders = (headers?: Array<{ name: string; value: string }>) =>
      headers?.map((h) => (SENSITIVE_HEADERS.has(h.name.toLowerCase()) ? { ...h, value: '[REDACTED]' } : h));
    for (const e of entries) {
      if (e.request) {
        e.request.headers = scrubHeaders(e.request.headers);
        if (e.request.cookies) e.request.cookies = [];
      }
      if (e.response) {
        e.response.headers = scrubHeaders(e.response.headers);
        if (e.response.cookies) e.response.cookies = [];
      }
    }
    const cleanHar = `${JSON.stringify(parsed, null, 2)}\n`;
    const encoded = UTF8_ENCODER.encode(cleanHar);
    return [
      {
        id: `${jobId}-har-clean`,
        filename: `${input.name.replace(/\.har$/i, '')}-sanitized.har`,
        mime: 'application/json',
        bytes: toArrayBuffer(encoded),
        previewKind: 'code',
        previewData: {
          text: cleanHar,
          sourceFormat: 'har',
          targetFormat: 'har',
          mode,
          lineCount: cleanHar.split(/\r?\n/).length,
          byteSize: encoded.byteLength,
        },
      },
    ];
  }

  const statuses: Record<string, number> = {};
  const hosts = new Map<string, number>();
  const rows = entries.map((e, idx) => {
    const status = e.response?.status ?? 0;
    statuses[String(status)] = (statuses[String(status)] ?? 0) + 1;
    let host = 'unknown';
    try {
      host = new URL(e.request?.url ?? 'http://invalid').host;
    } catch {}
    hosts.set(host, (hosts.get(host) ?? 0) + 1);
    return {
      index: idx + 1,
      method: e.request?.method ?? '',
      status,
      durationMs: Math.round(e.time ?? 0),
      url: (e.request?.url ?? '').slice(0, 140),
    };
  });
  const slowest = [...rows].sort((a, b) => b.durationMs - a.durationMs).slice(0, 15);
  const summary = {
    filename: input.name,
    totalRequests: entries.length,
    statusCounts: statuses,
    topHosts: Array.from(hosts.entries()).sort((a, b) => b[1] - a[1]).slice(0, 15),
    slowestRequests: slowest,
  };
  const json = `${JSON.stringify(summary, null, 2)}\n`;
  const encoded = UTF8_ENCODER.encode(json);
  return [
    {
      id: `${jobId}-har-summary`,
      filename: `${input.name.replace(/\.har$/i, '')}-summary.json`,
      mime: 'application/json',
      bytes: toArrayBuffer(encoded),
      previewKind: 'code',
      previewData: {
        text: json,
        sourceFormat: 'har',
        targetFormat: 'json',
        mode,
        lineCount: json.split(/\r?\n/).length,
        byteSize: encoded.byteLength,
      },
    },
  ];
};

function inferJsonSchema(val: unknown): Record<string, unknown> {
  if (val === null) return { type: 'null' };
  if (Array.isArray(val)) {
    return { type: 'array', items: val.length > 0 ? inferJsonSchema(val[0]) : {} };
  }
  if (typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    const properties: Record<string, unknown> = {};
    const required = Object.keys(obj);
    for (const [k, v] of Object.entries(obj)) properties[k] = inferJsonSchema(v);
    return { type: 'object', properties, required };
  }
  return { type: typeof val };
}

function inferTsType(val: unknown, name: string, defs: string[]): string {
  if (val === null) return 'null';
  if (Array.isArray(val)) return `${val.length > 0 ? inferTsType(val[0], `${name}Item`, defs) : 'unknown'}[]`;
  if (typeof val === 'object') {
    const ifaceName = name.replace(/[^A-Za-z0-9]/g, '') || 'RootObject';
    const fields = Object.entries(val as Record<string, unknown>).map(
      ([k, v]) => `  ${/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k)}: ${inferTsType(v, `${ifaceName}_${k}`, defs)};`,
    );
    defs.push(`export interface ${ifaceName} {\n${fields.join('\n')}\n}`);
    return ifaceName;
  }
  return typeof val;
}

function computeIpv4Cidr(cidrSpec: string): Record<string, unknown> {
  const [ipStr, prefixStr] = cidrSpec.trim().split('/');
  const prefix = Math.max(0, Math.min(32, Number(prefixStr ?? 24)));
  const octets = (ipStr ?? '').split('.').map((o) => Number(o));
  if (octets.length !== 4 || octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)) {
    throw new Error(`Invalid IPv4 CIDR "${cidrSpec}". Example: 192.168.1.10/24`);
  }
  const ipNum = ((octets[0]! << 24) | (octets[1]! << 16) | (octets[2]! << 8) | octets[3]!) >>> 0;
  const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
  const network = (ipNum & mask) >>> 0;
  const broadcast = (network | (~mask >>> 0)) >>> 0;
  const toIp = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
  const totalAddresses = 2 ** (32 - prefix);
  return {
    cidr: `${toIp(network)}/${prefix}`,
    netmask: toIp(mask),
    networkAddress: toIp(network),
    broadcastAddress: toIp(broadcast),
    firstUsable: prefix >= 31 ? toIp(network) : toIp((network + 1) >>> 0),
    lastUsable: prefix >= 31 ? toIp(broadcast) : toIp((broadcast - 1) >>> 0),
    usableHosts: prefix >= 31 ? totalAddresses : Math.max(0, totalAddresses - 2),
  };
}

export const runJsonSchemaCodegen: LocalToolHandler = async (jobId, inputs, rawParams) => {
  const mode = typeof rawParams.mode === 'string' ? rawParams.mode : 'infer-ts';
  const rawInput = inputs[0] ? getInputText(inputs[0]!).trim() : '';

  let outText = '';
  let ext = 'json';
  let mime = 'application/json';

  if (mode === 'uuid-batch') {
    const count = Math.max(1, Math.min(100, Number(rawParams.count ?? 10) || 10));
    const list = Array.from({ length: count }, () => globalThis.crypto.randomUUID());
    outText = `${list.join('\n')}\n`;
    ext = 'txt';
    mime = 'text/plain';
  } else if (mode === 'cidr-subnet') {
    const cidr = rawInput || (typeof rawParams.extraArg === 'string' && rawParams.extraArg) || '10.0.42.15/22';
    outText = `${JSON.stringify(computeIpv4Cidr(cidr), null, 2)}\n`;
  } else if (mode === 'timestamp-convert') {
    const target = rawInput || String(Date.now());
    const num = Number(target);
    const d = Number.isFinite(num)
      ? new Date(Math.abs(num) < 1e12 ? num * 1000 : num)
      : new Date(target);
    if (Number.isNaN(d.getTime())) throw new Error(`Invalid timestamp or date "${target}".`);
    outText = `${JSON.stringify({ input: target, iso8601: d.toISOString(), utc: d.toUTCString(), unixSeconds: Math.floor(d.getTime() / 1000), unixMs: d.getTime() }, null, 2)}\n`;
  } else {
    if (!rawInput) throw new Error('JSON Schema & Codegen requires JSON input.');
    const parsed = JSON.parse(rawInput);
    if (mode === 'infer-schema') {
      outText = `${JSON.stringify({ $schema: 'https://json-schema.org/draft/2020-12/schema', ...inferJsonSchema(parsed) }, null, 2)}\n`;
    } else {
      const defs: string[] = [];
      inferTsType(parsed, 'RootPayload', defs);
      outText = `${defs.join('\n\n')}\n`;
      ext = 'ts';
      mime = 'text/plain';
    }
  }

  const encoded = UTF8_ENCODER.encode(outText);
  return [
    {
      id: `${jobId}-codegen`,
      filename: replaceExtension(inputs[0]?.name || 'output', ext),
      mime,
      bytes: toArrayBuffer(encoded),
      previewKind: 'code',
      previewData: {
        text: outText,
        sourceFormat: 'json',
        targetFormat: mode,
        mode,
        lineCount: outText.split(/\r?\n/).length,
        byteSize: encoded.byteLength,
      },
    },
  ];
};
