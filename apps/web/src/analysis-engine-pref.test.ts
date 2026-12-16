// The analysis boards remember whether the local engine was on (one key, per
// browser): a refresh, an in-place import and Back/Forward all re-seed the
// board with the engine as the reader left it. happy-dom cannot run the
// engine, so the review mount is replaced with a stub that records the
// `localEngine` config each seed receives.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const seeds: Array<{ enabled: boolean; onToggle(on: boolean): void } | undefined> = [];

vi.mock('./review/xiangqi-review.js', () => ({
  mountXiangqiReview: (
    root: HTMLElement,
    config: { localEngine?: { enabled: boolean; onToggle(on: boolean): void } },
  ) => {
    seeds.push(config.localEngine);
    root.append(document.createElement('section'));
    return { destroy: () => {} };
  },
}));

vi.mock('./review/jungle-review.js', () => ({
  mountJungleReview: (
    root: HTMLElement,
    config: { localEngine?: { enabled: boolean; onToggle(on: boolean): void } },
  ) => {
    seeds.push(config.localEngine);
    root.append(document.createElement('section'));
    return { destroy: () => {} };
  },
}));

const { readAnalysisEngineOn, writeAnalysisEngineOn } = await import(
  './review/engine/analysis-engine-pref.js'
);
const { mountXiangqiAnalysisPage } = await import('./xiangqi-analysis-page.js');
const { mountVariantAnalysisPage } = await import('./variant-analysis.js');

const storage = new Map<string, string>();
Object.defineProperty(window, 'localStorage', {
  configurable: true,
  value: {
    get length() {
      return storage.size;
    },
    clear: () => storage.clear(),
    getItem: (key: string) => storage.get(key) ?? null,
    key: (index: number) => [...storage.keys()][index] ?? null,
    removeItem: (key: string) => void storage.delete(key),
    setItem: (key: string, value: string) => void storage.set(key, value),
  } satisfies Storage,
});

beforeEach(() => {
  storage.clear();
  seeds.length = 0;
  window.history.pushState({}, '', '/analysis/xiangqi');
});
afterEach(() => {
  document.body.replaceChildren();
});

describe('analysis engine preference', () => {
  it('is off on a first visit and remembers the last toggle', () => {
    expect(readAnalysisEngineOn()).toBe(false);
    writeAnalysisEngineOn(true);
    expect(readAnalysisEngineOn()).toBe(true);
    writeAnalysisEngineOn(false);
    expect(readAnalysisEngineOn()).toBe(false);
  });

  it('the xiangqi board opens with the engine as the reader left it', () => {
    const root = document.createElement('div');
    document.body.append(root);
    mountXiangqiAnalysisPage(root);
    expect(seeds.at(-1)?.enabled).toBe(false);
    // The reader turns the engine on; the next seed (a refresh) opens it on.
    seeds.at(-1)?.onToggle(true);
    const again = document.createElement('div');
    document.body.append(again);
    mountXiangqiAnalysisPage(again);
    expect(seeds.at(-1)?.enabled).toBe(true);
  });

  it('the shared variant boards open with the same remembered state', async () => {
    window.history.replaceState({}, '', '/analysis/jungle');
    const root = document.createElement('div');
    document.body.append(root);
    await mountVariantAnalysisPage(root, 'jungle', document.createElement('div'));
    expect(seeds.at(-1)?.enabled).toBe(false);
    seeds.at(-1)?.onToggle(true);
    expect(readAnalysisEngineOn()).toBe(true);
    const again = document.createElement('div');
    document.body.append(again);
    await mountVariantAnalysisPage(again, 'jungle', document.createElement('div'));
    expect(seeds.at(-1)?.enabled).toBe(true);
  });
});
