'use client';

import type { ToolConfig } from '@purna/core';

export type SampleFileKind = 'photo' | 'pdf' | 'csv' | 'json';

export interface SampleDescriptor {
  kind: SampleFileKind;
  label: string;
  shortLabel: string;
  filename: string;
}

export const HERO_SAMPLES: SampleDescriptor[] = [
  {
    kind: 'photo',
    label: 'Sample photo (.png)',
    shortLabel: 'Sample photo',
    filename: 'alpine-sunrise-sample.png',
  },
  {
    kind: 'pdf',
    label: '2-page PDF (.pdf)',
    shortLabel: '2-page PDF',
    filename: 'project-brief-sample.pdf',
  },
  {
    kind: 'csv',
    label: 'Sales table (.csv)',
    shortLabel: 'Sales table',
    filename: 'quarterly-orders-sample.csv',
  },
  {
    kind: 'json',
    label: 'App config (.json)',
    shortLabel: 'App JSON',
    filename: 'workspace-settings-sample.json',
  },
];

function escapePdfText(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

function buildValidTwoPagePdfBytes(): Uint8Array {
  const encoder = new TextEncoder();
  const page1Stream = [
    'BT',
    '/F1 22 Tf',
    '56 736 Td',
    `(${escapePdfText('Purna Universal File Workbench')}) Tj`,
    '/F2 11 Tf',
    '0 -28 Td',
    `(${escapePdfText('Page 1 of 2  |  Sample Executive Summary Document')}) Tj`,
    '0 -32 Td',
    `(${escapePdfText('1. Overview: Files stay private on your device by default using WebAssembly.')}) Tj`,
    '0 -20 Td',
    `(${escapePdfText('2. Capabilities: Convert, merge, split, compress, and inspect 90+ formats.')}) Tj`,
    '0 -20 Td',
    `(${escapePdfText('3. Verification: Header magic-byte inspection detects disguised extensions.')}) Tj`,
    '0 -32 Td',
    `(${escapePdfText('Quarter      Region          Revenue       Growth')}) Tj`,
    '0 -18 Td',
    `(${escapePdfText('Q1 2026      North America   $148,200      +18.4%')}) Tj`,
    '0 -18 Td',
    `(${escapePdfText('Q2 2026      Europe          $119,650      +14.1%')}) Tj`,
    '0 -18 Td',
    `(${escapePdfText('Q3 2026      Asia-Pacific    $164,900      +24.7%')}) Tj`,
    'ET',
  ].join('\n');

  const page2Stream = [
    'BT',
    '/F1 18 Tf',
    '56 736 Td',
    `(${escapePdfText('Appendix & Architecture Notes (Page 2 of 2)')}) Tj`,
    '/F2 11 Tf',
    '0 -28 Td',
    `(${escapePdfText('Try splitting, rotating, watermarking, compressing, or extracting text from this PDF.')}) Tj`,
    '0 -22 Td',
    `(${escapePdfText('All operations run inside isolated browser Web Workers with zero server uploads.')}) Tj`,
    '0 -22 Td',
    `(${escapePdfText('You can also chain the output directly into ZIP archiving or SHA-256 verification.')}) Tj`,
    'ET',
  ].join('\n');

  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> /Contents 7 0 R >>\nendobj\n',
    '4 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> /Contents 8 0 R >>\nendobj\n',
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n',
    '6 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    `7 0 obj\n<< /Length ${encoder.encode(page1Stream).byteLength} >>\nstream\n${page1Stream}\nendstream\nendobj\n`,
    `8 0 obj\n<< /Length ${encoder.encode(page2Stream).byteLength} >>\nstream\n${page2Stream}\nendstream\nendobj\n`,
  ];

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(encoder.encode(pdf).byteLength);
    pdf += obj;
  }
  const xrefOffset = encoder.encode(pdf).byteLength;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i += 1) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return encoder.encode(pdf);
}

