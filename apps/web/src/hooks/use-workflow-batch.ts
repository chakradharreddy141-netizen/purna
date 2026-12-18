'use client';

import {
  buildDefaultParams,
  defaultRegistry,
  evaluateLocalGuardrail,
  type PipelineProgressUpdate,
  type WorkflowRecipe,
  type WorkflowStep,
} from '@purna/core';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { fileToStagedItem, type StagedInputItem } from '@/lib/pipe-store';
import { executeRecipeStepsInBrowser } from '@/lib/pipeline-executor';
import { imageRecipe, type imagePresets, runBatch, type BatchRow } from '@/lib/batch-runner';
import { usePipeStore } from '@/lib/pipe-store';
import { localOnlyEnabled } from '@/lib/processing-mode';
import {
  deleteWorkflowRecipe,
  exportRecipeAsJson,
  getSupabaseSyncStatus,
  importRecipeFromJson,
  listWorkflowRecipes,
  saveWorkflowRecipe,
  syncRecipeToSupabase,
} from '@/lib/workflow-store';

/** Validate whether a batch input file fits within local browser guardrails for every step. */
export function validateBatchItemGuardrails(
  steps: WorkflowStep[],
  item: Pick<StagedInputItem, 'name' | 'size'>,
): string | null {
  for (const step of steps) {
    const tool = defaultRegistry.getById(step.toolId);
    if (tool && tool.engineTarget !== 'cloud-queue') {
      const guardrail = evaluateLocalGuardrail(tool, item.size, false);
      if (guardrail.recommendedMode === 'cloud-recommended') {
        return `${item.name}: ${guardrail.reason}`;
      }
    }
  }
  return null;
}

/** Return a reordered copy of workflow steps after shifting one item up or down. */
export function reorderWorkflowSteps(
  steps: WorkflowStep[],
  idx: number,
  delta: -1 | 1,
): WorkflowStep[] {
  const target = idx + delta;
  if (target < 0 || target >= steps.length) return steps;
  const next = [...steps];
  const [moved] = next.splice(idx, 1);
  if (moved) next.splice(target, 0, moved);
  return next;
}

/** Build a normalized WorkflowRecipe payload from builder draft fields. */
export function buildWorkflowRecipePayload(options: {
  id?: string | null;
  existingCreatedAt?: string;
  name: string;
  description: string;
  steps: WorkflowStep[];
  now?: string;
  fallbackName?: string;
}): WorkflowRecipe {
  const now = options.now ?? new Date().toISOString();
  return {
    id: options.id || `wf-${Date.now()}`,
    name: options.name.trim() || options.fallbackName || 'Untitled Workflow',
    description: options.description.trim(),
    createdAt: options.existingCreatedAt ?? now,
    updatedAt: now,
    steps: options.steps,
  };
}

