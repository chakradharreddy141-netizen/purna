'use client';

import { buildDefaultParams, defaultRegistry, type WorkerOutputArtifact } from '@purna/core';
import { ArrowRight, BookmarkPlus, Check, GitBranch } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { artifactToStagedItem, usePipeStore } from '@/lib/pipe-store';
import { saveWorkflowRecipe } from '@/lib/workflow-store';

interface ChainingBarProps {
  artifact: WorkerOutputArtifact;
  currentToolId: string;
}

const DEFAULT_VISIBLE_TARGETS = 8;

export function ChainingBar({ artifact, currentToolId }: ChainingBarProps) {
  const router = useRouter();
  const { stageForTool, sessionChain } = usePipeStore();
  const [expanded, setExpanded] = useState(false);
  const [savingOpen, setSavingOpen] = useState(false);
  const [recipeName, setRecipeName] = useState('');
  const [savedNotice, setSavedNotice] = useState(false);

  const targets = defaultRegistry.findDownstreamChainingTools(artifact.mime, currentToolId);
  if (targets.length === 0) return null;

  const visibleTargets = expanded ? targets : targets.slice(0, DEFAULT_VISIBLE_TARGETS);
  const hiddenCount = targets.length - visibleTargets.length;

  const handlePipe = (targetToolId: string) => {
    const staged = artifactToStagedItem(artifact);
    stageForTool(targetToolId, [staged]);
    router.push(`/tools/${targetToolId}`);
  };

  const handleSaveRecipe = async () => {
    const currentTool = defaultRegistry.getById(currentToolId);
    const steps =
      sessionChain.length > 0 && sessionChain.some((s) => s.toolId === currentToolId)
        ? sessionChain
        : [
            {
              id: `step-${Date.now()}`,
              toolId: currentToolId,
              label: currentTool?.name ?? currentToolId,
              params: currentTool ? buildDefaultParams(currentTool) : {},
            },
          ];

    const now = new Date().toISOString();
    const title =
      recipeName.trim() || steps.map((s) => s.label || s.toolId).join(' -> ').slice(0, 80);

    await saveWorkflowRecipe({
      id: `wf-${Date.now()}`,
      name: title,
      description: `Saved from ${currentTool?.name ?? currentToolId}`,
      createdAt: now,
      updatedAt: now,
      steps,
    });
    setSavingOpen(false);
    setRecipeName('');
    setSavedNotice(true);
    window.setTimeout(() => setSavedNotice(false), 4000);
  };

  return (
    <div
      className="flex flex-col gap-3 rounded-lg border p-4"
      style={{
        backgroundColor: 'var(--bg-muted)',
        borderColor: 'var(--border)',
      }}
      data-testid="chaining-bar"
    >
      <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-2 text-xs font-medium" style={{ color: 'var(--ink-secondary)' }}>
          <GitBranch className="h-4 w-4 shrink-0" style={{ color: 'var(--accent)' }} />
          <span>Pipe output to...</span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {visibleTargets.map((target) => (
            <button
              key={target.id}
              type="button"
              onClick={() => handlePipe(target.id)}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-md border px-3 text-xs font-medium whitespace-nowrap transition-colors hover:border-[var(--accent)]"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border)',
                color: 'var(--ink-primary)',
              }}
            >
              <span>{target.name}</span>
              <ArrowRight className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--accent)' }} />
            </button>
          ))}
          {targets.length > DEFAULT_VISIBLE_TARGETS && (
            <button
              type="button"
              onClick={() => setExpanded((prev) => !prev)}
              className="inline-flex min-h-[40px] items-center rounded-md border px-3 text-xs font-mono transition-colors hover:border-[var(--border-strong)]"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border)',
                color: 'var(--ink-secondary)',
              }}
            >
              {expanded ? 'Show fewer' : `+ ${hiddenCount} more`}
            </button>
          )}
          <button
            type="button"
            data-testid="save-as-workflow-btn"
            onClick={() => setSavingOpen((v) => !v)}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-md border px-3 text-xs font-medium whitespace-nowrap transition-colors hover:border-[var(--accent)]"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border)',
              color: 'var(--ink-primary)',
            }}
          >
            <BookmarkPlus className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
            <span>Save as Workflow</span>
          </button>
        </div>
      </div>

      {savingOpen && (
        <div className="flex flex-wrap items-center gap-2 border-t pt-3" style={{ borderColor: 'var(--border)' }}>
          <input
            type="text"
            value={recipeName}
            onChange={(e) => setRecipeName(e.target.value)}
            placeholder="Workflow recipe name (optional)"
            className="min-h-[36px] flex-1 min-w-[200px] rounded-md border px-3 text-xs"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border)',
              color: 'var(--ink-primary)',
            }}
          />
          <button
            type="button"
            data-testid="confirm-save-workflow-btn"
            onClick={() => void handleSaveRecipe()}
            className="inline-flex min-h-[36px] items-center rounded-md px-3 text-xs font-medium"
            style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-ink)' }}
          >
            Save recipe
          </button>
        </div>
      )}

      {savedNotice && (
        <div className="flex items-center justify-between gap-2 text-xs" style={{ color: 'var(--status-local-ink)' }}>
          <span className="inline-flex items-center gap-1.5">
            <Check className="h-3.5 w-3.5" />
            <span>Workflow recipe saved locally in IndexedDB.</span>
          </span>
          <Link href="/workflows" className="underline font-medium">
            Open Workflows
          </Link>
        </div>
      )}
    </div>
  );
}
