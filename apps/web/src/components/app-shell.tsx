'use client';
import { useLocalOnly, setLocalOnly } from '@/lib/processing-mode';

import { GitMerge, Moon, Search, Sun } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { usePipeStore } from '@/lib/pipe-store';

export function AppShell({ children }: { children: ReactNode }) {
  const localOnly = useLocalOnly();
  const { theme, toggleTheme, setCommandOpen } = usePipeStore();

  return (
    <div className="min-h-dvh flex flex-col">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-md focus:px-3 focus:py-2 focus:text-xs focus:font-medium"
        style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-ink)' }}
      >
        Skip to main content
      </a>
      <header
        className="sticky top-0 z-30 border-b backdrop-blur-sm"
        style={{
          backgroundColor: 'color-mix(in srgb, var(--bg-canvas) 92%, transparent)',
          borderColor: 'var(--border)',
        }}
      >
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-2.5 px-4 sm:gap-3 sm:px-6">
          <Link
            href="/"
            className="inline-flex min-h-[40px] shrink-0 items-center gap-2 whitespace-nowrap rounded-md py-1 sm:min-h-[36px]"
          >
            <svg
              width="24"
              height="24"
              viewBox="0 0 512 512"
              fill="none"
              aria-hidden="true"
              className="shrink-0"
            >
              <rect width="512" height="512" rx="96" fill="var(--accent)" />
              <circle cx="256" cy="256" r="136" stroke="var(--accent-ink)" strokeWidth="32" />
              <circle cx="256" cy="256" r="52" stroke="var(--accent-ink)" strokeWidth="26" />
              <line
                x1="256"
                y1="84"
                x2="256"
                y2="148"
                stroke="var(--accent-ink)"
                strokeWidth="28"
                strokeLinecap="round"
              />
              <line
                x1="256"
                y1="364"
                x2="256"
                y2="428"
                stroke="var(--accent-ink)"
                strokeWidth="28"
                strokeLinecap="round"
              />
            </svg>
            <span
              className="font-display text-base font-semibold tracking-tight"
              style={{ color: 'var(--ink-primary)' }}
            >
              Purna
            </span>
            <span
              className="hidden text-xs sm:inline"
              style={{ color: 'var(--ink-muted)' }}
            >
              पूर्ण
            </span>
          </Link>

          <div className="flex min-w-0 flex-1 items-center justify-end gap-2">
            <Link
              href="/workflows"
              className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-md border px-3 text-xs font-medium whitespace-nowrap transition-colors hover:border-[var(--border-strong)] sm:h-9"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border)',
                color: 'var(--ink-primary)',
              }}
            >
              <GitMerge className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
              <span>Workflows</span>
            </Link>

            <button
              type="button"
              onClick={() => setCommandOpen(true)}
              className="inline-flex h-10 min-w-0 flex-1 items-center justify-between gap-2 rounded-md border px-3 text-xs transition-colors hover:border-[var(--border-strong)] whitespace-nowrap sm:h-9 sm:flex-none sm:w-56"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border)',
                color: 'var(--ink-secondary)',
              }}
              aria-label="Open command palette"
            >
              <span className="inline-flex min-w-0 items-center gap-1.5">
                <Search className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="max-[370px]:hidden sm:hidden">Search</span>
                <span className="hidden truncate sm:inline">Search tools...</span>
              </span>
              <kbd
                className="hidden sm:inline-block rounded border px-1.5 py-0.5 font-mono text-[10px]"
                style={{
                  backgroundColor: 'var(--bg-muted)',
                  borderColor: 'var(--border)',
                  color: 'var(--ink-muted)',
                }}
              >
                ⌘K
              </kbd>
            </button>

            <button
              type="button"
              onClick={toggleTheme}
              className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md border transition-colors hover:border-[var(--border-strong)] sm:h-9 sm:w-9"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border)',
                color: 'var(--ink-secondary)',
              }}
              aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            >
              {theme === 'dark' ? (
                <Sun className="h-4 w-4" />
              ) : (
                <Moon className="h-4 w-4" />
              )}
            </button>
          </div>
        </div>
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 pb-2 text-xs sm:px-6">
          <span role="status" style={{ color: 'var(--ink-muted)' }}>
            {localOnly ? 'New conversions stay on this device.' : 'Cloud tools can upload files for processing.'}
          </span>
          <label className="flex min-h-8 shrink-0 cursor-pointer items-center gap-2 font-medium">
            <input type="checkbox" checked={localOnly} onChange={e => setLocalOnly(e.target.checked)} />
            Local only
          </label>
        </div>
      </header>

      <main id="main-content" tabIndex={-1} className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:px-6 sm:py-10">
        {children}
      </main>

      <footer
        className="border-t"
        style={{ borderColor: 'var(--border)' }}
      >
        <div
          className="mx-auto flex max-w-6xl flex-col gap-1 px-4 py-4 text-xs sm:flex-row sm:items-center sm:justify-between sm:px-6"
          style={{ color: 'var(--ink-muted)' }}
        >
          <span>Purna · Private file workspace</span>
          <span className="font-mono">On-device tools · Offline ready</span>
        </div>
      </footer>
    </div>
  );
}
