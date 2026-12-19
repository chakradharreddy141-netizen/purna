'use client';

import {
  Archive,
  AudioLines,
  BookOpen,
  Code2,
  FileSpreadsheet,
  FileText,
  Film,
  Image as ImageIcon,
  Type,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { renderPdfThumbnails } from '@/lib/pdf-thumbnails';
import type { StagedInputItem } from '@/lib/pipe-store';

interface FilePreviewThumbProps {
  item: StagedInputItem;
  size?: 'sm' | 'md';
  onMetaResolved?: (meta: string) => void;
}

export function FilePreviewThumb({
  item,
  size = 'md',
  onMetaResolved,
}: FilePreviewThumbProps) {
  const mime = item.detected.mime.toLowerCase();
  const isImage = mime.startsWith('image/') && Boolean(item.bytes);
  const isPdf = mime === 'application/pdf' && Boolean(item.bytes);

  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [pdfThumb, setPdfThumb] = useState<string | null>(null);

  useEffect(() => {
    if (!isImage || !item.bytes) return;
    let cancelled = false;
    const url = URL.createObjectURL(new Blob([new Uint8Array(item.bytes)], { type: mime }));
    queueMicrotask(() => {
      if (!cancelled) setImageUrl(url);
    });
    return () => {
      cancelled = true;
      URL.revokeObjectURL(url);
    };
  }, [isImage, item.bytes, mime]);

  useEffect(() => {
    if (!isPdf || !item.bytes) return;
    let cancelled = false;
    void renderPdfThumbnails(item.bytes, { maxPages: 1, scale: 0.24 })
      .then((bundle) => {
        if (cancelled) return;
        const firstPage = bundle.pages[0]?.dataUrl;
        if (firstPage) setPdfThumb(firstPage);
        onMetaResolved?.(`${bundle.pageCount} ${bundle.pageCount === 1 ? 'page' : 'pages'}`);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isPdf, item.bytes, onMetaResolved]);

  const Icon = useMemo(() => {
    if (mime.startsWith('image/')) return ImageIcon;
    if (mime === 'application/pdf') return FileText;
    if (mime.startsWith('audio/')) return AudioLines;
    if (mime.startsWith('video/')) return Film;
    if (mime.includes('spreadsheet') || mime === 'text/csv' || mime.includes('parquet')) {
      return FileSpreadsheet;
    }
    if (mime.includes('zip') || mime.includes('tar') || mime.includes('gzip') || mime.includes('7z') || mime.includes('rar')) {
      return Archive;
    }
    if (mime.includes('epub') || mime.includes('mobi') || mime.includes('cbz')) {
      return BookOpen;
    }
    if (mime.includes('font')) return Type;
    if (mime.includes('json') || mime.includes('yaml') || mime.includes('xml') || mime.startsWith('text/')) {
      return Code2;
    }
    return FileText;
  }, [mime]);

  const boxClass = size === 'sm' ? 'h-10 w-10 rounded-lg' : 'h-12 w-12 rounded-xl';

  if (isImage && imageUrl) {
    return (
      <div
        className={`purna-checkerboard relative ${boxClass} shrink-0 overflow-hidden border`}
        style={{ borderColor: 'var(--border)' }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={imageUrl}
          alt=""
          onLoad={(e) => {
            const img = e.currentTarget;
            if (img.naturalWidth > 0 && img.naturalHeight > 0) {
              onMetaResolved?.(`${img.naturalWidth} × ${img.naturalHeight}`);
            }
          }}
          className="h-full w-full object-cover"
        />
      </div>
    );
  }

  if (isPdf && pdfThumb) {
    return (
      <div
        className={`relative ${boxClass} shrink-0 overflow-hidden border bg-white`}
        style={{ borderColor: 'var(--border)' }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={pdfThumb} alt="" className="h-full w-full object-cover object-top" />
      </div>
    );
  }

  return (
    <div
      className={`inline-flex ${boxClass} shrink-0 items-center justify-center border`}
      style={{
        backgroundColor: 'var(--accent-soft)',
        borderColor: 'var(--border)',
        color: 'var(--accent)',
      }}
      aria-hidden="true"
    >
      <Icon className={size === 'sm' ? 'h-4 w-4' : 'h-5 w-5'} />
    </div>
  );
}
