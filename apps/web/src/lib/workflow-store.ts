'use client';

import {
  parseWorkflowRecipeJson,
  serializeWorkflowRecipe,
  WorkflowRecipeSchema,
  type WorkflowRecipe,
} from '@purna/core';

const DB_NAME = 'purna-workflows-v1';
const STORE_NAME = 'recipes';
const LS_FALLBACK_KEY = 'purna-workflow-recipes-fallback';

function openRecipesDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open workflow database'));
  });
}

function readLocalFallback(): WorkflowRecipe[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(LS_FALLBACK_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown[];
    return parsed
      .map((item) => WorkflowRecipeSchema.safeParse(item))
      .filter((r) => r.success)
      .map((r) => r.data);
  } catch {
    return [];
  }
}

function writeLocalFallback(recipes: WorkflowRecipe[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(LS_FALLBACK_KEY, JSON.stringify(recipes));
  } catch {
    // Ignore storage quota or SecurityError in restricted browser modes
  }
}

export async function listWorkflowRecipes(): Promise<WorkflowRecipe[]> {
  try {
    const db = await openRecipesDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => {
        const list = (req.result as unknown[])
          .map((item) => WorkflowRecipeSchema.safeParse(item))
          .filter((r) => r.success)
          .map((r) => r.data)
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
        resolve(list);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return readLocalFallback();
  }
}

export async function saveWorkflowRecipe(recipe: WorkflowRecipe): Promise<WorkflowRecipe> {
  const valid = WorkflowRecipeSchema.parse(recipe);
  try {
    const db = await openRecipesDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(valid);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    const existing = readLocalFallback().filter((r) => r.id !== valid.id);
    writeLocalFallback([valid, ...existing]);
  }
  return valid;
}

export async function deleteWorkflowRecipe(id: string): Promise<void> {
  try {
    const db = await openRecipesDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    writeLocalFallback(readLocalFallback().filter((r) => r.id !== id));
  }
}

export function exportRecipeAsJson(recipe: WorkflowRecipe): string {
  return serializeWorkflowRecipe(recipe);
}

export async function importRecipeFromJson(rawJson: string): Promise<WorkflowRecipe> {
  const recipe = parseWorkflowRecipeJson(rawJson);
  const now = new Date().toISOString();
  return saveWorkflowRecipe({
    ...recipe,
    id: recipe.id || `wf-${Date.now()}`,
    updatedAt: now,
  });
}

export function getSupabaseSyncStatus(): {
  configured: boolean;
  hint: string;
  url?: string;
} {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (url && anonKey) {
    return {
      configured: true,
      url,
      hint: `Supabase sync enabled (${url}).`,
    };
  }
  return {
    configured: false,
    hint: 'Local IndexedDB storage active. Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY (with infra/supabase/workflows.sql) for optional cross-device recipe sync.',
  };
}

export async function syncRecipeToSupabase(recipe: WorkflowRecipe): Promise<{ ok: boolean; message: string }> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) {
    return { ok: false, message: 'Supabase env vars not configured; recipe kept safely in local IndexedDB.' };
  }
  try {
    const res = await fetch(`${url.replace(/\/+$/, '')}/rest/v1/purna_workflow_recipes`, {
      method: 'POST',
      headers: {
        apikey: anonKey,
        Authorization: `Bearer ${anonKey}`,
        'Content-Type': 'application/json',
        Prefer: 'resolution=merge-duplicates',
      },
      body: JSON.stringify({
        id: recipe.id,
        name: recipe.name,
        description: recipe.description,
        recipe_json: recipe,
        updated_at: recipe.updatedAt,
      }),
    });
    if (!res.ok) {
      return { ok: false, message: `Supabase sync failed (HTTP ${res.status}). Local IndexedDB copy preserved.` };
    }
    return { ok: true, message: 'Synced recipe to Supabase cleanly.' };
  } catch (err) {
    return {
      ok: false,
      message: `Supabase sync error (${(err as Error).message || 'network unavailable'}). Local IndexedDB copy preserved.`,
    };
  }
}
