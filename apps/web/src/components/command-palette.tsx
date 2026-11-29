'use client';

import { defaultRegistry } from '@purna/core';
import { Command } from 'cmdk';
import { ArrowRight, Search, X } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { usePipeStore } from '@/lib/pipe-store';

function CommandPaletteDialog({ onClose }: { onClose: () => void }) {
  const [query, setQuery] = useState('');
  const router = useRouter();
  const tools = defaultRegistry.search(query);

  const navigateToTool = (id: string) => {
    onClose();
    router.push(`/tools/${id}`);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center px-4 pt-20 sm:pt-28"
      style={{ backgroundColor: 'rgba(14, 16, 18, 0.45)' }}
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Search tools"
    >
      <div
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
            <Search className="h-4 w-4 shrink-0" style={{ color: 'var(--ink-muted)' }} />
            <Command.Input
              autoFocus
              value={query}
              onValueChange={setQuery}
              placeholder="Jump to a tool or format (docx, redact, pptx, duckdb, jwt, epub)..."
              className="w-full bg-transparent text-sm outline-none placeholder:text-[var(--ink-muted)]"
              style={{ color: 'var(--ink-primary)' }}
            />
            <button
              type="button"
              onClick={onClose}
              className="inline-flex h-8 w-8 items-center justify-center rounded-md transition-colors hover:bg-[var(--bg-muted)]"
              style={{ color: 'var(--ink-muted)' }}
              aria-label="Close search"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <Command.List className="max-h-80 overflow-y-auto p-1.5">
            {tools.length === 0 ? (
              <div className="px-3 py-8 text-center text-sm" style={{ color: 'var(--ink-muted)' }}>
                No matching tools for &ldquo;{query}&rdquo;.
              </div>
            ) : (
              <Command.Group heading="Registered tools">
                {tools.map((tool) => (
                  <Command.Item
                    key={tool.id}
                    value={tool.id}
                    onSelect={() => navigateToTool(tool.id)}
                    className="flex cursor-pointer items-center justify-between gap-3 rounded-md px-3 py-2.5 text-sm transition-colors"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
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
                          {tool.domain}
                        </span>
                      </div>
                      <p className="truncate text-xs" style={{ color: 'var(--ink-muted)' }}>
                        {tool.description}
                      </p>
                    </div>
                    <ArrowRight
                      className="h-4 w-4 shrink-0"
                      style={{ color: 'var(--ink-muted)' }}
                    />
                  </Command.Item>
                ))}
              </Command.Group>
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
