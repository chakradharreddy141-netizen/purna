'use client';

import { defaultRegistry, type ToolConfig } from '@purna/core';
import { Command } from 'cmdk';
import {
  ArrowRight,
  Clock,
  Cloud,
  GitMerge,
  Moon,
  Search,
  ShieldCheck,
  Sparkles,
  Sun,
  X,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { supportsBrowserFallbackInLocalMode } from '@/lib/cloud-fallback';
import { usePipeStore } from '@/lib/pipe-store';
import { setLocalOnly, useLocalOnly } from '@/lib/processing-mode';
import { formatDomainLabel } from '@/lib/ui-a11y';

function CommandPaletteDialog({ onClose }: { onClose: () => void }) {
  const [query, setQuery] = useState('');
  const router = useRouter();
  const localOnly = useLocalOnly();
  const {
    recentToolIds,
    recordRecentTool,
    activeHomeFiles,
    stageForTool,
    theme,
    toggleTheme,
  } = usePipeStore();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  const tools = defaultRegistry.search(query);

  const compatibleForLoadedFiles = useMemo(() => {
    if (activeHomeFiles.length === 0) return [];
    const compatible = defaultRegistry.findCompatibleForMimes(
      activeHomeFiles.map((f) => f.detected.mime),
    );
    if (!query.trim()) return compatible.slice(0, 6);
    const allowed = new Set(tools.map((t) => t.id));
    return compatible.filter((t) => allowed.has(t.id)).slice(0, 6);
  }, [activeHomeFiles, query, tools]);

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
    if (activeHomeFiles.length > 0) {
      const target = defaultRegistry.getById(id);
      if (target && activeHomeFiles.length <= target.inputSlots.max) {
        stageForTool(id, activeHomeFiles);
      }
    }
    onClose();
    router.push(`/tools/${id}`);
  };

  const renderToolRow = (tool: ToolConfig, keyPrefix = '') => {
    const needsCloud =
      tool.engineTarget === 'cloud-queue' && !supportsBrowserFallbackInLocalMode(tool.id);
    return (
      <Command.Item
        key={`${keyPrefix}${tool.id}`}
        value={`${keyPrefix}${tool.id}`}
        onSelect={() => navigateToTool(tool.id)}
        className="flex cursor-pointer items-center justify-between gap-3 rounded-lg px-3 py-2.5 text-sm transition-colors"
      >
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            {keyPrefix === 'recent:' && (
              <Clock className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--accent)' }} aria-hidden="true" />
            )}
            {keyPrefix === 'compat:' && (
              <Sparkles className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--accent)' }} aria-hidden="true" />
            )}
            <span className="font-medium" style={{ color: 'var(--ink-primary)' }}>
              {tool.name}
            </span>
            <span
              className="rounded-md px-1.5 py-0.5 text-xs"
              style={{
                backgroundColor: 'var(--bg-muted)',
                color: 'var(--ink-secondary)',
              }}
            >
              {formatDomainLabel(tool.domain)}
            </span>
            {needsCloud && (
              <span
                className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium"
                style={{
                  backgroundColor: 'var(--status-cloud-bg)',
                  color: 'var(--status-cloud-ink)',
                }}
              >
                <Cloud className="h-3 w-3" aria-hidden="true" />
                {localOnly ? 'Needs cloud' : 'Cloud'}
              </span>
            )}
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
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center px-4 pt-16 backdrop-blur-xs sm:pt-24"
      style={{ backgroundColor: 'rgba(14, 16, 18, 0.5)' }}
      onClick={onClose}
      onKeyDown={handleDialogKeyDown}
      role="dialog"
      aria-modal="true"
      aria-label="Search tools"
    >
      <div
        ref={dialogRef}
        className="purna-scale-in w-full max-w-xl overflow-hidden rounded-2xl border"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-strong)',
          boxShadow: 'var(--shadow-panel)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <Command shouldFilter={false}>
          <div
            className="flex items-center gap-2.5 border-b px-4 py-3"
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
              className="inline-flex h-9 w-9 items-center justify-center rounded-lg transition-colors hover:bg-[var(--bg-muted)]"
              style={{ color: 'var(--ink-muted)' }}
              aria-label="Close search"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>

          <Command.List className="max-h-96 overflow-y-auto p-2">
            {tools.length === 0 ? (
              <div className="px-3 py-8 text-center text-sm" style={{ color: 'var(--ink-muted)' }}>
                No matching tools for &ldquo;{query}&rdquo;.
              </div>
            ) : (
              <>
                {compatibleForLoadedFiles.length > 0 && (
                  <Command.Group
                    heading={`Best for your ${activeHomeFiles.length} loaded ${
                      activeHomeFiles.length === 1 ? 'file' : 'files'
                    }`}
                  >
                    {compatibleForLoadedFiles.map((tool) => renderToolRow(tool, 'compat:'))}
                  </Command.Group>
                )}

                {query.trim().length === 0 && (
                  <Command.Group heading="Quick actions">
                    <Command.Item
                      value="action:workflows"
                      onSelect={() => {
                        onClose();
                        router.push('/workflows');
                      }}
                      className="flex cursor-pointer items-center justify-between gap-3 rounded-lg px-3 py-2 text-sm"
                    >
                      <span className="inline-flex items-center gap-2 font-medium">
                        <GitMerge className="h-4 w-4" style={{ color: 'var(--accent)' }} aria-hidden="true" />
                        Open Workflows &amp; Batch Studio
                      </span>
                      <ArrowRight className="h-4 w-4" style={{ color: 'var(--ink-muted)' }} aria-hidden="true" />
                    </Command.Item>
                    <Command.Item
                      value="action:privacy"
                      onSelect={() => {
                        setLocalOnly(!localOnly);
                        onClose();
                      }}
                      className="flex cursor-pointer items-center justify-between gap-3 rounded-lg px-3 py-2 text-sm"
                    >
                      <span className="inline-flex items-center gap-2 font-medium">
                        <ShieldCheck className="h-4 w-4" style={{ color: 'var(--accent)' }} aria-hidden="true" />
                        {localOnly ? 'Allow cloud tools for heavy formats' : 'Turn on Local-only privacy mode'}
                      </span>
                    </Command.Item>
                    <Command.Item
                      value="action:theme"
                      onSelect={() => {
                        toggleTheme();
                        onClose();
                      }}
                      className="flex cursor-pointer items-center justify-between gap-3 rounded-lg px-3 py-2 text-sm"
                    >
                      <span className="inline-flex items-center gap-2 font-medium">
                        {theme === 'dark' ? (
                          <Sun className="h-4 w-4" style={{ color: 'var(--accent)' }} aria-hidden="true" />
                        ) : (
                          <Moon className="h-4 w-4" style={{ color: 'var(--accent)' }} aria-hidden="true" />
                        )}
                        {theme === 'dark' ? 'Switch to Light theme' : 'Switch to Dark theme'}
                      </span>
                    </Command.Item>
                  </Command.Group>
                )}

                {query.trim().length === 0 && recentTools.length > 0 && (
                  <Command.Group heading="Recently used">
                    {recentTools.map((tool) => renderToolRow(tool, 'recent:'))}
                  </Command.Group>
                )}

                <Command.Group heading="All tools">
                  {tools.map((tool) => renderToolRow(tool))}
                </Command.Group>
              </>
            )}
          </Command.List>

          <div
            className="flex items-center justify-between border-t px-4 py-2.5 text-xs"
            style={{
              borderColor: 'var(--border)',
              backgroundColor: 'var(--bg-muted)',
              color: 'var(--ink-muted)',
            }}
          >
            <span>
              {activeHomeFiles.length > 0
                ? `Enter opens tool with your ${activeHomeFiles.length} loaded ${
                    activeHomeFiles.length === 1 ? 'file' : 'files'
                  }`
                : 'Enter to open tool'}
            </span>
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
