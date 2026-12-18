import { defaultConversionGraph } from '@purna/core';
import { useMemo, useSyncExternalStore } from 'react';

export interface FormatPair {
  from: string;
  to: string;
}

const key = 'purna.pinned-conversion.v1';
const changed = 'purna:pin-change';

function isLocalRoute(from: string, to: string): boolean {
  if (!from || !to || from === to) return false;
  const route = defaultConversionGraph.findShortestPath(from, to, {
    allowCloud: false, executableOnly: true,
  });
  return !!route?.hops.length && !route.requiresCloud;
}

export function parsePin(value: string | null): FormatPair | null {
  if (!value) return null;
  try {
    const { from, to } = JSON.parse(value);
    if (typeof from !== 'string' || typeof to !== 'string' || !isLocalRoute(from, to)) return null;
    return { from, to };
  } catch {
    return null;
  }
}

// Always store an allowlist of fields, even if a caller passes a larger object.
export function savePin(pair: FormatPair | null): boolean {
  try {
    if (pair) {
      const { from, to } = pair;
      if (!isLocalRoute(from, to)) return false;
      window.localStorage.setItem(key, JSON.stringify({ from, to }));
    } else {
      window.localStorage.removeItem(key);
    }
    window.dispatchEvent(new Event(changed));
    return true;
  } catch {
    return false;
  }
}

function readPin() {
  try { return window.localStorage.getItem(key); }
  catch { return null; }
}

function subscribe(update: () => void) {
  window.addEventListener('storage', update);
  window.addEventListener(changed, update);
  return () => {
    window.removeEventListener('storage', update);
    window.removeEventListener(changed, update);
  };
}

export function usePinnedConversion() {
  const value = useSyncExternalStore(subscribe, readPin, () => null);
  return useMemo(() => parsePin(value), [value]);
}
