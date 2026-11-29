'use client';

import type { PrivacyStatus } from '@purna/core';
import { Lock, ShieldCheck } from 'lucide-react';

interface PrivacyBadgeProps {
  status: PrivacyStatus;
  compact?: boolean;
}

export function PrivacyBadge({ status, compact = false }: PrivacyBadgeProps) {
  const isLocal = status.mode === 'local';

  return (
    <span
      className="inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium whitespace-nowrap"
      style={{
        backgroundColor: isLocal ? 'var(--status-local-bg)' : 'var(--status-cloud-bg)',
        color: isLocal ? 'var(--status-local-ink)' : 'var(--status-cloud-ink)',
        borderColor: 'var(--border)',
      }}
      data-testid="privacy-status-badge"
    >
      {isLocal ? (
        <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      ) : (
        <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      )}
      <span>{compact && isLocal ? 'Local on device' : status.label}</span>
    </span>
  );
}
