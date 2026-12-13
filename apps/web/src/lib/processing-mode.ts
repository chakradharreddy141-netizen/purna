import { useSyncExternalStore } from 'react';

const key = 'purna.local-only.v1';
const changed = 'purna:mode-change';
let temporary: boolean | undefined;

export function localOnlyEnabled(): boolean {
  if (typeof window === 'undefined') return true;
  try { return temporary ?? (window.localStorage.getItem(key) !== 'off'); }
  catch { return temporary ?? true; }
}

export function setLocalOnly(value: boolean): void {
  try {
    window.localStorage.setItem(key, value ? 'on' : 'off');
    temporary = undefined;
  } catch { temporary = value; }
  window.dispatchEvent(new Event(changed));
}

function subscribe(update: () => void) {
  window.addEventListener(changed, update);
  window.addEventListener('storage', update);
  return () => {
    window.removeEventListener(changed, update);
    window.removeEventListener('storage', update);
  };
}

export function useLocalOnly() {
  return useSyncExternalStore(subscribe, localOnlyEnabled, () => true);
}
