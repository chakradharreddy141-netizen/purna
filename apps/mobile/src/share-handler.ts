/**
 * Bridges Android/iOS OS Share Sheet file intents into Purna's Web workbench.
 * Uses runtime detection on `window.Capacitor` so it compiles cleanly without forcing
 * native Capacitor binaries to be present during Web-only CI builds.
 */

export interface SharedIntentPayload {
  uri: string;
  name?: string;
  mimeType?: string;
}

interface CapacitorRuntime {
  isNativePlatform?: () => boolean;
  Plugins?: {
    App?: {
      addListener?: (
        eventName: 'appUrlOpen',
        listener: (event: { url: string }) => void,
      ) => Promise<{ remove: () => Promise<void> }>;
    };
    Filesystem?: {
      readFile?: (opts: { path: string }) => Promise<{ data: string }>;
    };
  };
}

function base64ToUint8Array(base64: string): Uint8Array {
  const clean = base64.includes(',') ? (base64.split(',').pop() ?? '') : base64;
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function inferFilename(uri: string, fallback = 'shared-file.bin'): string {
  try {
    const decoded = decodeURIComponent(uri);
    const segment = decoded.split(/[\\/]/).pop();
    if (segment && segment.trim().length > 0) {
      return segment.split('?')[0] ?? fallback;
    }
  } catch {
    // Fallback cleanly if URI cannot be decoded.
  }
  return fallback;
}

export async function readSharedUriAsFile(payload: SharedIntentPayload): Promise<File | null> {
  if (typeof window === 'undefined') return null;
  const cap = (window as Window & { Capacitor?: CapacitorRuntime }).Capacitor;
  const readFile = cap?.Plugins?.Filesystem?.readFile;
  if (!cap?.isNativePlatform?.() || !readFile) {
    return null;
  }

  const res = await readFile({ path: payload.uri });
  const bytes = base64ToUint8Array(res.data);
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const filename = payload.name || inferFilename(payload.uri);
  return new File([buffer], filename, { type: payload.mimeType || 'application/octet-stream' });
}

export async function subscribeToMobileShareIntents(
  onFilesReceived: (files: File[]) => void,
): Promise<() => void> {
  if (typeof window === 'undefined') return () => {};
  const cap = (window as Window & { Capacitor?: CapacitorRuntime }).Capacitor;
  const addListener = cap?.Plugins?.App?.addListener;
  if (!cap?.isNativePlatform?.() || !addListener) {
    return () => {};
  }

  const handle = await addListener('appUrlOpen', async (event) => {
    if (!event?.url) return;
    if (event.url.startsWith('content://') || event.url.startsWith('file://')) {
      const file = await readSharedUriAsFile({ uri: event.url });
      if (file) onFilesReceived([file]);
    }
  });

  return () => {
    void handle.remove();
  };
}
