'use client';

import type { PrivacyStatus } from '@purna/core';
import { AlertTriangle, Cloud, ShieldCheck } from 'lucide-react';

interface PrivacyBadgeProps {
  status: PrivacyStatus;
  compact?: boolean;
}

export function PrivacyBadge({ status, compact = false }: PrivacyBadgeProps) {
  const isLocal = status.mode === 'local';
  const isPaused = !isLocal && status.label.toLowerCase().includes('paused');
  const displayLabel = compact
    ? isLocal
      ? 'On device'
      : isPaused
        ? 'Needs cloud'
        : 'Cloud · 60m delete'
    : status.label;

  return (
    <span
      className="inline-flex max-w-full items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium"
      style={{
        backgroundColor: isLocal ? 'var(--status-local-bg)' : 'var(--status-cloud-bg)',
        color: isLocal ? 'var(--status-local-ink)' : 'var(--status-cloud-ink)',
        borderColor: 'var(--border)',
      }}
      data-testid="privacy-status-badge"
    >
      {isLocal ? (
        <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      ) : isPaused ? (
        <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      ) : (
        <Cloud className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      )}
      <span>{displayLabel}</span>
    </span>
  );
}
