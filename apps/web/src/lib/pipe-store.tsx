'use client';

import {
  detectFileType,
  type DetectedFileInfo,
  type WorkerOutputArtifact,
} from '@purna/core';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';

export interface StagedInputItem {
  id: string;
  name: string;
  size: number;
  detected: DetectedFileInfo;
  bytes?: ArrayBuffer;
  rawText?: string;
  sourceLabel: 'upload' | 'paste' | 'piped';
}

export type ThemeMode = 'light' | 'dark';

const THEME_KEY = 'purna-theme';
const themeListeners = new Set<() => void>();
let memoryTheme: ThemeMode | null = null;

function readThemeSnapshot(): ThemeMode {
  if (typeof window === 'undefined') return 'light';
  try {
    const stored = window.localStorage.getItem(THEME_KEY);
    if (stored === 'dark' || stored === 'light') return stored;
  } catch {
    if (memoryTheme) return memoryTheme;
  }
  if (memoryTheme) return memoryTheme;
  try {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

function subscribeTheme(listener: () => void): () => void {
  themeListeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === THEME_KEY) listener();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    themeListeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

function writeThemeSnapshot(next: ThemeMode): void {
  memoryTheme = next;
  try {
    window.localStorage.setItem(THEME_KEY, next);
  } catch {
    // Ignore restricted storage errors (e.g. private browsing / blocked storage)
  }
  document.documentElement.classList.toggle('dark', next === 'dark');
  for (const listener of themeListeners) {
    listener();
  }
}

export interface RecordedChainStep {
  id: string;
  toolId: string;
  label: string;
  params: Record<string, unknown>;
}

interface PipeContextValue {
  theme: ThemeMode;
  toggleTheme: () => void;
  commandOpen: boolean;
  setCommandOpen: (open: boolean) => void;
  pipeNonce: number;
  stageForTool: (toolId: string, items: StagedInputItem[]) => void;
  peekStagedForTool: (toolId: string) => StagedInputItem[] | null;
  clearStagedForTool: (toolId: string) => void;
  sessionChain: RecordedChainStep[];
  recordCompletedStep: (toolId: string, label: string, params: Record<string, unknown>) => void;
  resetSessionChain: () => void;
}

const PipeContext = createContext<PipeContextValue | null>(null);

export async function fileToStagedItem(
  file: File,
  sourceLabel: 'upload' | 'piped' = 'upload',
): Promise<StagedInputItem> {
  const buffer = await file.arrayBuffer();
  const detected = detectFileType(new Uint8Array(buffer), file.name);
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    name: file.name,
    size: file.size,
    detected,
    bytes: buffer,
    sourceLabel,
  };
}

export function rawTextToStagedItem(
  text: string,
  name = 'snippet.txt',
  sourceLabel: 'paste' | 'piped' = 'paste',
): StagedInputItem {
  const encoded = new TextEncoder().encode(text);
  const detected = detectFileType(encoded, name);
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    name: detected.extension !== 'txt' && name === 'snippet.txt' ? `snippet.${detected.extension}` : name,
    size: encoded.byteLength,
    detected,
    bytes: encoded.buffer,
    rawText: text,
    sourceLabel,
  };
}

export function artifactToStagedItem(artifact: WorkerOutputArtifact): StagedInputItem {
  const bytesCopy = artifact.bytes ? artifact.bytes.slice(0) : new ArrayBuffer(0);
  const view = new Uint8Array(bytesCopy);
  const detected = detectFileType(view, artifact.filename);
  const effectiveDetected: DetectedFileInfo =
    detected.confidence === 'fallback' && artifact.mime
      ? { ...detected, mime: artifact.mime }
      : detected;

  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    name: artifact.filename,
    size: view.byteLength,
    detected: effectiveDetected,
    bytes: bytesCopy,
    sourceLabel: 'piped',
  };
}

export function PipeProvider({ children }: { children: ReactNode }) {
  const theme = useSyncExternalStore<ThemeMode>(
    subscribeTheme,
    readThemeSnapshot,
    () => 'light',
  );
  const [commandOpen, setCommandOpen] = useState(false);
  const [pipeNonce, setPipeNonce] = useState(0);
  const [sessionChain, setSessionChain] = useState<RecordedChainStep[]>([]);
  const pendingByToolRef = useRef<Map<string, StagedInputItem[]>>(new Map());

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
  }, [theme]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setCommandOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const toggleTheme = useCallback(() => {
    const next: ThemeMode = theme === 'light' ? 'dark' : 'light';
    writeThemeSnapshot(next);
  }, [theme]);

  const stageForTool = useCallback((toolId: string, items: StagedInputItem[]) => {
    pendingByToolRef.current.set(toolId, items);
    setPipeNonce((n) => n + 1);
  }, []);

  const peekStagedForTool = useCallback((toolId: string) => {
    return pendingByToolRef.current.get(toolId) ?? null;
  }, []);

  const clearStagedForTool = useCallback((toolId: string) => {
    pendingByToolRef.current.delete(toolId);
  }, []);

  const recordCompletedStep = useCallback(
    (toolId: string, label: string, params: Record<string, unknown>) => {
      setSessionChain((prev) => [
        ...prev.slice(-14),
        {
          id: `step-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          toolId,
          label,
          params: { ...params },
        },
      ]);
    },
    [],
  );

  const resetSessionChain = useCallback(() => {
    setSessionChain([]);
  }, []);

  const value = useMemo<PipeContextValue>(
    () => ({
      theme,
      toggleTheme,
      commandOpen,
      setCommandOpen,
      pipeNonce,
      stageForTool,
      peekStagedForTool,
      clearStagedForTool,
      sessionChain,
      recordCompletedStep,
      resetSessionChain,
    }),
    [
      theme,
      toggleTheme,
      commandOpen,
      pipeNonce,
      stageForTool,
      peekStagedForTool,
      clearStagedForTool,
      sessionChain,
      recordCompletedStep,
      resetSessionChain,
    ],
  );

  return <PipeContext.Provider value={value}>{children}</PipeContext.Provider>;
}

export function usePipeStore(): PipeContextValue {
  const ctx = useContext(PipeContext);
  if (!ctx) {
    throw new Error('usePipeStore must be used inside PipeProvider.');
  }
  return ctx;
}
