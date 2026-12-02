'use client';

import { defaultRegistry } from '@purna/core';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Bot,
  Cloud,
  Download,
  FileUp,
  GitMerge,
  Play,
  Plus,
  SlidersHorizontal,
  Square,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { ParameterPanel } from '@/components/parameter-panel';
import { useWorkflowBatch } from '@/hooks/use-workflow-batch';
import { getCloudApiBase, isCloudApiConfigured } from '@/lib/cloud-client';
import { detectNativeRuntime, shareOrDownloadArtifact, type NativeRuntimeInfo } from '@/lib/native-bridge';

export default function WorkflowsPage() {
  const {
    recipes,
    selectedId,
    draftName,
    setDraftName,
    draftDesc,
    setDraftDesc,
    draftSteps,
    expandedStepId,
    setExpandedStepId,
    stepToAdd,
    setStepToAdd,
    batchFiles,
    batchRunning,
    batchProgress,
    batchOutputs,
    batchError,
    statusMsg,
    statusError,
    allTools,
    supabaseStatus,
    selectRecipe,
    createNewDraft,
    addStep,
    updateStepParam,
    moveStep,
    removeStep,
    handleSave,
    handleDelete,
    handleExport,
    handleImportFile,
    handleSyncSelected,
    handleAddBatchFiles,
    removeBatchFile,
    handleRunBatch,
    handleCancelBatch,
  } = useWorkflowBatch();

  const [aiStatus, setAiStatus] = useState<{ configured: boolean; hint: string } | null>(null);
  const [aiInputText, setAiInputText] = useState('');
  const [aiTask, setAiTask] = useState<'summarize' | 'translate' | 'extract-json'>('summarize');
  const [aiOutputText, setAiOutputText] = useState('');
  const [aiError, setAiError] = useState<string | null>(null);
  const [nativeInfo, setNativeInfo] = useState<NativeRuntimeInfo>({ platform: 'web' });

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    let active = true;
    void detectNativeRuntime().then((info) => {
      if (active) setNativeInfo(info);
    });
    void (async () => {
      if (!isCloudApiConfigured()) {
        if (active) {
          setAiStatus({
            configured: false,
            hint: 'Cloud AI API is optional and offline in pure-local mode; local Tesseract OCR & IndexedDB Workflows remain active.',
          });
        }
        return;
      }
      try {
        const res = await fetch(`${getCloudApiBase()}/v1/ai/status`);
        if (!active) return;
        if (res.ok) {
          const data = (await res.json()) as { configured: boolean; hint?: string };
          setAiStatus({
            configured: Boolean(data.configured),
            hint: data.hint || 'Optional Cloud AI endpoint online.',
          });
        } else {
          setAiStatus({
            configured: false,
            hint: 'Cloud AI API not running; local Tesseract OCR & IndexedDB Workflows remain active.',
          });
        }
      } catch {
        if (!active) return;
        setAiStatus({
          configured: false,
          hint: 'Optional Cloud AI is offline/unconfigured. Set AI_WORKER_URL, GEMINI_API_KEY, or OPENAI_API_KEY in apps/api to enable cloud LLM & Whisper endpoints.',
        });
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const handleRunAiDocument = async () => {
    if (!aiInputText.trim()) return;
    setAiError(null);
    setAiOutputText('');
    try {
      const res = await fetch(`${getCloudApiBase()}/v1/ai/document`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: aiInputText, task: aiTask }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setAiError(
          (data && typeof data === 'object' && 'detail' in data ? String(data.detail) : null) ||
            `AI endpoint returned HTTP ${res.status}`,
        );
        return;
      }
      setAiOutputText(String(data.output || ''));
    } catch (err) {
      setAiError((err as Error).message || 'Cloud AI endpoint unreachable.');
    }
  };

  return (
    <div className="min-w-0 space-y-8">
      <div className="flex flex-col gap-3 border-b pb-5 sm:flex-row sm:items-end sm:justify-between" style={{ borderColor: 'var(--border)' }}>
        <div className="min-w-0 space-y-1.5">
          <Link href="/" className="inline-flex items-center gap-1.5 text-xs font-medium hover:underline" style={{ color: 'var(--ink-muted)' }}>
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>All tools</span>
          </Link>
          <h1 className="font-display text-2xl font-semibold sm:text-3xl">Workflow Recipes & Batch Pipelines</h1>
          <p className="text-sm" style={{ color: 'var(--ink-secondary)' }}>
            Chain tools into repeatable local IndexedDB recipes, import or export JSON definitions, and replay across batches of files.
          </p>
        </div>
        <span className="self-start rounded-md border px-2.5 py-1 font-mono text-xs sm:self-auto" style={{ borderColor: 'var(--border)', color: 'var(--ink-secondary)', backgroundColor: 'var(--bg-surface)' }}>
          Runtime: {nativeInfo.platform}
        </span>
      </div>

      <div className="grid gap-6 lg:grid-cols-[280px_minmax(0,1fr)]">
        <aside className="min-w-0 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-sm font-semibold">Saved Recipes ({recipes.length})</h2>
            <button
              type="button"
              data-testid="new-workflow-btn"
              onClick={createNewDraft}
              className="inline-flex min-h-[34px] items-center gap-1 rounded border px-2.5 text-xs font-medium"
              style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-surface)' }}
            >
              <Plus className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} aria-hidden="true" />
              <span>New</span>
            </button>
          </div>

          <div className="space-y-2" data-testid="workflow-recipe-list">
            {recipes.length === 0 ? (
              <p className="rounded-md border p-4 text-xs" style={{ borderColor: 'var(--border)', color: 'var(--ink-muted)', backgroundColor: 'var(--bg-surface)' }}>
                No saved recipes yet. Create one here or click Save as Workflow after chaining any tools.
              </p>
            ) : (
              recipes.map((r) => {
                const active = r.id === selectedId;
                return (
                  <div
                    key={r.id}
                    className="flex items-center justify-between gap-2 rounded-md border p-3 text-xs"
                    style={{
                      borderColor: active ? 'var(--accent)' : 'var(--border)',
                      backgroundColor: 'var(--bg-surface)',
                    }}
                  >
                    <button type="button" onClick={() => selectRecipe(r)} className="min-w-0 flex-1 text-left">
                      <p className="truncate font-medium" style={{ color: 'var(--ink-primary)' }}>{r.name}</p>
                      <p className="font-mono text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                        {r.steps.length} {r.steps.length === 1 ? 'step' : 'steps'}
                      </p>
                    </button>
                    <button
                      type="button"
                      aria-label={`Delete ${r.name}`}
                      onClick={() => void handleDelete(r.id)}
                      className="inline-flex h-8 w-8 items-center justify-center rounded hover:bg-[var(--bg-muted)]"
                      style={{ color: 'var(--ink-muted)' }}
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                );
              })
            )}
          </div>

          <div className="flex flex-wrap gap-2">
            <input
              ref={importInputRef}
              type="file"
              accept=".json"
              className="sr-only"
              aria-label="Import workflow recipe JSON file"
              onChange={(e) => {
                const inputEl = e.currentTarget;
                const files = inputEl.files;
                void handleImportFile(files).finally(() => {
                  inputEl.value = '';
                });
              }}
            />
            <button
              type="button"
              onClick={() => importInputRef.current?.click()}
              className="inline-flex min-h-[36px] flex-1 items-center justify-center gap-1.5 rounded border px-3 text-xs font-medium"
              style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-surface)' }}
            >
              <Upload className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Import JSON</span>
            </button>
            <button
              type="button"
              disabled={draftSteps.length === 0}
              onClick={handleExport}
              className="inline-flex min-h-[36px] flex-1 items-center justify-center gap-1.5 rounded border px-3 text-xs font-medium disabled:opacity-40"
              style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-surface)' }}
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Export JSON</span>
            </button>
          </div>
        </aside>

        <div className="min-w-0 space-y-6">
          <section className="min-w-0 space-y-4 rounded-lg border p-4 sm:p-5" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border)' }}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <GitMerge className="h-4 w-4" style={{ color: 'var(--accent)' }} aria-hidden="true" />
                <h2 className="font-display text-base font-semibold">Pipeline Builder</h2>
              </div>
              <div className="flex items-center gap-2">
                {supabaseStatus.configured && selectedId && (
                  <button
                    type="button"
                    onClick={handleSyncSelected}
                    className="inline-flex min-h-[34px] items-center gap-1.5 rounded border px-3 text-xs font-medium"
                    style={{ borderColor: 'var(--border)' }}
                  >
                    <Cloud className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Sync Supabase</span>
                  </button>
                )}
                <button
                  type="button"
                  data-testid="save-workflow-btn"
                  disabled={draftSteps.length === 0}
                  onClick={() => void handleSave()}
                  className="inline-flex min-h-[36px] items-center rounded-md px-3.5 text-xs font-medium disabled:opacity-40"
                  style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-ink)' }}
                >
                  Save Recipe
                </button>
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <input
                type="text"
                aria-label="Recipe name"
                value={draftName}
                onChange={(e) => setDraftName(e.target.value)}
                placeholder="Recipe name"
                className="min-h-[38px] w-full min-w-0 rounded-md border px-3 text-xs"
                style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border)' }}
              />
              <input
                type="text"
                aria-label="Recipe description"
                value={draftDesc}
                onChange={(e) => setDraftDesc(e.target.value)}
                placeholder="Optional description"
                className="min-h-[38px] w-full min-w-0 rounded-md border px-3 text-xs"
                style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border)' }}
              />
            </div>

            <div className="space-y-2">
              {draftSteps.map((step, idx) => {
                const stepTool = defaultRegistry.getById(step.toolId);
                const hasParams = Boolean(stepTool && stepTool.parameterSchema.length > 0);
                const isExpanded = expandedStepId === step.id;

                return (
                  <div
                    key={step.id}
                    className="space-y-3 rounded-md border px-3.5 py-2.5 text-xs"
                    style={{ backgroundColor: 'var(--bg-muted)', borderColor: 'var(--border)' }}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0 flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="font-mono text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                          #{idx + 1}
                        </span>
                        <span className="font-medium break-words" style={{ color: 'var(--ink-primary)' }}>
                          {step.label || step.toolId}
                        </span>
                        <span className="font-mono text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                          ({step.toolId})
                        </span>
                      </div>
                      <div className="flex items-center gap-1">
                        {hasParams && (
                          <button
                            type="button"
                            aria-expanded={isExpanded}
                            aria-label={`Configure parameters for step ${idx + 1}`}
                            onClick={() => setExpandedStepId(isExpanded ? null : step.id)}
                            className="inline-flex h-8 items-center gap-1 rounded border px-2 text-[11px] font-medium"
                            style={{
                              borderColor: isExpanded ? 'var(--accent)' : 'var(--border)',
                              backgroundColor: 'var(--bg-surface)',
                              color: isExpanded ? 'var(--accent)' : 'var(--ink-secondary)',
                            }}
                          >
                            <SlidersHorizontal className="h-3 w-3" aria-hidden="true" />
                            <span>Params</span>
                          </button>
                        )}
                        <button
                          type="button"
                          aria-label={`Move step ${idx + 1} up`}
                          onClick={() => moveStep(idx, -1)}
                          disabled={idx === 0}
                          className="inline-flex h-8 w-8 items-center justify-center rounded border disabled:opacity-30"
                          style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-surface)' }}
                        >
                          <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          aria-label={`Move step ${idx + 1} down`}
                          onClick={() => moveStep(idx, 1)}
                          disabled={idx === draftSteps.length - 1}
                          className="inline-flex h-8 w-8 items-center justify-center rounded border disabled:opacity-30"
                          style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-surface)' }}
                        >
                          <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          aria-label={`Remove step ${idx + 1}`}
                          onClick={() => removeStep(step.id)}
                          className="inline-flex h-8 w-8 items-center justify-center rounded hover:bg-[var(--bg-surface)]"
                          style={{ color: 'var(--ink-muted)' }}
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </div>

                    {isExpanded && stepTool && (
                      <div
                        className="rounded-md border p-3"
                        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border)' }}
                      >
                        <ParameterPanel
                          fields={stepTool.parameterSchema}
                          values={step.params ?? {}}
                          onChange={(key, val) => updateStepParam(step.id, key, val)}
                          idPrefix={`step-${step.id}`}
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="flex flex-col gap-2 sm:flex-row">
              <select
                aria-label="Select tool step to add"
                value={stepToAdd}
                onChange={(e) => setStepToAdd(e.target.value)}
                className="min-h-[38px] w-full min-w-0 flex-1 rounded-md border px-3 text-xs"
                style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border)' }}
              >
                {allTools.map((t) => (
                  <option key={t.id} value={t.id}>
                    [{t.domain}] {t.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                data-testid="add-workflow-step-btn"
                onClick={addStep}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-md border px-3.5 text-xs font-medium"
                style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-muted)' }}
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Add step</span>
              </button>
            </div>

            {statusError && (
              <p role="alert" className="text-xs" style={{ color: 'var(--status-danger-ink)' }}>
                {statusError}
              </p>
            )}
            {statusMsg && (
              <p aria-live="polite" className="text-xs" style={{ color: 'var(--status-local-ink)' }}>
                {statusMsg}
              </p>
            )}
          </section>

          <section className="space-y-4 rounded-lg border p-5" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border)' }}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-display text-base font-semibold">Batch Replay Runner</h2>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                className="sr-only"
                aria-label="Upload batch input files"
                onChange={(e) => {
                  const inputEl = e.currentTarget;
                  void handleAddBatchFiles(inputEl.files).finally(() => {
                    inputEl.value = '';
                  });
                }}
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded border px-3 text-xs font-medium"
                style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-muted)' }}
              >
                <FileUp className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Add batch files ({batchFiles.length})</span>
              </button>
            </div>

            {batchFiles.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {batchFiles.map((f) => (
                  <span
                    key={f.id}
                    className="inline-flex items-center gap-1.5 rounded border px-2.5 py-1 font-mono text-xs"
                    style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-muted)' }}
                  >
                    <span>{f.name}</span>
                    <button
                      type="button"
                      disabled={batchRunning}
                      onClick={() => removeBatchFile(f.id)}
                      className="inline-flex h-4 w-4 items-center justify-center rounded hover:bg-[var(--bg-surface)] disabled:opacity-40"
                      style={{ color: 'var(--ink-muted)' }}
                      aria-label={`Remove ${f.name}`}
                    >
                      <X className="h-3 w-3" aria-hidden="true" />
                    </button>
                  </span>
                ))}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="run-batch-workflow-btn"
                disabled={batchRunning || batchFiles.length === 0 || draftSteps.length === 0}
                onClick={() => void handleRunBatch()}
                className="inline-flex min-h-[42px] items-center gap-2 rounded-md px-4 text-xs font-medium disabled:opacity-40"
                style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-ink)' }}
              >
                <Play className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{batchRunning ? 'Running batch...' : `Run recipe across ${batchFiles.length} file(s)`}</span>
              </button>

              {batchRunning && (
                <button
                  type="button"
                  data-testid="cancel-batch-workflow-btn"
                  onClick={handleCancelBatch}
                  className="inline-flex min-h-[42px] items-center gap-2 rounded-md border px-4 text-xs font-medium"
                  style={{
                    backgroundColor: 'var(--status-danger-bg)',
                    color: 'var(--status-danger-ink)',
                    borderColor: 'var(--border)',
                  }}
                >
                  <Square className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Cancel batch</span>
                </button>
              )}
            </div>

            {batchRunning && batchProgress && (
              <div aria-live="polite" className="space-y-1.5">
                <p className="font-mono text-xs" style={{ color: 'var(--ink-secondary)' }}>
                  {batchProgress.overallPercent}% · {batchProgress.message}
                </p>
                <div
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={batchProgress.overallPercent}
                  aria-label={batchProgress.message}
                  className="h-1.5 w-full overflow-hidden rounded-full"
                  style={{ backgroundColor: 'var(--bg-muted)' }}
                >
                  <div
                    className="h-full transition-all"
                    style={{
                      width: `${batchProgress.overallPercent}%`,
                      backgroundColor: 'var(--accent)',
                    }}
                  />
                </div>
              </div>
            )}

            {batchError && (
              <p role="alert" className="text-xs" style={{ color: 'var(--status-danger-ink)' }}>
                {batchError}
              </p>
            )}

            {batchOutputs.length > 0 && (
              <div className="space-y-2" data-testid="batch-workflow-outputs">
                {batchOutputs.map((out) => (
                  <div key={out.id} className="flex flex-wrap items-center justify-between gap-2 rounded border px-3 py-2 text-xs" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-muted)' }}>
                    <span className="min-w-0 break-all font-mono">{out.filename} ({out.mime})</span>
                    <button
                      type="button"
                      onClick={() => void shareOrDownloadArtifact(out)}
                      className="inline-flex min-h-[32px] shrink-0 items-center gap-1.5 rounded border px-3 font-medium"
                      style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-surface)' }}
                    >
                      <Download className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} aria-hidden="true" />
                      <span>Download</span>
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="min-w-0 space-y-4 rounded-lg border p-4 sm:p-5" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border)' }} data-testid="optional-ai-panel">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Bot className="h-4 w-4 shrink-0" style={{ color: 'var(--accent)' }} aria-hidden="true" />
                <h2 className="font-display text-base font-semibold">Optional Cloud AI & Sync Settings</h2>
              </div>
              <span className="font-mono text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {aiStatus?.configured ? 'Cloud AI Ready' : 'Local-Only Default'}
              </span>
            </div>

            <div className="space-y-1.5 text-xs [overflow-wrap:anywhere]" style={{ color: 'var(--ink-secondary)' }}>
              <p>{supabaseStatus.hint}</p>
              <p>{aiStatus?.hint || 'Checking optional Cloud AI availability...'}</p>
            </div>

            <div className="space-y-2 border-t pt-2" style={{ borderColor: 'var(--border)' }}>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="Document AI task"
                  value={aiTask}
                  onChange={(e) => setAiTask(e.target.value as 'summarize' | 'translate' | 'extract-json')}
                  className="min-h-[36px] w-full min-w-0 max-w-full rounded-md border px-2.5 text-xs sm:w-auto"
                  style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border)' }}
                >
                  <option value="summarize">Summarize text / OCR output</option>
                  <option value="translate">Translate text cleanly</option>
                  <option value="extract-json">Extract structured JSON</option>
                </select>
                <button
                  type="button"
                  data-testid="run-optional-ai-btn"
                  onClick={() => void handleRunAiDocument()}
                  disabled={!aiInputText.trim()}
                  className="inline-flex min-h-[36px] items-center rounded-md border px-3 text-xs font-medium disabled:opacity-40"
                  style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-muted)' }}
                >
                  Run Document AI
                </button>
              </div>
              <textarea
                aria-label="Document AI input text"
                value={aiInputText}
                onChange={(e) => setAiInputText(e.target.value)}
                rows={3}
                placeholder="Paste extracted text to test optional LLM summarization/translation/JSON extraction..."
                className="w-full rounded-md border p-2.5 font-mono text-xs"
                style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border)' }}
              />
              {aiError && <p role="alert" className="text-xs" style={{ color: 'var(--status-cloud-ink)' }}>{aiError}</p>}
              {aiOutputText && (
                <pre className="max-h-40 overflow-auto rounded border p-3 font-mono text-xs" style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border)' }}>
                  {aiOutputText}
                </pre>
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
