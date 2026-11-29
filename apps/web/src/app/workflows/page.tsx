'use client';

import {
  buildDefaultParams,
  defaultRegistry,
  type PipelineProgressUpdate,
  type WorkerOutputArtifact,
  type WorkflowRecipe,
  type WorkflowStep,
} from '@purna/core';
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
  Trash2,
  Upload,
} from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { getCloudApiBase } from '@/lib/cloud-client';
import { detectNativeRuntime, shareOrDownloadArtifact, type NativeRuntimeInfo } from '@/lib/native-bridge';
import { fileToStagedItem, type StagedInputItem } from '@/lib/pipe-store';
import { executeRecipeStepsInBrowser } from '@/lib/pipeline-executor';
import {
  deleteWorkflowRecipe,
  exportRecipeAsJson,
  getSupabaseSyncStatus,
  importRecipeFromJson,
  listWorkflowRecipes,
  saveWorkflowRecipe,
  syncRecipeToSupabase,
} from '@/lib/workflow-store';

export default function WorkflowsPage() {
  const [recipes, setRecipes] = useState<WorkflowRecipe[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('');
  const [draftDesc, setDraftDesc] = useState('');
  const [draftSteps, setDraftSteps] = useState<WorkflowStep[]>([]);
  const [stepToAdd, setStepToAdd] = useState('data-formatter');

  const [batchFiles, setBatchFiles] = useState<StagedInputItem[]>([]);
  const [batchRunning, setBatchRunning] = useState(false);
  const [batchProgress, setBatchProgress] = useState<PipelineProgressUpdate | null>(null);
  const [batchOutputs, setBatchOutputs] = useState<WorkerOutputArtifact[]>([]);
  const [batchError, setBatchError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const [aiStatus, setAiStatus] = useState<{ configured: boolean; hint: string } | null>(null);
  const [aiInputText, setAiInputText] = useState('');
  const [aiTask, setAiTask] = useState<'summarize' | 'translate' | 'extract-json'>('summarize');
  const [aiOutputText, setAiOutputText] = useState('');
  const [aiError, setAiError] = useState<string | null>(null);
  const [nativeInfo, setNativeInfo] = useState<NativeRuntimeInfo>({ platform: 'web' });

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const allTools = defaultRegistry.listAll();
  const supabaseStatus = getSupabaseSyncStatus();

  const loadRecipes = async () => {
    const list = await listWorkflowRecipes();
    setRecipes(list);
    if (list.length > 0 && !selectedId) {
      const first = list[0]!;
      setSelectedId(first.id);
      setDraftName(first.name);
      setDraftDesc(first.description);
      setDraftSteps(first.steps);
    }
  };

  useEffect(() => {
    let active = true;
    void listWorkflowRecipes().then((list) => {
      if (!active) return;
      setRecipes(list);
      if (list.length > 0) {
        const first = list[0]!;
        setSelectedId((prev) => prev ?? first.id);
        setDraftName((prev) => prev || first.name);
        setDraftDesc((prev) => prev || first.description);
        setDraftSteps((prev) => (prev.length > 0 ? prev : first.steps));
      }
    });
    void detectNativeRuntime().then((info) => {
      if (active) setNativeInfo(info);
    });
    void (async () => {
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

  const selectRecipe = (recipe: WorkflowRecipe) => {
    setSelectedId(recipe.id);
    setDraftName(recipe.name);
    setDraftDesc(recipe.description);
    setDraftSteps(recipe.steps);
    setBatchOutputs([]);
    setBatchError(null);
  };

  const createNewDraft = () => {
    setSelectedId(null);
    setDraftName('New Automation Pipeline');
    setDraftDesc('Custom multi-step batch pipeline');
    setDraftSteps([]);
    setBatchOutputs([]);
    setBatchError(null);
    setStatusMsg(null);
  };

  const addStep = () => {
    const tool = defaultRegistry.getById(stepToAdd);
    if (!tool) return;
    setDraftSteps((prev) => [
      ...prev,
      {
        id: `step-${Date.now()}-${prev.length}`,
        toolId: tool.id,
        label: tool.name,
        params: buildDefaultParams(tool),
      },
    ]);
  };

  const moveStep = (idx: number, delta: -1 | 1) => {
    const target = idx + delta;
    if (target < 0 || target >= draftSteps.length) return;
    setDraftSteps((prev) => {
      const next = [...prev];
      const [moved] = next.splice(idx, 1);
      if (moved) next.splice(target, 0, moved);
      return next;
    });
  };

  const handleSave = async () => {
    if (draftSteps.length === 0) return;
    const now = new Date().toISOString();
    const id = selectedId || `wf-${Date.now()}`;
    const existing = recipes.find((r) => r.id === id);
    const saved = await saveWorkflowRecipe({
      id,
      name: draftName.trim() || 'Untitled Workflow',
      description: draftDesc.trim(),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      steps: draftSteps,
    });
    setSelectedId(saved.id);
    await loadRecipes();
    setStatusMsg(`Saved "${saved.name}" cleanly to local IndexedDB.`);
  };

  const handleDelete = async (id: string) => {
    await deleteWorkflowRecipe(id);
    if (selectedId === id) {
      setSelectedId(null);
      setDraftSteps([]);
    }
    await loadRecipes();
    setStatusMsg('Deleted workflow recipe.');
  };

  const handleExport = () => {
    if (draftSteps.length === 0) return;
    const now = new Date().toISOString();
    const json = exportRecipeAsJson({
      id: selectedId || `wf-${Date.now()}`,
      name: draftName.trim() || 'Exported Workflow',
      description: draftDesc.trim(),
      createdAt: now,
      updatedAt: now,
      steps: draftSteps,
    });
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(draftName.trim() || 'workflow').toLowerCase().replace(/[^a-z0-9]+/g, '-')}.purna-workflow.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleImportFile = async (files: FileList | null) => {
    const f = files?.[0];
    if (!f) return;
    const text = await f.text();
    const imported = await importRecipeFromJson(text);
    await loadRecipes();
    selectRecipe(imported);
    setStatusMsg(`Imported "${imported.name}" (${imported.steps.length} steps).`);
  };

  const handleRunBatch = async () => {
    if (batchFiles.length === 0 || draftSteps.length === 0) return;
    setBatchRunning(true);
    setBatchError(null);
    setBatchOutputs([]);
    try {
      const results: WorkerOutputArtifact[] = [];
      for (const item of batchFiles) {
        const res = await executeRecipeStepsInBrowser({
          steps: draftSteps.map((s) => ({
            toolId: s.toolId,
            label: s.label,
            params: s.params,
          })),
          initialInputs: [
            {
              id: item.id,
              name: item.name,
              mime: item.detected.mime,
              bytes: item.bytes,
              rawText: item.rawText,
            },
          ],
          onProgress: (upd) => setBatchProgress(upd),
        });
        results.push(res.finalArtifact);
      }
      setBatchOutputs(results);
    } catch (err) {
      setBatchError((err as Error).message || 'Batch workflow execution failed.');
    } finally {
      setBatchRunning(false);
      setBatchProgress(null);
    }
  };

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
      const data = await res.json();
      if (!res.ok) {
        setAiError(data?.detail || `AI endpoint returned HTTP ${res.status}`);
        return;
      }
      setAiOutputText(String(data.output || ''));
    } catch (err) {
      setAiError((err as Error).message || 'Cloud AI endpoint unreachable.');
    }
  };

  return (
      <div className="space-y-8 min-w-0">
        <div className="flex flex-col gap-3 border-b pb-5 sm:flex-row sm:items-end sm:justify-between" style={{ borderColor: 'var(--border)' }}>
          <div className="min-w-0 space-y-1.5">
            <Link href="/" className="inline-flex items-center gap-1.5 text-xs font-medium hover:underline" style={{ color: 'var(--ink-muted)' }}>
              <ArrowLeft className="h-3.5 w-3.5" />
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
          {/* Sidebar: Saved Recipes */}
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
                <Plus className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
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
                        <Trash2 className="h-3.5 w-3.5" />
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
                <Upload className="h-3.5 w-3.5" />
                <span>Import JSON</span>
              </button>
              <button
                type="button"
                disabled={draftSteps.length === 0}
                onClick={handleExport}
                className="inline-flex min-h-[36px] flex-1 items-center justify-center gap-1.5 rounded border px-3 text-xs font-medium disabled:opacity-40"
                style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-surface)' }}
              >
                <Download className="h-3.5 w-3.5" />
                <span>Export JSON</span>
              </button>
            </div>
          </aside>

          {/* Main Builder & Batch Replay */}
          <div className="min-w-0 space-y-6">
            <section className="min-w-0 rounded-lg border p-4 sm:p-5 space-y-4" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border)' }}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <GitMerge className="h-4 w-4" style={{ color: 'var(--accent)' }} />
                  <h2 className="font-display text-base font-semibold">Pipeline Builder</h2>
                </div>
                <div className="flex items-center gap-2">
                  {supabaseStatus.configured && selectedId && (
                    <button
                      type="button"
                      onClick={() => {
                        const r = recipes.find((x) => x.id === selectedId);
                        if (r) void syncRecipeToSupabase(r).then((res) => setStatusMsg(res.message));
                      }}
                      className="inline-flex min-h-[34px] items-center gap-1.5 rounded border px-3 text-xs font-medium"
                      style={{ borderColor: 'var(--border)' }}
                    >
                      <Cloud className="h-3.5 w-3.5" />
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
                  value={draftName}
                  onChange={(e) => setDraftName(e.target.value)}
                  placeholder="Recipe name"
                  className="min-h-[38px] w-full min-w-0 rounded-md border px-3 text-xs"
                  style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border)' }}
                />
                <input
                  type="text"
                  value={draftDesc}
                  onChange={(e) => setDraftDesc(e.target.value)}
                  placeholder="Optional description"
                  className="min-h-[38px] w-full min-w-0 rounded-md border px-3 text-xs"
                  style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border)' }}
                />
              </div>

              <div className="space-y-2">
                {draftSteps.map((step, idx) => (
                  <div
                    key={step.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-3.5 py-2.5 text-xs"
                    style={{ backgroundColor: 'var(--bg-muted)', borderColor: 'var(--border)' }}
                  >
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
                      <button
                        type="button"
                        aria-label={`Move step ${idx + 1} up`}
                        onClick={() => moveStep(idx, -1)}
                        disabled={idx === 0}
                        className="inline-flex h-8 w-8 items-center justify-center rounded border disabled:opacity-30"
                        style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-surface)' }}
                      >
                        <ArrowUp className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        aria-label={`Move step ${idx + 1} down`}
                        onClick={() => moveStep(idx, 1)}
                        disabled={idx === draftSteps.length - 1}
                        className="inline-flex h-8 w-8 items-center justify-center rounded border disabled:opacity-30"
                        style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-surface)' }}
                      >
                        <ArrowDown className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        aria-label={`Remove step ${idx + 1}`}
                        onClick={() => setDraftSteps((p) => p.filter((s) => s.id !== step.id))}
                        className="inline-flex h-8 w-8 items-center justify-center rounded hover:bg-[var(--bg-surface)]"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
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
                  <Plus className="h-3.5 w-3.5" />
                  <span>Add step</span>
                </button>
              </div>

              {statusMsg && (
                <p className="text-xs" style={{ color: 'var(--status-local-ink)' }}>
                  {statusMsg}
                </p>
              )}
            </section>

            {/* Batch Replay Dropzone */}
            <section className="rounded-lg border p-5 space-y-4" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border)' }}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-display text-base font-semibold">Batch Replay Runner</h2>
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  className="sr-only"
                  aria-label="Upload batch input files"
                  onChange={async (e) => {
                    const inputEl = e.currentTarget;
                    const picked = Array.from(inputEl.files ?? []);
                    if (picked.length > 0) {
                      const items = await Promise.all(picked.map((f) => fileToStagedItem(f, 'upload')));
                      setBatchFiles((prev) => [...prev, ...items]);
                    }
                    inputEl.value = '';
                  }}
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded border px-3 text-xs font-medium"
                  style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-muted)' }}
                >
                  <FileUp className="h-3.5 w-3.5" />
                  <span>Add batch files ({batchFiles.length})</span>
                </button>
              </div>

              {batchFiles.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {batchFiles.map((f) => (
                    <span key={f.id} className="inline-flex items-center gap-1.5 rounded border px-2.5 py-1 font-mono text-xs" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-muted)' }}>
                      {f.name}
                    </span>
                  ))}
                </div>
              )}

              <button
                type="button"
                data-testid="run-batch-workflow-btn"
                disabled={batchRunning || batchFiles.length === 0 || draftSteps.length === 0}
                onClick={() => void handleRunBatch()}
                className="inline-flex min-h-[42px] items-center gap-2 rounded-md px-4 text-xs font-medium disabled:opacity-40"
                style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-ink)' }}
              >
                <Play className="h-3.5 w-3.5" />
                <span>{batchRunning ? 'Running batch...' : `Run recipe across ${batchFiles.length} file(s)`}</span>
              </button>

              {batchRunning && batchProgress && (
                <p className="font-mono text-xs" style={{ color: 'var(--ink-secondary)' }}>
                  {batchProgress.overallPercent}% · {batchProgress.message}
                </p>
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
                        <Download className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
                        <span>Download</span>
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Optional Cloud AI & Persistence Configuration */}
            <section className="min-w-0 rounded-lg border p-4 sm:p-5 space-y-4" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border)' }} data-testid="optional-ai-panel">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Bot className="h-4 w-4 shrink-0" style={{ color: 'var(--accent)' }} />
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

              <div className="space-y-2 pt-2 border-t" style={{ borderColor: 'var(--border)' }}>
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    aria-label="Document AI task"
                    value={aiTask}
                    onChange={(e) => setAiTask(e.target.value as 'summarize' | 'translate' | 'extract-json')}
                    className="min-h-[36px] w-full sm:w-auto min-w-0 max-w-full rounded-md border px-2.5 text-xs"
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
                  value={aiInputText}
                  onChange={(e) => setAiInputText(e.target.value)}
                  rows={3}
                  placeholder="Paste extracted text to test optional LLM summarization/translation/JSON extraction..."
                  className="w-full rounded-md border p-2.5 font-mono text-xs"
                  style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border)' }}
                />
                {aiError && <p className="text-xs" style={{ color: 'var(--status-cloud-ink)' }}>{aiError}</p>}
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
