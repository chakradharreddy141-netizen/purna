'use client';

import { AlertTriangle, Home, RotateCcw } from 'lucide-react';
import Link from 'next/link';
import { useEffect } from 'react';

export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <div className="mx-auto max-w-xl py-12">
      <section
        role="alert"
        className="space-y-5 rounded-lg border p-6 sm:p-8"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border)',
          boxShadow: 'var(--shadow-subtle)',
        }}
      >
        <div className="flex items-start gap-3.5">
          <div
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md border"
            style={{
              backgroundColor: 'var(--status-danger-bg)',
              borderColor: 'var(--border)',
              color: 'var(--status-danger-ink)',
            }}
          >
            <AlertTriangle className="h-5 w-5" aria-hidden="true" />
          </div>
          <div className="space-y-1.5">
            <p
              className="font-mono text-[11px] uppercase tracking-wider"
              style={{ color: 'var(--ink-muted)' }}
            >
              Workspace error
            </p>
            <h1 className="font-display text-2xl font-semibold" style={{ color: 'var(--ink-primary)' }}>
              Something interrupted this view
            </h1>
            <p className="text-sm leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
              Your staged files stay local to your browser. You can retry rendering this view or
              return to the workbench.
            </p>
            {error.digest && (
              <p className="pt-1 font-mono text-xs" style={{ color: 'var(--ink-muted)' }}>
                Reference: {error.digest}
              </p>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-1">
          <button
            type="button"
            onClick={reset}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-md px-4 text-sm font-medium transition-opacity hover:opacity-90"
            style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-ink)' }}
          >
            <RotateCcw className="h-4 w-4" aria-hidden="true" />
            <span>Try again</span>
          </button>
          <Link
            href="/"
            className="inline-flex min-h-[44px] items-center gap-2 rounded-md border px-4 text-sm font-medium transition-colors hover:bg-[var(--bg-muted)]"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border)',
              color: 'var(--ink-primary)',
            }}
          >
            <Home className="h-4 w-4" aria-hidden="true" />
            <span>Return to workbench</span>
          </Link>
        </div>
      </section>
    </div>
  );
}
