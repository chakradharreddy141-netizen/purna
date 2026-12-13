import { afterEach, expect, it, vi } from 'vitest';
import { localOnlyEnabled, setLocalOnly } from '../lib/processing-mode';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
it('defaults to device processing and supports switching back', () => {
  const store = new Map<string, string>();
  const tab = Object.assign(new EventTarget(), { localStorage: {
    getItem: (key: string) => store.get(key), setItem: (k: string, v: string) => store.set(k, v),
  }});
  vi.stubGlobal('window', tab);
  expect(localOnlyEnabled()).toBe(true);
  setLocalOnly(false);
  expect(localOnlyEnabled()).toBe(false);
  setLocalOnly(true);
  expect(localOnlyEnabled()).toBe(true);
});

it('does not submit cloud jobs in local-only mode', async () => {
  vi.stubGlobal('window', { localStorage: { getItem: () => 'on' } });
  const remote = vi.fn();
  vi.doMock('../lib/cloud-client', () => ({ isCloudApiConfigured: () => true, runCloudToolJob: remote }));
  const { runCloudJobWithFallback } = await import('../lib/cloud-fallback');
  await expect(runCloudJobWithFallback({jobId:'a', toolId:'cloud-unavailable', inputs: [
    {id:'i',name:'a.txt',mime:'text/plain',bytes:new ArrayBuffer(1)}
  ],params:{}})).rejects.toThrow(/Local only/);
  expect(remote).not.toHaveBeenCalled();
  vi.doUnmock('../lib/cloud-client');
});
