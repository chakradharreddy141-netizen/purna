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

const RECENT_TOOLS_KEY = 'purna-recent-tools';
const MAX_RECENT_TOOLS = 6;
const EMPTY_RECENT: string[] = [];
const recentListeners = new Set<() => void>();
let memoryRecent: string[] = EMPTY_RECENT;
let cachedRecentRaw: string | null = null;
let cachedRecentList: string[] = EMPTY_RECENT;

function readRecentSnapshot(): string[] {
  if (typeof window === 'undefined') return EMPTY_RECENT;
  try {
    const raw = window.localStorage.getItem(RECENT_TOOLS_KEY);
    if (raw === cachedRecentRaw) return cachedRecentList;
    cachedRecentRaw = raw;
    if (!raw) {
      cachedRecentList = EMPTY_RECENT;
      return EMPTY_RECENT;
    }
    const parsed: unknown = JSON.parse(raw);
    cachedRecentList = Array.isArray(parsed)
      ? parsed.filter((id): id is string => typeof id === 'string').slice(0, MAX_RECENT_TOOLS)
      : EMPTY_RECENT;
    return cachedRecentList;
  } catch {
    return memoryRecent;
  }
}

function subscribeRecent(listener: () => void): () => void {
  recentListeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === RECENT_TOOLS_KEY) listener();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    recentListeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

function writeRecentTool(toolId: string): void {
  const current = readRecentSnapshot();
  if (current[0] === toolId) return;
  const next = [toolId, ...current.filter((id) => id !== toolId)].slice(0, MAX_RECENT_TOOLS);
  memoryRecent = next;
  const serialized = JSON.stringify(next);
  cachedRecentRaw = serialized;
  cachedRecentList = next;
  try {
    window.localStorage.setItem(RECENT_TOOLS_KEY, serialized);
  } catch {
    // Ignore restricted storage errors (e.g. private browsing / blocked storage)
  }
  for (const listener of recentListeners) {
    listener();
  }
}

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
  activeHomeFiles: StagedInputItem[];
  setActiveHomeFiles: (items: StagedInputItem[]) => void;
  pipeNonce: number;
  stageForTool: (toolId: string, items: StagedInputItem[]) => void;
  peekStagedForTool: (toolId: string) => StagedInputItem[] | null;
  clearStagedForTool: (toolId: string) => void;
  sessionChain: RecordedChainStep[];
  recordCompletedStep: (toolId: string, label: string, params: Record<string, unknown>) => void;
  resetSessionChain: () => void;
  recentToolIds: string[];
  recordRecentTool: (toolId: string) => void;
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
  const recentToolIds = useSyncExternalStore<string[]>(
    subscribeRecent,
    readRecentSnapshot,
    () => EMPTY_RECENT,
  );
  const [commandOpen, setCommandOpen] = useState(false);
  const [activeHomeFiles, setActiveHomeFiles] = useState<StagedInputItem[]>([]);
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

  const recordRecentTool = useCallback((toolId: string) => {
    writeRecentTool(toolId);
  }, []);

  const value = useMemo<PipeContextValue>(
    () => ({
      theme,
      toggleTheme,
      commandOpen,
      setCommandOpen,
      activeHomeFiles,
      setActiveHomeFiles,
      pipeNonce,
      stageForTool,
      peekStagedForTool,
      clearStagedForTool,
      sessionChain,
      recordCompletedStep,
      resetSessionChain,
      recentToolIds,
      recordRecentTool,
    }),
    [
      theme,
      toggleTheme,
      commandOpen,
      activeHomeFiles,
      pipeNonce,
      stageForTool,
      peekStagedForTool,
      clearStagedForTool,
      sessionChain,
      recordCompletedStep,
      resetSessionChain,
      recentToolIds,
      recordRecentTool,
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
