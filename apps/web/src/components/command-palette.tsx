'use client';

import { defaultRegistry, type ToolConfig } from '@purna/core';
import { Command } from 'cmdk';
import { ArrowRight, Clock, Search, X } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { usePipeStore } from '@/lib/pipe-store';
import { formatDomainLabel } from '@/lib/ui-a11y';

function CommandPaletteDialog({ onClose }: { onClose: () => void }) {
  const [query, setQuery] = useState('');
  const router = useRouter();
  const { recentToolIds, recordRecentTool } = usePipeStore();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const tools = defaultRegistry.search(query);
  const recentTools = useMemo(
    () =>
      recentToolIds
        .map((id) => defaultRegistry.getById(id))
        .filter((tool): tool is ToolConfig => Boolean(tool)),
    [recentToolIds],
  );

  useEffect(() => {
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    return () => {
      const prev = previousFocusRef.current;
      if (prev && typeof prev.focus === 'function' && prev.isConnected) {
        prev.focus();
      }
    };
  }, []);

  const handleDialogKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key !== 'Tab' || !dialogRef.current) return;

    const focusables = Array.from(
      dialogRef.current.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    ).filter((el) => el.offsetParent !== null || el === document.activeElement);

    if (focusables.length === 0) return;
    const first = focusables[0]!;
    const last = focusables[focusables.length - 1]!;
    const active = document.activeElement;

    if (event.shiftKey) {
      if (active === first || !dialogRef.current.contains(active)) {
        event.preventDefault();
        last.focus();
      }
    } else if (active === last || !dialogRef.current.contains(active)) {
      event.preventDefault();
      first.focus();
    }
  };

  const navigateToTool = (id: string) => {
    recordRecentTool(id);
    onClose();
    router.push(`/tools/${id}`);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center px-4 pt-20 sm:pt-28"
      style={{ backgroundColor: 'rgba(14, 16, 18, 0.45)' }}
      onClick={onClose}
      onKeyDown={handleDialogKeyDown}
      role="dialog"
      aria-modal="true"
      aria-label="Search tools"
    >
      <div
        ref={dialogRef}
        className="w-full max-w-xl overflow-hidden rounded-lg border"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-strong)',
          boxShadow: 'var(--shadow-panel)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <Command shouldFilter={false}>
          <div
            className="flex items-center gap-2.5 border-b px-3.5 py-2.5"
            style={{ borderColor: 'var(--border)' }}
          >
            <Search className="h-4 w-4 shrink-0" style={{ color: 'var(--ink-muted)' }} aria-hidden="true" />
            <Command.Input
              autoFocus
              value={query}
              onValueChange={setQuery}
              placeholder="Search tools or file types (PDF, Word, Excel, JPG, MP4)..."
              className="w-full bg-transparent text-sm outline-none placeholder:text-[var(--ink-muted)]"
              style={{ color: 'var(--ink-primary)' }}
            />
            <button
              type="button"
              onClick={onClose}
              className="inline-flex h-10 w-10 items-center justify-center rounded-md transition-colors hover:bg-[var(--bg-muted)] sm:h-9 sm:w-9"
              style={{ color: 'var(--ink-muted)' }}
              aria-label="Close search"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>

          <Command.List className="max-h-80 overflow-y-auto p-1.5">
            {tools.length === 0 ? (
              <div className="px-3 py-8 text-center text-sm" style={{ color: 'var(--ink-muted)' }}>
                No matching tools for &ldquo;{query}&rdquo;.
              </div>
            ) : (
              <>
                {query.trim().length === 0 && recentTools.length > 0 && (
                  <Command.Group heading="Recently used">
                    {recentTools.map((tool) => (
                      <Command.Item
                        key={`recent-${tool.id}`}
                        value={`recent:${tool.id}`}
                        onSelect={() => navigateToTool(tool.id)}
                        className="flex cursor-pointer items-center justify-between gap-3 rounded-md px-3 py-2.5 text-sm transition-colors"
                      >
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <Clock className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--accent)' }} aria-hidden="true" />
                            <span className="font-medium" style={{ color: 'var(--ink-primary)' }}>
                              {tool.name}
                            </span>
                            <span
                              className="rounded px-1.5 py-0.5 font-mono text-[11px]"
                              style={{
                                backgroundColor: 'var(--bg-muted)',
                                color: 'var(--ink-secondary)',
                              }}
                            >
                              {formatDomainLabel(tool.domain)}
                            </span>
                          </div>
                          <p className="truncate text-xs" style={{ color: 'var(--ink-muted)' }}>
                            {tool.description}
                          </p>
                        </div>
                        <ArrowRight
                          className="h-4 w-4 shrink-0"
                          style={{ color: 'var(--ink-muted)' }}
                          aria-hidden="true"
                        />
                      </Command.Item>
                    ))}
                  </Command.Group>
                )}

                <Command.Group heading="All tools">
                  {tools.map((tool) => (
                    <Command.Item
                      key={tool.id}
                      value={tool.id}
                      onSelect={() => navigateToTool(tool.id)}
                      className="flex cursor-pointer items-center justify-between gap-3 rounded-md px-3 py-2.5 text-sm transition-colors"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium" style={{ color: 'var(--ink-primary)' }}>
                            {tool.name}
                          </span>
                          <span
                            className="rounded px-1.5 py-0.5 font-mono text-[11px]"
                            style={{
                              backgroundColor: 'var(--bg-muted)',
                              color: 'var(--ink-secondary)',
                            }}
                          >
                            {formatDomainLabel(tool.domain)}
                          </span>
                        </div>
                        <p className="truncate text-xs" style={{ color: 'var(--ink-muted)' }}>
                          {tool.description}
                        </p>
                      </div>
                      <ArrowRight
                        className="h-4 w-4 shrink-0"
                        style={{ color: 'var(--ink-muted)' }}
                        aria-hidden="true"
                      />
                    </Command.Item>
                  ))}
                </Command.Group>
              </>
            )}
          </Command.List>

          <div
            className="flex items-center justify-between border-t px-3.5 py-2 text-[11px]"
            style={{
              borderColor: 'var(--border)',
              backgroundColor: 'var(--bg-muted)',
              color: 'var(--ink-muted)',
            }}
          >
            <span>Enter to open tool</span>
            <span className="font-mono">Esc to close</span>
          </div>
        </Command>
      </div>
    </div>
  );
}

export function CommandPalette() {
  const { commandOpen, setCommandOpen } = usePipeStore();
  if (!commandOpen) return null;
  return <CommandPaletteDialog onClose={() => setCommandOpen(false)} />;
}
