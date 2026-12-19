'use client';
import { setLocalOnly, useLocalOnly } from '@/lib/processing-mode';

import { Cloud, GitMerge, Moon, Search, ShieldCheck, Sun } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { usePipeStore } from '@/lib/pipe-store';

export function AppShell({ children }: { children: ReactNode }) {
  const localOnly = useLocalOnly();
  const pathname = usePathname();
  const { theme, toggleTheme, setCommandOpen } = usePipeStore();
  const [shortcutLabel, setShortcutLabel] = useState('⌘K');

  useEffect(() => {
    if (typeof navigator !== 'undefined' && !/Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent)) {
      queueMicrotask(() => setShortcutLabel('Ctrl K'));
    }
  }, []);

  const onWorkflows = pathname?.startsWith('/workflows');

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
        className="sticky top-0 z-30 border-b backdrop-blur-md"
        style={{
          backgroundColor: 'color-mix(in srgb, var(--bg-canvas) 88%, transparent)',
          borderColor: 'var(--border)',
        }}
      >
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-2 px-4 sm:gap-3 sm:px-6">
          <Link
            href="/"
            className="inline-flex min-h-[40px] shrink-0 items-center gap-2.5 whitespace-nowrap rounded-lg py-1 sm:min-h-[36px]"
          >
            <svg
              width="26"
              height="26"
              viewBox="0 0 512 512"
              fill="none"
              aria-hidden="true"
              className="shrink-0 rounded-md"
            >
              <rect width="512" height="512" rx="112" fill="var(--accent)" />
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
              className="font-display text-lg font-bold tracking-tight"
              style={{ color: 'var(--ink-primary)' }}
            >
              Purna
            </span>
            <span
              className="hidden rounded-full border px-2 py-0.5 text-[11px] font-medium md:inline-block"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border)',
                color: 'var(--ink-secondary)',
              }}
            >
              Private file studio
            </span>
          </Link>

          <div className="flex min-w-0 flex-1 items-center justify-end gap-1.5 sm:gap-2">
            <label
              title={
                localOnly
                  ? 'Local only is on: files never leave this device'
                  : 'Cloud tools can upload files when needed (auto-deleted in 60 min)'
              }
              className="relative inline-flex h-10 shrink-0 cursor-pointer select-none items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-[var(--accent)] sm:h-9 sm:px-3"
              style={{
                backgroundColor: localOnly ? 'var(--status-local-bg)' : 'var(--status-cloud-bg)',
                borderColor: localOnly ? 'color-mix(in srgb, var(--accent) 32%, var(--border))' : 'var(--border)',
                color: localOnly ? 'var(--status-local-ink)' : 'var(--status-cloud-ink)',
              }}
            >
              <input
                type="checkbox"
                checked={localOnly}
                aria-label="Local only mode"
                onChange={(e) => setLocalOnly(e.target.checked)}
                className="absolute inset-0 z-10 h-full w-full cursor-pointer opacity-0"
              />
              {localOnly ? (
                <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              ) : (
                <Cloud className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              )}
              <span className="max-[380px]:hidden">{localOnly ? 'Local only' : 'Cloud allowed'}</span>
              <span
                aria-hidden="true"
                className="relative inline-flex h-4 w-7 shrink-0 items-center rounded-full p-0.5 transition-colors"
                style={{
                  backgroundColor: localOnly ? 'var(--accent)' : 'var(--border-strong)',
                }}
              >
                <span
                  className={`h-3 w-3 rounded-full bg-white shadow-xs transition-transform ${
                    localOnly ? 'translate-x-3' : 'translate-x-0'
                  }`}
                />
              </span>
            </label>

            <Link
              href="/workflows"
              aria-current={onWorkflows ? 'page' : undefined}
              className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs font-medium whitespace-nowrap transition-colors hover:border-[var(--accent)] sm:h-9"
              style={{
                backgroundColor: onWorkflows ? 'var(--accent-soft)' : 'var(--bg-surface)',
                borderColor: onWorkflows ? 'var(--accent)' : 'var(--border)',
                color: 'var(--ink-primary)',
              }}
            >
              <GitMerge className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
              <span className="max-[430px]:hidden">Workflows</span>
            </Link>

            <button
              type="button"
              onClick={() => setCommandOpen(true)}
              className="inline-flex h-10 min-w-0 items-center justify-between gap-2 rounded-full border px-3 text-xs transition-colors hover:border-[var(--accent)] whitespace-nowrap sm:h-9 sm:w-56"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border)',
                color: 'var(--ink-secondary)',
              }}
              aria-label="Open command palette"
            >
              <span className="inline-flex min-w-0 items-center gap-1.5">
                <Search className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="hidden truncate sm:inline">Quick find...</span>
              </span>
              <kbd
                className="hidden rounded-full border px-2 py-0.5 font-mono text-[11px] sm:inline-block"
                style={{
                  backgroundColor: 'var(--bg-muted)',
                  borderColor: 'var(--border)',
                  color: 'var(--ink-muted)',
                }}
              >
                {shortcutLabel}
              </kbd>
            </button>

            <button
              type="button"
              onClick={toggleTheme}
              className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border transition-colors hover:border-[var(--accent)] sm:h-9 sm:w-9"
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
        <span className="sr-only" role="status">
          {localOnly ? 'Local processing enabled' : 'Cloud tools can upload files for processing.'}
        </span>
      </header>

      <main id="main-content" tabIndex={-1} className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:px-6 sm:py-9">
        {children}
      </main>

      <footer
        className="border-t"
        style={{ borderColor: 'var(--border)' }}
      >
        <div
          className="mx-auto flex max-w-6xl flex-col gap-1.5 px-4 py-5 text-xs sm:flex-row sm:items-center sm:justify-between sm:px-6"
          style={{ color: 'var(--ink-muted)' }}
        >
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium" style={{ color: 'var(--ink-secondary)' }}>
              Purna
            </span>
            <span>·</span>
            <span>Universal private file studio — 90 tools across 11 formats</span>
          </div>
          <span className="font-mono">On-device by default · Works offline</span>
        </div>
      </footer>
    </div>
  );
}
