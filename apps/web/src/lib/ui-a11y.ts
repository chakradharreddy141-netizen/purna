'use client';

import { formatMimeLabel, type ToolDomain } from '@purna/core';
import { useCallback, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';

const DOMAIN_LABELS: Record<ToolDomain, string> = {
  pdf: 'PDF',
  docs: 'Documents',
  spreadsheets: 'Spreadsheets',
  images: 'Images',
  audio: 'Audio',
  video: 'Video',
  archives: 'Archives',
  ebooks: 'E-Books',
  fonts: 'Fonts',
  'dev-text': 'Text & Data',
  ai: 'Text & OCR',
};

/** Map internal domain slugs to plain user-facing labels. */
export function formatDomainLabel(domain: ToolDomain): string {
  return DOMAIN_LABELS[domain] ?? domain;
}

const EXTRA_MIME_CHIPS: Record<string, string> = {
  '*/*': 'Any file',
  'application/gzip': 'GZ',
  'application/har+json': 'HAR',
  'application/octet-stream': 'BIN',
  'application/postscript': 'PS',
  'application/sql': 'SQL',
  'application/vnd.rar': 'RAR',
  'application/x-cbz': 'CBZ',
  'application/x-pem-file': 'PEM',
  'application/zlib': 'ZLIB',
  'image/heic': 'HEIC',
  'image/heif': 'HEIF',
  'image/tiff': 'TIFF',
  'image/vnd.adobe.photoshop': 'PSD',
  'message/rfc822': 'EML',
  'text/calendar': 'ICS',
  'text/css': 'CSS',
  'text/x-patch': 'PATCH',
  'text/xml': 'XML',
};

/** Format a MIME pattern into a concise human-readable format token such as PDF or DOCX. */
export function formatMimeChip(mime: string): string {
  const normalized = mime.toLowerCase().trim();
  if (EXTRA_MIME_CHIPS[normalized]) {
    return EXTRA_MIME_CHIPS[normalized]!;
  }
  const friendly = formatMimeLabel(normalized);
  const extMatch = friendly.match(/\(\.([^)]+)\)/);
  if (extMatch?.[1]) {
    return extMatch[1].toUpperCase();
  }
  const slashIdx = normalized.indexOf('/');
  const subtype = slashIdx >= 0 ? normalized.slice(slashIdx + 1) : normalized;
  return subtype.replace(/^(x-|vnd\.)/, '').replace(/\+.*/, '').toUpperCase();
}

/** Handle WAI-ARIA Left/Right/Home/End keyboard navigation within a role="tablist" container. */
export function handleTabListKeyDown(event: KeyboardEvent<HTMLElement>): void {
  const key = event.key;
  if (key !== 'ArrowRight' && key !== 'ArrowLeft' && key !== 'Home' && key !== 'End') {
    return;
  }

  const tabs = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]:not([disabled])'),
  );
  if (tabs.length === 0) return;

  const currentIdx = tabs.findIndex((tab) => tab === document.activeElement);
  let nextIdx = 0;

  if (key === 'Home') {
    nextIdx = 0;
  } else if (key === 'End') {
    nextIdx = tabs.length - 1;
  } else if (key === 'ArrowRight') {
    nextIdx = currentIdx >= 0 ? (currentIdx + 1) % tabs.length : 0;
  } else {
    nextIdx = currentIdx >= 0 ? (currentIdx - 1 + tabs.length) % tabs.length : tabs.length - 1;
  }

  const nextTab = tabs[nextIdx];
  if (!nextTab) return;
  event.preventDefault();
  nextTab.focus();
  nextTab.click();
}

/** Track nested dragenter/dragleave transitions without flickering over child elements. */
export function useDropZoneDrag(onFilesDropped: (files: FileList | null) => void) {
  const [dragging, setDragging] = useState(false);
  const dragDepthRef = useRef(0);

  const onDragEnter = useCallback((event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    dragDepthRef.current += 1;
    setDragging(true);
  }, []);

  const onDragOver = useCallback((event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    if (!dragging) setDragging(true);
  }, [dragging]);

  const onDragLeave = useCallback((event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setDragging(false);
    }
  }, []);

  const onDrop = useCallback(
    (event: DragEvent<HTMLElement>) => {
      event.preventDefault();
      dragDepthRef.current = 0;
      setDragging(false);
      onFilesDropped(event.dataTransfer.files);
    },
    [onFilesDropped],
  );

  return { dragging, onDragEnter, onDragOver, onDragLeave, onDrop };
}
