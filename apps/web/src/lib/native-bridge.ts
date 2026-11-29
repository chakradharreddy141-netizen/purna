'use client';

import type { WorkerOutputArtifact } from '@purna/core';
import { downloadArtifact } from '@/lib/worker-client';

export interface NativeRuntimeInfo {
  platform: 'web' | 'capacitor' | 'tauri';
  detectedBinaries?: Record<string, boolean>;
}

interface TauriWindow extends Window {
  __TAURI_INTERNALS__?: {
    invoke?: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  };
}

interface CapacitorWindow extends Window {
  Capacitor?: {
    isNativePlatform?: () => boolean;
    Plugins?: {
      Share?: {
        share?: (opts: { title?: string; text?: string; url?: string }) => Promise<void>;
      };
      Filesystem?: {
        writeFile?: (opts: { path: string; data: string; directory?: string }) => Promise<{ uri: string }>;
      };
    };
  };
}

export async function detectNativeRuntime(): Promise<NativeRuntimeInfo> {
  if (typeof window === 'undefined') return { platform: 'web' };

  const tauriWin = window as TauriWindow;
  if (tauriWin.__TAURI_INTERNALS__?.invoke) {
    try {
      const detected = await tauriWin.__TAURI_INTERNALS__.invoke<Record<string, boolean>>(
        'detect_native_binaries',
      );
      return { platform: 'tauri', detectedBinaries: detected };
    } catch {
      return { platform: 'tauri' };
    }
  }

  const capWin = window as CapacitorWindow;
  if (capWin.Capacitor?.isNativePlatform?.()) {
    return { platform: 'capacitor' };
  }

  return { platform: 'web' };
}

export async function runDesktopNativeCommand<T = unknown>(
  command: 'detect_native_binaries' | 'run_native_ffmpeg' | 'run_native_7z' | 'batch_convert_folder',
  args?: Record<string, unknown>,
): Promise<T> {
  if (typeof window === 'undefined') {
    throw new Error('Desktop native commands are only available in the Tauri desktop runtime.');
  }
  const tauriWin = window as TauriWindow;
  if (!tauriWin.__TAURI_INTERNALS__?.invoke) {
    throw new Error('Tauri runtime is not active in this browser session.');
  }
  return tauriWin.__TAURI_INTERNALS__.invoke<T>(command, args);
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/**
 * Save or share output via Capacitor Share/Filesystem when packaged for mobile,
 * or standard browser Blob download / Web Share on desktop/mobile web.
 */
export async function shareOrDownloadArtifact(artifact: WorkerOutputArtifact): Promise<'shared' | 'downloaded'> {
  if (typeof window === 'undefined' || !artifact.bytes) {
    downloadArtifact(artifact);
    return 'downloaded';
  }

  const capWin = window as CapacitorWindow;
  const fsPlugin = capWin.Capacitor?.Plugins?.Filesystem;
  const sharePlugin = capWin.Capacitor?.Plugins?.Share;

  if (capWin.Capacitor?.isNativePlatform?.() && fsPlugin?.writeFile && sharePlugin?.share) {
    const base64 = uint8ToBase64(new Uint8Array(artifact.bytes));
    const saved = await fsPlugin.writeFile({
      path: artifact.filename,
      data: base64,
      directory: 'CACHE',
    });
    await sharePlugin.share({
      title: artifact.filename,
      url: saved.uri,
    });
    return 'shared';
  }

  downloadArtifact(artifact);
  return 'downloaded';
}
