'use client';

import { useEffect } from 'react';
import './globals.css';

export default function GlobalError({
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
    <html lang="en">
      <body
        style={{
          margin: 0,
          minHeight: '100dvh',
          backgroundColor: 'var(--bg-canvas, #f8f8f6)',
          color: 'var(--ink-primary, #141514)',
          fontFamily: 'system-ui, -apple-system, sans-serif',
        }}
      >
        <main className="mx-auto flex min-h-dvh max-w-xl items-center px-4 py-12">
          <section
            role="alert"
            className="w-full space-y-5 rounded-lg border p-6 sm:p-8"
            style={{
              backgroundColor: 'var(--bg-surface, #ffffff)',
              borderColor: 'var(--border, #e3e1da)',
            }}
          >
            <div className="space-y-2">
              <p
                className="font-mono text-[11px] uppercase tracking-wider"
                style={{ color: 'var(--ink-muted, #767570)' }}
              >
                Application recovery
              </p>
              <h1
                className="font-display text-2xl font-semibold"
                style={{ color: 'var(--ink-primary, #141514)' }}
              >
                Purna hit an unexpected error
              </h1>
              <p
                className="text-sm leading-relaxed"
                style={{ color: 'var(--ink-secondary, #4e4e4a)' }}
              >
                Reload the active shell or return to the workbench home page.
              </p>
              {error.digest && (
                <p
                  className="pt-1 font-mono text-xs"
                  style={{ color: 'var(--ink-muted, #767570)' }}
                >
                  Reference: {error.digest}
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={reset}
                className="inline-flex min-h-[44px] items-center rounded-md px-4 text-sm font-medium"
                style={{
                  backgroundColor: 'var(--accent, #0f766e)',
                  color: 'var(--accent-ink, #ffffff)',
                }}
              >
                Try again
              </button>
              {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
              <a
                href="/"
                className="inline-flex min-h-[44px] items-center rounded-md border px-4 text-sm font-medium"
                style={{
                  backgroundColor: 'var(--bg-canvas, #f8f8f6)',
                  borderColor: 'var(--border, #e3e1da)',
                  color: 'var(--ink-primary, #141514)',
                }}
              >
                Return to workbench
              </a>
            </div>
          </section>
        </main>
      </body>
    </html>
  );
}
