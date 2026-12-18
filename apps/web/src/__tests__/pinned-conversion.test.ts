import { afterEach, expect, it, vi } from 'vitest';
import { parsePin, savePin } from '../lib/pinned-conversion';

const pair = { from: 'image/png', to: 'image/webp' };

afterEach(() => vi.unstubAllGlobals());

it('persists only the input and output formats and supports removal', () => {
  const store = new Map<string, string>();
  vi.stubGlobal('window', Object.assign(new EventTarget(), { localStorage: {
    setItem: (key: string, value: string) => store.set(key, value),
    removeItem: (key: string) => store.delete(key),
  }}));
  const input = { ...pair, file: 'private.png', allowCloud: true };
  expect(savePin(input)).toBe(true);
  const value = [...store.values()][0]!;
  expect(JSON.parse(value)).toEqual(pair);
  expect(parsePin(value)).toEqual(pair);
  expect(savePin(null)).toBe(true);
  expect(store.size).toBe(0);
});

it('ignores damaged preferences and unavailable routes', () => {
  expect(parsePin('{')).toBeNull();
  expect(parsePin('null')).toBeNull();
  expect(parsePin(JSON.stringify({ from: 'image/png', to: 'unknown' }))).toBeNull();
  expect(parsePin(JSON.stringify({ from: 'image/png', to: 'image/png' }))).toBeNull();
});

it('never claims a pin was saved when storage is blocked', () => {
  vi.stubGlobal('window', { get localStorage() { throw new Error('blocked'); } });
  expect(savePin(pair)).toBe(false);
});
