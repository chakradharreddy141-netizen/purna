'use client';

import { defaultRegistry } from '@purna/core';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Bot,
  ChevronDown,
  Cloud,
  Download,
  FileUp,
  GitMerge,
  Play,
  Plus,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { BatchResults } from '@/components/batch-results';
import { FilePreviewThumb } from '@/components/file-preview-thumb';
import { imagePresets } from '@/lib/batch-runner';
import { ParameterPanel } from '@/components/parameter-panel';
import { useWorkflowBatch } from '@/hooks/use-workflow-batch';
import { getCloudApiBase, isCloudApiConfigured } from '@/lib/cloud-client';
import { detectNativeRuntime } from '@/lib/native-bridge';
import { useLocalOnly } from '@/lib/processing-mode';
import { createSampleFile } from '@/lib/sample-files';
import { formatDomainLabel, useDropZoneDrag } from '@/lib/ui-a11y';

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
    choosePreset, rows, reading,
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
  const [cloudPanelOpen, setCloudPanelOpen] = useState(false);
  const localOnly = useLocalOnly();

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const onDropBatchFiles = useCallback(
    (files: FileList | null) => {
      if (!batchRunning && !reading && files && files.length > 0) {
        void handleAddBatchFiles(files);
      }
    },
    [batchRunning, reading, handleAddBatchFiles],
  );
  const {
    dragging: batchDragging,
    onDragEnter: onBatchDragEnter,
    onDragOver: onBatchDragOver,
    onDragLeave: onBatchDragLeave,
    onDrop: onBatchDrop,
  } = useDropZoneDrag(onDropBatchFiles);

  const handleLoadSampleBatch = async () => {
    if (batchRunning || reading) return;
    if (draftSteps.length === 0) {
      choosePreset('web');
    }
    const sample = await createSampleFile('photo');
    const dt = new DataTransfer();
    dt.items.add(sample);
    await handleAddBatchFiles(dt.files);
  };

  useEffect(() => {
    let active = true;
    void detectNativeRuntime().catch(() => {});
    void (async () => {
      if (localOnly || !isCloudApiConfigured()) {
        if (active) {
          setAiStatus({
            configured: false,
            hint: localOnly
              ? 'Local only is active — zero server requests are made. Browser OCR and local workflows work offline.'
              : 'Optional Cloud AI server is not connected. Browser OCR and local workflows work on this device.',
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
            hint: 'Optional Cloud AI server is offline. Browser OCR and local workflows remain ready.',
          });
        }
      } catch {
        if (!active) return;
        setAiStatus({
          configured: false,
          hint: 'Optional Cloud AI is offline in local-only mode. Browser OCR and local workflows remain active.',
        });
      }
    })();
    return () => {
      active = false;
    };
  }, [localOnly]);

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
    <div className="workflows min-w-0 space-y-6">
      <div className="workflows-title" style={{ borderColor: 'var(--border)' }}>
        <div className="min-w-0 space-y-1.5">
          <Link href="/" className="kicker inline-flex min-h-[36px] items-center gap-1.5 py-1 text-xs font-medium hover:underline">
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>All tools</span>
          </Link>
          <h1 className="font-display text-2xl font-semibold sm:text-3xl">Workflows</h1>
          <p className="text-sm">
            Set up a job once. Reuse it with fresh files whenever you need it.
          </p>
        </div>
      </div>

      <section className="preset-area">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-display text-base font-semibold">1. Pick a quick image preset (or build custom steps below)</h2>
          <button
            type="button"
            disabled={batchRunning || reading}
            onClick={() => void handleLoadSampleBatch()}
            className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors hover:border-[var(--accent)]"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border)',
              color: 'var(--ink-secondary)',
            }}
          >
            <Sparkles className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} aria-hidden="true" />
            <span>Try with sample photo</span>
          </button>
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          {(Object.keys(imagePresets) as Array<keyof typeof imagePresets>).map(key => (
            <button key={key} type="button" disabled={batchRunning} aria-pressed={draftSteps.length === 1 && draftSteps[0]?.toolId === 'image-resize'
                && draftSteps[0]?.params?.preset === imagePresets[key].preset
                && draftSteps[0]?.params?.quality === imagePresets[key].quality
                && draftSteps[0]?.params?.targetFormat === imagePresets[key].targetFormat}
              onClick={() => {
                choosePreset(key);
                document.getElementById('recipe-editor')?.scrollIntoView({ block: 'start' });
              }}
              className="preset-button" data-preset={key}>
              <span className="preset-art" aria-hidden />
              <span>
                <strong>{imagePresets[key].name}</strong>
                <span className="block text-xs">{imagePresets[key].preset}px max · {imagePresets[key].targetFormat.toUpperCase()}</span>
              </span>
            </button>
          ))}
        </div>
      </section>
      <div className="grid gap-6 lg:grid-cols-[260px_minmax(0,1fr)]">
        <fieldset disabled={batchRunning} className="min-w-0 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-sm font-semibold">Saved ({recipes.length})</h2>
            <button
              type="button"
              data-testid="new-workflow-btn"
              onClick={createNewDraft}
              className="inline-flex min-h-[40px] items-center gap-1 rounded border px-3 text-xs font-medium sm:min-h-[34px] sm:px-2.5"
              style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-surface)' }}
            >
              <Plus className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} aria-hidden="true" />
              <span>New</span>
            </button>
          </div>

          <div className="space-y-2" data-testid="workflow-recipe-list">
            {recipes.length === 0 ? (
              <p className="rounded-md border p-4 text-xs" style={{ borderColor: 'var(--border)', color: 'var(--ink-muted)', backgroundColor: 'var(--bg-surface)' }}>
                Save your settings for next time. Files stay out of your saved workflow.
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
                      className="inline-flex h-10 w-10 items-center justify-center rounded hover:bg-[var(--bg-muted)] sm:h-8 sm:w-8"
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
              className="inline-flex min-h-[40px] flex-1 items-center justify-center gap-1.5 rounded border px-3 text-xs font-medium sm:min-h-[36px]"
              style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-surface)' }}
            >
              <Upload className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Import</span>
            </button>
            <button
              type="button"
              disabled={draftSteps.length === 0}
              onClick={handleExport}
              className="inline-flex min-h-[40px] flex-1 items-center justify-center gap-1.5 rounded border px-3 text-xs font-medium disabled:cursor-not-allowed disabled:bg-[var(--btn-disabled-bg)] disabled:text-[var(--btn-disabled-ink)] sm:min-h-[36px]"
              style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-surface)' }}
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Export</span>
            </button>
          </div>
        </fieldset>

        <div className="min-w-0 space-y-6">
          <fieldset id="recipe-editor" disabled={batchRunning} className="min-w-0 space-y-4 rounded-lg border p-4 sm:p-5" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border)' }}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <GitMerge className="h-4 w-4" style={{ color: 'var(--accent)' }} aria-hidden="true" />
                <h2 className="font-display text-base font-semibold">2. Workflow steps</h2>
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
                    <span>Sync</span>
                  </button>
                )}
                <button
                  type="button"
                  data-testid="save-workflow-btn"
                  disabled={draftSteps.length === 0}
                  onClick={() => void handleSave()}
                  className="btn-primary inline-flex min-h-[40px] items-center rounded-md px-3.5 text-xs font-medium sm:min-h-[36px]"
                >
                  Save workflow
                </button>
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <input
                type="text"
                aria-label="Workflow name"
                value={draftName}
                onChange={(e) => setDraftName(e.target.value)}
                placeholder="Workflow name"
                className="min-h-[38px] w-full min-w-0 rounded-md border px-3 text-xs"
                style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border)' }}
              />
              <input
                type="text"
                aria-label="Workflow description"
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
                          Step {idx + 1}
                        </span>
                        <span className="font-medium break-words" style={{ color: 'var(--ink-primary)' }}>
                          {step.label || step.toolId}
                        </span>
                        {step.toolId === 'image-resize' && (
                          <span className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                            {/^\d+$/.test(String(step.params.preset)) ? `${step.params.preset}px max` : String(step.params.preset)}
                            {' · '}{String(step.params.targetFormat).toUpperCase()} · {String(step.params.quality)}%
                          </span>
                        )}
                      </div>
                      <div className="step-tools">
                        {hasParams && (
                          <button
                            type="button"
                            aria-expanded={isExpanded}
                            aria-label={`Configure parameters for step ${idx + 1}`}
                            onClick={() => setExpandedStepId(isExpanded ? null : step.id)}
                            className="inline-flex h-10 items-center gap-1 rounded border px-2.5 text-[11px] font-medium sm:h-8 sm:px-2"
                            style={{
                              borderColor: isExpanded ? 'var(--accent)' : 'var(--border)',
                              backgroundColor: 'var(--bg-surface)',
                              color: isExpanded ? 'var(--accent)' : 'var(--ink-secondary)',
                            }}
                          >
                            <SlidersHorizontal className="h-3 w-3" aria-hidden="true" />
                            <span>Options</span>
                          </button>
                        )}
                        <button
                          type="button"
                          aria-label={`Move step ${idx + 1} up`}
                          onClick={() => moveStep(idx, -1)}
                          disabled={idx === 0}
                          className="inline-flex h-10 w-10 items-center justify-center rounded border disabled:opacity-35 sm:h-8 sm:w-8"
                          style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-surface)' }}
                        >
                          <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          aria-label={`Move step ${idx + 1} down`}
                          onClick={() => moveStep(idx, 1)}
                          disabled={idx === draftSteps.length - 1}
                          className="inline-flex h-10 w-10 items-center justify-center rounded border disabled:opacity-35 sm:h-8 sm:w-8"
                          style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-surface)' }}
                        >
                          <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          aria-label={`Remove step ${idx + 1}`}
                          onClick={() => removeStep(step.id)}
                          className="inline-flex h-10 w-10 items-center justify-center rounded hover:bg-[var(--bg-surface)] sm:h-8 sm:w-8"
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
                    {formatDomainLabel(t.domain)} · {t.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                data-testid="add-workflow-step-btn"
                onClick={addStep}
                className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-md border px-3.5 text-xs font-medium sm:min-h-[38px]"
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
          </fieldset>

          <section
            onDragEnter={onBatchDragEnter}
            onDragOver={onBatchDragOver}
            onDragLeave={onBatchDragLeave}
            onDrop={onBatchDrop}
            className="min-w-0 space-y-4 rounded-lg border p-4 transition-colors sm:p-5"
            style={{
              backgroundColor: batchDragging ? 'var(--accent-soft)' : 'var(--bg-surface)',
              borderColor: batchDragging ? 'var(--accent)' : 'var(--border)',
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-display text-base font-semibold">3. Run batch files</h2>
              <input
                ref={fileInputRef}
                disabled={batchRunning || reading}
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
                disabled={batchRunning || reading}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-full border px-3.5 text-xs font-medium transition-colors hover:border-[var(--accent)] sm:min-h-[36px]"
                style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-muted)' }}
              >
                <FileUp className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{batchFiles.length > 0 ? `Add more (${batchFiles.length})` : 'Choose files'}</span>
              </button>
            </div>

            {reading && <p role="status">Reading files…</p>}
            {batchFiles.length === 0 && !reading && (
              <div
                onClick={() => fileInputRef.current?.click()}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    fileInputRef.current?.click();
                  }
                }}
                className="flex cursor-pointer flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed px-4 py-7 text-center text-xs transition-colors hover:border-[var(--accent)]"
                style={{
                  borderColor: batchDragging ? 'var(--accent)' : 'var(--border-strong)',
                  backgroundColor: 'var(--bg-canvas)',
                  color: 'var(--ink-secondary)',
                }}
              >
                <FileUp className="h-5 w-5" style={{ color: 'var(--accent)' }} aria-hidden="true" />
                <span className="font-medium" style={{ color: 'var(--ink-primary)' }}>
                  {batchDragging ? 'Release to add batch files' : 'Drop multiple files here, or click to choose'}
                </span>
                <span style={{ color: 'var(--ink-muted)' }}>
                  Every file runs through your steps above and can be downloaded together as a ZIP.
                </span>
              </div>
            )}
            {batchFiles.length > 0 && (
              <ul className="divide-y divide-[var(--border)]" aria-label="Batch files">
                {batchFiles.map(file => {
                  const row = rows[file.id];
                  return (
                    <li key={file.id} className="flex flex-wrap items-center gap-x-3 py-2 text-xs">
                      <FilePreviewThumb item={file} size="sm" />
                      <span className="min-w-0 flex-1 break-all font-medium">{file.name}</span>
                      <span className="capitalize" style={{ color: 'var(--ink-secondary)' }}>{row?.state ?? 'Waiting'}</span>
                      <button type="button" disabled={batchRunning || reading} onClick={() => removeBatchFile(file.id)}
                        className="grid size-11 place-items-center" aria-label={`Remove ${file.name}`}>
                        <X size={16} aria-hidden />
                      </button>
                      {(row?.state === 'failed' || row?.state === 'cancelled') && (
                        <div className="flex w-full items-center justify-between gap-3">
                          <span className="min-w-0 break-words" style={{ color: 'var(--status-danger-ink)' }}>
                            {row.state === 'failed' ? row.error : 'Processing stopped.'}
                          </span>
                          <button type="button" disabled={batchRunning || reading}
                            onClick={() => void handleRunBatch(file.id)} className="min-h-11 font-semibold underline">Retry</button>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            {draftSteps.length > 0 && (
              <p className="text-xs" style={{ color: 'var(--ink-secondary)' }}>
                {draftSteps.some(s => defaultRegistry.getById(s.toolId)?.engineTarget === 'cloud-queue')
                  ? 'This recipe includes a cloud step that uploads files.' : 'Runs locally on this device.'}
              </p>
            )}

            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  data-testid="run-batch-workflow-btn"
                  disabled={reading || batchRunning || batchFiles.length === 0 || draftSteps.length === 0}
                  onClick={() => void handleRunBatch()}
                  className="btn-primary inline-flex min-h-[44px] items-center gap-2 rounded-md px-4 text-xs font-medium"
                >
                  <Play className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{batchRunning ? 'Running batch...' : `Run on ${batchFiles.length} ${batchFiles.length === 1 ? 'file' : 'files'}`}</span>
                </button>

                {batchRunning && (
                  <button
                    type="button"
                    data-testid="cancel-batch-workflow-btn"
                    onClick={handleCancelBatch}
                    className="inline-flex min-h-[44px] items-center gap-2 rounded-md border px-4 text-xs font-medium"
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
              {!batchRunning && (draftSteps.length === 0 || batchFiles.length === 0) && (
                <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                  {draftSteps.length === 0
                    ? 'Add at least one tool step above, then select batch files to run.'
                    : 'Add files to run these steps once per file.'}
                </p>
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

            {batchOutputs.length > 0 && <BatchResults outputs={batchOutputs} running={batchRunning} />}
          </section>

          <section className="min-w-0 rounded-lg border p-4 sm:p-5" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border)' }} data-testid="optional-ai-panel">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Bot className="h-4 w-4 shrink-0" style={{ color: 'var(--accent)' }} aria-hidden="true" />
                <h2 className="font-display text-sm font-semibold sm:text-base">Optional Cloud Add-ons</h2>
                <span
                  className="rounded-full px-2.5 py-0.5 text-xs font-medium"
                  style={{
                    backgroundColor: aiStatus?.configured ? 'var(--status-local-bg)' : 'var(--bg-muted)',
                    color: aiStatus?.configured ? 'var(--status-local-ink)' : 'var(--ink-muted)',
                  }}
                >
                  {aiStatus?.configured ? 'Connected' : localOnly ? 'Off in Local only' : 'Not connected'}
                </span>
              </div>

              <button
                type="button"
                aria-expanded={cloudPanelOpen}
                onClick={() => setCloudPanelOpen((open) => !open)}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-md border px-3 text-xs font-medium sm:min-h-[34px]"
                style={{
                  borderColor: 'var(--border)',
                  backgroundColor: 'var(--bg-muted)',
                  color: 'var(--ink-primary)',
                }}
              >
                <span>{cloudPanelOpen ? 'Hide options' : 'Cloud options'}</span>
                <ChevronDown
                  className={`h-3.5 w-3.5 transition-transform ${cloudPanelOpen ? 'rotate-180' : ''}`}
                  aria-hidden="true"
                />
              </button>
            </div>

            {cloudPanelOpen && (
              <div className="mt-4 space-y-4 border-t pt-4" style={{ borderColor: 'var(--border)' }}>
                <div className="space-y-1.5 text-xs [overflow-wrap:anywhere]" style={{ color: 'var(--ink-secondary)' }}>
                  <p>{supabaseStatus.hint}</p>
                  <p>{aiStatus?.hint || 'Checking optional Cloud AI availability...'}</p>
                </div>

                <div className="space-y-2 border-t pt-3" style={{ borderColor: 'var(--border)' }}>
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      aria-label="Document AI task"
                      value={aiTask}
                      onChange={(e) => setAiTask(e.target.value as 'summarize' | 'translate' | 'extract-json')}
                      className="min-h-[40px] w-full min-w-0 max-w-full rounded-md border px-2.5 text-xs sm:min-h-[36px] sm:w-auto"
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
                      className="btn-primary inline-flex min-h-[40px] items-center rounded-md px-3 text-xs font-medium sm:min-h-[36px]"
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
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