async function buildSamplePhotoFile(filename: string): Promise<File> {
  const canvas = document.createElement('canvas');
  canvas.width = 960;
  canvas.height = 600;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D unavailable');
  }

  // Warm dawn gradient sky
  const sky = ctx.createLinearGradient(0, 0, 0, 420);
  sky.addColorStop(0, '#184e47');
  sky.addColorStop(0.45, '#d98c5f');
  sky.addColorStop(1, '#fce6b4');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, 960, 600);

  // Soft sun halo + crisp solar disc
  const halo = ctx.createRadialGradient(660, 175, 20, 660, 175, 190);
  halo.addColorStop(0, 'rgba(255, 249, 214, 0.95)');
  halo.addColorStop(0.4, 'rgba(253, 218, 152, 0.35)');
  halo.addColorStop(1, 'rgba(253, 218, 152, 0)');
  ctx.fillStyle = halo;
  ctx.fillRect(440, 0, 460, 380);

  ctx.beginPath();
  ctx.arc(660, 175, 52, 0, Math.PI * 2);
  ctx.fillStyle = '#fff8dc';
  ctx.fill();

  // Distant ridge
  ctx.beginPath();
  ctx.moveTo(0, 350);
  ctx.lineTo(170, 230);
  ctx.lineTo(340, 310);
  ctx.lineTo(520, 205);
  ctx.lineTo(720, 295);
  ctx.lineTo(860, 225);
  ctx.lineTo(960, 275);
  ctx.lineTo(960, 440);
  ctx.lineTo(0, 440);
  ctx.closePath();
  ctx.fillStyle = '#7e655b';
  ctx.fill();

  // Midground emerald ridge
  ctx.beginPath();
  ctx.moveTo(0, 390);
  ctx.lineTo(130, 315);
  ctx.lineTo(295, 365);
  ctx.lineTo(470, 268);
  ctx.lineTo(655, 355);
  ctx.lineTo(820, 295);
  ctx.lineTo(960, 345);
  ctx.lineTo(960, 460);
  ctx.lineTo(0, 460);
  ctx.closePath();
  ctx.fillStyle = '#2d6659';
  ctx.fill();

  // Calm alpine lake reflection
  const lake = ctx.createLinearGradient(0, 430, 0, 600);
  lake.addColorStop(0, '#184b43');
  lake.addColorStop(0.55, '#103731');
  lake.addColorStop(1, '#09221f');
  ctx.fillStyle = lake;
  ctx.fillRect(0, 430, 960, 170);

  // Shimmering water highlights
  ctx.fillStyle = 'rgba(255, 236, 189, 0.34)';
  for (let i = 0; i < 11; i += 1) {
    const y = 446 + i * 12;
    const w = Math.max(24, 130 - i * 8);
    ctx.fillRect(660 - w / 2 + ((i % 3) - 1) * 8, y, w, 3);
  }

  // Foreground pine silhouette bank
  ctx.beginPath();
  ctx.moveTo(0, 455);
  ctx.quadraticCurveTo(220, 420, 430, 468);
  ctx.quadraticCurveTo(700, 515, 960, 448);
  ctx.lineTo(960, 600);
  ctx.lineTo(0, 600);
  ctx.closePath();
  ctx.fillStyle = '#0a2924';
  ctx.fill();

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Failed to encode sample PNG'))), 'image/png');
  });
  return new File([blob], filename, { type: 'image/png' });
}

export async function createSampleFile(kind: SampleFileKind): Promise<File> {
  const descriptor = HERO_SAMPLES.find((s) => s.kind === kind) ?? HERO_SAMPLES[0]!;
  if (kind === 'photo') {
    return buildSamplePhotoFile(descriptor.filename);
  }
  if (kind === 'pdf') {
    const bytes = buildValidTwoPagePdfBytes();
    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    return new File([buffer], descriptor.filename, { type: 'application/pdf' });
  }
  if (kind === 'csv') {
    const csv = [
      'order_id,order_date,region,product,units,unit_price_usd,status',
      'ORD-1041,2026-01-14,North America,Studio Desk Lamp,12,89.00,Delivered',
      'ORD-1042,2026-01-18,Europe,Acoustic Desk Mat,28,42.50,Delivered',
      'ORD-1043,2026-01-22,Asia-Pacific,Mechanical Keypad,19,129.00,Delivered',
      'ORD-1043,2026-01-22,Asia-Pacific,Mechanical Keypad,19,129.00,Delivered',
      'ORD-1044,2026-02-03,North America,USB-C Dock Pro,9,179.00,Processing',
      'ORD-1045,2026-02-11,Europe,Ergonomic Monitor Arm,15,145.00,Delivered',
      'ORD-1046,2026-02-19,India,Portable SSD 2TB,24,159.00,Delivered',
      'ORD-1047,2026-03-02,North America,Keylight Air Pair,7,210.00,Shipped',
    ].join('\n');
    return new File([csv], descriptor.filename, { type: 'text/csv' });
  }

  const json = JSON.stringify(
    {
      project: 'Purna Universal File Workbench',
      privacyMode: 'local-first',
      engines: ['wasm-vips', 'pdf-lib', 'duckdb-wasm', 'ffmpeg-wasm'],
      exports: {
        defaultImageFormat: 'webp',
        stripMetadata: true,
        quality: 84,
      },
    },
    null,
    2,
  );
  return new File([json], descriptor.filename, { type: 'application/json' });
}

/** Suggest a single-click sample file kind when a tool accepts one of our built-in demo formats. */
export function sampleKindForTool(tool: Pick<ToolConfig, 'acceptedInputs' | 'domain'>): SampleFileKind | null {
  const inputs = tool.acceptedInputs.map((i) => i.toLowerCase().trim());
  const accepts = (mime: string) => {
    const [type] = mime.split('/');
    return inputs.some((p) => p === '*/*' || p === mime || p === `${type}/*`);
  };
  if (tool.domain === 'images' && accepts('image/png')) return 'photo';
  if (tool.domain === 'pdf' && accepts('application/pdf')) return 'pdf';
  if (tool.domain === 'spreadsheets' && accepts('text/csv')) return 'csv';
  if (tool.domain === 'dev-text' && accepts('application/json')) return 'json';
  if (accepts('image/png')) return 'photo';
  if (accepts('application/pdf')) return 'pdf';
  if (accepts('text/csv')) return 'csv';
  if (accepts('application/json')) return 'json';
  return null;
}