/** Manage saved workflow recipes, builder steps, Supabase sync, and batch replay execution. */
export function useWorkflowBatch() {
  const [recipes, setRecipes] = useState<WorkflowRecipe[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('');
  const [draftDesc, setDraftDesc] = useState('');
  const [draftSteps, setDraftSteps] = useState<WorkflowStep[]>([]);
  const [expandedStepId, setExpandedStepId] = useState<string | null>(null);
  const [stepToAdd, setStepToAdd] = useState('data-formatter');

  const [batchFiles, setBatchFiles] = useState<StagedInputItem[]>([]);
  const [batchRunning, setBatchRunning] = useState(false);
  const [batchProgress, setBatchProgress] = useState<PipelineProgressUpdate | null>(null);
  const { peekStagedForTool, clearStagedForTool } = usePipeStore();
  const [reading, setReading] = useState(false);
  const [run, setRun] = useState<{
    items: StagedInputItem[];
    steps: WorkflowStep[];
    rows: Record<string, BatchRow>;
  } | null>(null);
  const rows = run?.items === batchFiles && run.steps === draftSteps ? run.rows : {};
  const batchOutputs = batchFiles.flatMap(item => {
    const row = rows[item.id];
    return row?.state === 'ready' ? row.files : [];
  });
  const [batchError, setBatchError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);

  const batchAbortRef = useRef<AbortController | null>(null);
  const allTools = useMemo(() => defaultRegistry.listAll(), []);
  const supabaseStatus = useMemo(() => getSupabaseSyncStatus(), []);

  const choosePreset = useCallback((type: keyof typeof imagePresets) => {
    const recipe = imageRecipe(type);
    setSelectedId(null);
    setDraftName(recipe.name);
    setDraftDesc('');
    setDraftSteps(recipe.steps);
    setExpandedStepId(null);
    setStatusMsg(null);
    setBatchError(null);
    setStatusError(null);
    setRun(null);
  }, []);

  useEffect(() => () => { batchAbortRef.current?.abort(); }, []);

  const loadRecipes = useCallback(
    async (preferredSelectedId: string | null | undefined = selectedId) => {
      const list = await listWorkflowRecipes();
      setRecipes(list);

      const match = preferredSelectedId ? list.find((r) => r.id === preferredSelectedId) : undefined;
      if (match) {
        setSelectedId(match.id);
        return;
      }

      if (list.length > 0 && !preferredSelectedId) {
        const first = list[0]!;
        setSelectedId(first.id);
        setDraftName(first.name);
        setDraftDesc(first.description);
        setDraftSteps(first.steps);
        setExpandedStepId(null);
      } else if (list.length === 0) {
        setSelectedId(null);
        setDraftName('');
        setDraftDesc('');
        setDraftSteps([]);
        setExpandedStepId(null);
      }
    },
    [selectedId],
  );

  useEffect(() => {
    let active = true;
    void listWorkflowRecipes()
      .then((list) => {
        if (!active) return;
        setRecipes(list);
        if (window.location.hash === '#images') {
          choosePreset('web');
          const incoming = peekStagedForTool('image-batch');
          if (incoming) {
            setBatchFiles(incoming);
            clearStagedForTool('image-batch');
          }
          window.history.replaceState(window.history.state, '', window.location.pathname);
          return;
        }
        if (list.length > 0) {
          const first = list[0]!;
          setSelectedId((prev) => prev ?? first.id);
          setDraftName((prev) => prev || first.name);
          setDraftDesc((prev) => prev || first.description);
          setDraftSteps((prev) => (prev.length > 0 ? prev : first.steps));
        }
      })
      .catch(() => {
        if (active) {
          setStatusError('Unable to load saved workflow recipes from local browser storage.');
        }
      });
    return () => {
      active = false;
    };
  }, [peekStagedForTool, clearStagedForTool, choosePreset]);

  const selectRecipe = useCallback((recipe: WorkflowRecipe) => {
    setSelectedId(recipe.id);
    setDraftName(recipe.name);
    setDraftDesc(recipe.description);
    setDraftSteps(recipe.steps);
    setExpandedStepId(null);
    setRun(null);
    setBatchError(null);
    setStatusError(null);
  }, []);

  const createNewDraft = useCallback(() => {
    setSelectedId(null);
    setDraftName('New workflow');
    setDraftDesc('');
    setDraftSteps([]);
    setExpandedStepId(null);
    setRun(null);
    setBatchError(null);
    setStatusMsg(null);
    setStatusError(null);
  }, []);

  const addStep = useCallback(() => {
    const tool = defaultRegistry.getById(stepToAdd);
    if (!tool) return;
    const stepId = `step-${Date.now()}-${draftSteps.length}`;
    setDraftSteps((prev) => [
      ...prev,
      {
        id: stepId,
        toolId: tool.id,
        label: tool.name,
        params: buildDefaultParams(tool),
      },
    ]);
    if (tool.parameterSchema.length > 0) {
      setExpandedStepId(stepId);
    }
  }, [stepToAdd, draftSteps.length]);

  const updateStepParam = useCallback((stepId: string, key: string, value: unknown) => {
    setDraftSteps((prev) =>
      prev.map((step) =>
        step.id === stepId
          ? { ...step, params: { ...(step.params ?? {}), [key]: value } }
          : step,
      ),
    );
  }, []);

  const moveStep = useCallback((idx: number, delta: -1 | 1) => {
    setDraftSteps((prev) => reorderWorkflowSteps(prev, idx, delta));
  }, []);

  const removeStep = useCallback((stepId: string) => {
    setExpandedStepId((curr) => (curr === stepId ? null : curr));
    setDraftSteps((prev) => prev.filter((s) => s.id !== stepId));
  }, []);

  const handleSave = useCallback(async () => {
    if (draftSteps.length === 0) return;
    setStatusError(null);
    setStatusMsg(null);
    try {
      const id = selectedId || `wf-${Date.now()}`;
      const existing = recipes.find((r) => r.id === id);
      const saved = await saveWorkflowRecipe(
        buildWorkflowRecipePayload({
          id,
          existingCreatedAt: existing?.createdAt,
          name: draftName,
          description: draftDesc,
          steps: draftSteps,
        }),
      );
      setSelectedId(saved.id);
      await loadRecipes(saved.id);
      const stored = (await listWorkflowRecipes()).some(item => item.id === saved.id && item.updatedAt === saved.updatedAt);
      if (!stored) throw new Error('Browser storage unavailable. Export the workflow to keep your changes.');
      setStatusMsg(`Saved “${saved.name}” on this device.`);
    } catch (err) {
      setStatusError((err as Error).message || 'Failed to save workflow recipe.');
    }
  }, [draftDesc, draftName, draftSteps, loadRecipes, recipes, selectedId]);

  const handleDelete = useCallback(
    async (id: string) => {
      setStatusError(null);
      setStatusMsg(null);
      try {
        await deleteWorkflowRecipe(id);
        const nextSelectedId = selectedId === id ? null : selectedId;
        if (selectedId === id) {
          setSelectedId(null);
          setDraftName('');
          setDraftDesc('');
          setDraftSteps([]);
          setExpandedStepId(null);
        }
        await loadRecipes(nextSelectedId);
        setStatusMsg('Deleted workflow recipe.');
      } catch (err) {
        setStatusError((err as Error).message || 'Failed to delete workflow recipe.');
      }
    },
    [loadRecipes, selectedId],
  );

  const handleExport = useCallback(() => {
    if (draftSteps.length === 0) return;
    const json = exportRecipeAsJson(
      buildWorkflowRecipePayload({
        id: selectedId,
        name: draftName,
        description: draftDesc,
        steps: draftSteps,
        fallbackName: 'Exported Workflow',
      }),
    );
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(draftName.trim() || 'workflow').toLowerCase().replace(/[^a-z0-9]+/g, '-')}.purna-workflow.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, [draftDesc, draftName, draftSteps, selectedId]);

  const handleImportFile = useCallback(
    async (files: FileList | null) => {
      const f = files?.[0];
      if (!f) return;
      setStatusError(null);
      setStatusMsg(null);
      try {
        const text = await f.text();
        const imported = await importRecipeFromJson(text);
        await loadRecipes(imported.id);
        selectRecipe(imported);
        setStatusMsg(`Imported "${imported.name}" (${imported.steps.length} steps).`);
      } catch (err) {
        setStatusError((err as Error).message || 'Invalid workflow recipe JSON file.');
      }
    },
    [loadRecipes, selectRecipe],
  );

  const handleSyncSelected = useCallback(() => {
    if (!selectedId) return;
    const recipe = recipes.find((x) => x.id === selectedId);
    if (!recipe) return;
    setStatusError(null);
    void syncRecipeToSupabase(recipe)
      .then((res) => {
        if (res.ok) setStatusMsg(res.message);
        else setStatusError(res.message);
      })
      .catch((err) => {
        setStatusError((err as Error).message || 'Supabase sync failed.');
      });
  }, [recipes, selectedId]);

  const handleAddBatchFiles = useCallback(async (files: FileList | null) => {
    const picked = Array.from(files ?? []);
    if (!picked.length || batchAbortRef.current || reading) return;
    const total = [...batchFiles, ...picked].reduce((sum, item) => sum + item.size, 0);
    const limit = window.matchMedia('(pointer: coarse)').matches ? 50 : 200;
    if (total > limit * 1024 ** 2 || batchFiles.length + picked.length > 50) {
      setBatchError(`Split this batch into groups of up to 50 files and ${limit} MB.`);
      return;
    }
    setReading(true);
    try {
      const items: StagedInputItem[] = [];
      for (const file of picked) items.push(await fileToStagedItem(file, 'upload'));
      setBatchFiles(prev => [...prev, ...items]);
      setBatchError(null);
      setRun(null);
    } catch {
      setBatchError('Could not read these files. Check that they are available on this device.');
    } finally {
      setReading(false);
    }
  }, [batchFiles, reading]);

  const removeBatchFile = useCallback((id: string) => {
    if (batchAbortRef.current) return;
    const items = batchFiles.filter(item => item.id !== id);
    setBatchFiles(items);
    setRun(prev => {
      if (!prev || prev.items !== batchFiles || !items.length) return null;
      const kept = { ...prev.rows };
      delete kept[id];
      return { ...prev, items, rows: kept };
    });
    setBatchError(null);
  }, [batchFiles]);

  const handleRunBatch = async (retryId?: string) => {
    if (batchAbortRef.current || reading || !batchFiles.length || !draftSteps.length) return;
    const items = retryId ? batchFiles.filter(file => file.id === retryId) : batchFiles;
    const limit = window.matchMedia('(pointer: coarse)').matches ? 50 : 200;
    if (batchFiles.length > 50 || batchFiles.reduce((sum, f) => sum + f.size, 0) > limit * 1024 ** 2) {
      setBatchError(`Split this batch into groups of up to 50 files and ${limit} MB.`);
      return;
    }
    const cloud = draftSteps.some(step => defaultRegistry.getById(step.toolId)?.engineTarget === 'cloud-queue');
    if (cloud && localOnlyEnabled()) {
      setBatchError('This workflow includes a cloud step. Remove it to continue locally.');
      return;
    }
    const controller = new AbortController();
    batchAbortRef.current = controller;
    setBatchRunning(true);
    setBatchError(null);
    setStatusMsg(null);
    setRun({ items: batchFiles, steps: draftSteps, rows: retryId ? rows : {} });
    try {
      await runBatch(items, controller.signal, async (item, index) => {
        const violation = validateBatchItemGuardrails(draftSteps, item);
        if (violation) throw new Error(violation);
        const first = defaultRegistry.getById(draftSteps[0]!.toolId);
        if (first?.domain === 'images' && first.id === 'image-resize' &&
            !first.acceptedInputs.includes(item.detected.mime)) {
          throw new Error('Choose a PNG, JPEG, WebP or AVIF image.');
        }
        const result = await executeRecipeStepsInBrowser({
          steps: draftSteps.map(({ toolId, label, params }) => ({ toolId, label, params })),
          initialInputs: [{ id: item.id, name: item.name, mime: item.detected.mime,
            bytes: item.bytes, rawText: item.rawText }],
          onProgress: (update) => setBatchProgress({
            ...update,
            overallPercent: Math.round((index * 100 + update.overallPercent) / items.length),
            message: `File ${index + 1} of ${items.length} · ${update.message}`,
          }),
          signal: controller.signal,
        });
        return result.finalOutputs;
      }, (id, row) => setRun(prev => prev && ({ ...prev, rows: { ...prev.rows, [id]: row } })));
      if (controller.signal.aborted) setStatusMsg('Cancelled. Completed files are still available.');
    } finally {
      batchAbortRef.current = null;
      setBatchRunning(false);
      setBatchProgress(null);
    }
  };

  const handleCancelBatch = useCallback(() => {
    batchAbortRef.current?.abort();
  }, []);

  return {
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
    rows,
    reading,
    choosePreset,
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
  };
}
