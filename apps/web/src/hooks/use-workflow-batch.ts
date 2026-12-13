'use client';

import {
  buildDefaultParams,
  defaultRegistry,
  evaluateLocalGuardrail,
  type PipelineProgressUpdate,
  type WorkerOutputArtifact,
  type WorkflowRecipe,
  type WorkflowStep,
} from '@purna/core';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { fileToStagedItem, type StagedInputItem } from '@/lib/pipe-store';
import { executeRecipeStepsInBrowser } from '@/lib/pipeline-executor';
import { isJobCancelledError, JobCancelledError } from '@/lib/worker-client';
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
  const [batchOutputs, setBatchOutputs] = useState<WorkerOutputArtifact[]>([]);
  const [batchError, setBatchError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);

  const batchAbortRef = useRef<AbortController | null>(null);
  const allTools = useMemo(() => defaultRegistry.listAll(), []);
  const supabaseStatus = useMemo(() => getSupabaseSyncStatus(), []);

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
  }, []);

  const selectRecipe = useCallback((recipe: WorkflowRecipe) => {
    setSelectedId(recipe.id);
    setDraftName(recipe.name);
    setDraftDesc(recipe.description);
    setDraftSteps(recipe.steps);
    setExpandedStepId(null);
    setBatchOutputs([]);
    setBatchError(null);
    setStatusError(null);
  }, []);

  const createNewDraft = useCallback(() => {
    setSelectedId(null);
    setDraftName('New Automation Pipeline');
    setDraftDesc('Custom multi-step batch pipeline');
    setDraftSteps([]);
    setExpandedStepId(null);
    setBatchOutputs([]);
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
      setStatusMsg(`Saved "${saved.name}" cleanly to local IndexedDB.`);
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
    if (picked.length === 0) return;
    try {
      const items = await Promise.all(picked.map((f) => fileToStagedItem(f, 'upload')));
      setBatchFiles((prev) => [...prev, ...items]);
      setBatchError(null);
    } catch (err) {
      setBatchError((err as Error).message || 'Failed to read batch input file.');
    }
  }, []);

  const removeBatchFile = useCallback((id: string) => {
    setBatchFiles((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const handleRunBatch = useCallback(async () => {
    if (batchFiles.length === 0 || draftSteps.length === 0) return;
    const controller = new AbortController();
    batchAbortRef.current = controller;
    setBatchRunning(true);
    setBatchError(null);
    setStatusMsg(null);
    setBatchOutputs([]);

    try {
      const results: WorkerOutputArtifact[] = [];
      for (const item of batchFiles) {
        if (controller.signal.aborted) {
          throw new JobCancelledError('Batch workflow cancelled.');
        }

        const violation = validateBatchItemGuardrails(draftSteps, item);
        if (violation) {
          throw new Error(violation);
        }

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
          signal: controller.signal,
        });
        results.push(...res.finalOutputs);
        setBatchOutputs([...results]);
      }
      setBatchOutputs(results);
    } catch (err) {
      if (isJobCancelledError(err) || controller.signal.aborted) {
        setStatusMsg('Batch workflow run cancelled.');
        return;
      }
      setBatchError((err as Error).message || 'Batch workflow execution failed.');
    } finally {
      batchAbortRef.current = null;
      setBatchRunning(false);
      setBatchProgress(null);
    }
  }, [batchFiles, draftSteps]);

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
