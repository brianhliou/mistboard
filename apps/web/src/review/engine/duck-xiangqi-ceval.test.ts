import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cevalEngineName, cevalSupported, cevalSupportsInfinite, createCeval } from './ceval.js';
import type { CevalUpdate } from './ceval-types.js';
import {
  type DuckCevalWorker,
  DuckXiangqiCeval,
  duckSearchLimits,
  parseDuckUpdate,
} from './duck-xiangqi-ceval.js';

// The MistyDuck handle: how a panel request becomes a worker message, what its
// reports become, and that a stop ends the search instead of leaving it to run.

class FakeWorker implements DuckCevalWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  terminate = vi.fn();
  posted: Record<string, unknown>[] = [];
  postMessage(message: Record<string, unknown>): void {
    this.posted.push(message);
  }
  say(data: unknown): void {
    this.onmessage?.({ data } as MessageEvent);
  }
}

function setup() {
  const workers: FakeWorker[] = [];
  const ceval = new DuckXiangqiCeval(() => {
    const worker = new FakeWorker();
    workers.push(worker);
    return worker;
  });
  return { workers, ceval };
}

const report = (over: object = {}): string =>
  JSON.stringify({
    depth: 8,
    nodes: 600_000,
    ms: 500,
    cp: 35,
    mate: null,
    pv: ['b3e3@h9', 'h10g8@e4'],
    ...over,
  });
const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
};

afterEach(() => vi.unstubAllGlobals());

describe('MistyDuck in the engine panel', () => {
  it('is named, needs no isolation, and may search without a limit', () => {
    vi.stubGlobal('Worker', class {});
    expect(cevalEngineName('duckxiangqi')).toBe('MistyDuck');
    expect(cevalSupported('duckxiangqi')).toBe(true);
    vi.unstubAllGlobals();
    vi.stubGlobal('Worker', undefined);
    expect(cevalSupported('duckxiangqi')).toBe(false);
    const handle = createCeval('duckxiangqi');
    expect(handle.variant).toBe('duckxiangqi');
    expect(cevalSupportsInfinite(handle.variant)).toBe(true);
    // One line: the search has no MultiPV.
    expect(handle.maxMultiPv).toBe(1);
    // The hand evaluation, on its own win curve: no net is served.
    expect(handle.engineLabel).toEqual({ kind: 'classical' });
    expect(1 / (handle.winK ?? 0)).toBeCloseTo(652.9, 1);
  });

  it('turns a request into search limits', () => {
    expect(duckSearchLimits({ effort: 'infinite', maxDepth: 10 })).toEqual({
      movetimeMs: 0,
      maxDepth: 10,
    });
    expect(duckSearchLimits({ effort: 'standard', maxDepth: 10, searchMs: 900 })).toEqual({
      movetimeMs: 900,
      maxDepth: 10,
    });
    expect(duckSearchLimits({ effort: 'infinite', searchMs: 900 })).toEqual({
      movetimeMs: 0,
      maxDepth: 0,
    });
    expect(duckSearchLimits({ effort: 'standard', searchMs: 900 })).toEqual({
      movetimeMs: 900,
      maxDepth: 0,
    });
    expect(duckSearchLimits({ effort: 'standard' }).maxDepth).toBeGreaterThan(0);
  });

  it('reads a report from the side to move, and gives a finished game no line', () => {
    expect(parseDuckUpdate(report())).toEqual({
      depth: 8,
      seldepth: 8,
      nodes: 600_000,
      nps: 1_200_000,
      lines: [{ multipv: 1, depth: 8, scoreCp: 35, mate: null, pvUci: ['b3e3@h9', 'h10g8@e4'] }],
    });
    expect(parseDuckUpdate(report({ cp: null, mate: -2 })).lines[0]).toMatchObject({
      scoreCp: null,
      mate: -2,
    });
    expect(parseDuckUpdate(report({ depth: 0, cp: null, pv: [] })).lines).toEqual([]);
  });

  it('streams each depth, resolves on the last, and keeps the worker for the next position', async () => {
    const { workers, ceval } = setup();
    const updates: CevalUpdate[] = [];
    const done = ceval.evaluate({
      movesUci: ['h3e3@e5', 'h8e8@e6'],
      initialFen: 'a fen',
      effort: 'standard',
      searchMs: 5000,
      onUpdate: (update) => updates.push(update),
    });
    const worker = workers[0]!;
    expect(worker.posted[0]).toMatchObject({ type: 'init', netUrl: null });
    worker.say({ type: 'ready' });
    await flush();
    expect(worker.posted[1]).toEqual({
      type: 'analyze',
      id: 1,
      fen: 'a fen',
      moves: 'h3e3@e5 h8e8@e6',
      movetimeMs: 5000,
      maxDepth: 0,
    });
    worker.say({ type: 'update', id: 1, json: report({ depth: 6 }) });
    worker.say({ type: 'update', id: 1, json: report({ depth: 7 }) });
    worker.say({ type: 'result', id: 1, json: report({ depth: 7 }) });
    expect((await done).depth).toBe(7);
    expect(updates.map((update) => update.depth)).toEqual([6, 7]);

    ceval.stop();
    void ceval.evaluate({ movesUci: [], effort: 'infinite' });
    await flush();
    expect(workers).toHaveLength(1);
    expect(worker.terminate).not.toHaveBeenCalled();
    expect(worker.posted[2]).toMatchObject({ fen: '', moves: '', movetimeMs: 0, maxDepth: 0 });
  });

  it('ends the search on stop, never settles it, and starts a new worker after', async () => {
    const { workers, ceval } = setup();
    const settled = vi.fn();
    const onUpdate = vi.fn();
    void ceval.evaluate({ movesUci: [], effort: 'infinite', onUpdate }).then(settled, settled);
    workers[0]!.say({ type: 'ready' });
    await flush();
    ceval.stop();
    expect(workers[0]!.terminate).toHaveBeenCalledOnce();
    workers[0]!.say({ type: 'result', id: 1, json: report() });
    await flush();
    expect(settled).not.toHaveBeenCalled();
    expect(onUpdate).not.toHaveBeenCalled();

    void ceval.evaluate({ movesUci: [], effort: 'infinite' });
    expect(workers).toHaveLength(2);
    ceval.dispose();
    expect(workers[1]!.terminate).toHaveBeenCalledOnce();
  });

  it('searches only the last position asked for while the engine loads', async () => {
    const { workers, ceval } = setup();
    void ceval.evaluate({ movesUci: [], effort: 'standard', searchMs: 100 });
    void ceval.evaluate({ movesUci: ['h3e3@e5'], effort: 'standard', searchMs: 100 });
    expect(workers).toHaveLength(1);
    workers[0]!.say({ type: 'ready' });
    await flush();
    const searches = workers[0]!.posted.filter((message) => message.type === 'analyze');
    expect(searches.map((message) => message.moves)).toEqual(['h3e3@e5']);
  });

  it('reports a failed load and a failed search, and tries a new worker next time', async () => {
    const { workers, ceval } = setup();
    const load = ceval.evaluate({ movesUci: [], effort: 'standard' });
    workers[0]!.say({ type: 'error', error: 'no wasm' });
    await expect(load).rejects.toThrow('no wasm');

    const search = ceval.evaluate({ movesUci: ['junk'], effort: 'standard' });
    expect(workers).toHaveLength(2);
    workers[1]!.say({ type: 'ready' });
    await flush();
    workers[1]!.say({ type: 'error', id: 2, error: 'illegal turn' });
    await expect(search).rejects.toThrow('illegal turn');
    expect(workers[1]!.terminate).toHaveBeenCalledOnce();
  });
});

// The import graph cannot show this: the live page shares chunks with the review
// code. What starts an engine is mounting a review or making one by name.
describe('no engine beside a live game', () => {
  const src = resolve(import.meta.dirname, '../..');
  const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter(
    (file) => file.endsWith('.ts') && !file.endsWith('.test.ts'),
  );
  const mentions = (pattern: RegExp): string[] =>
    files.filter((file) => pattern.test(readFileSync(resolve(src, file), 'utf8'))).sort();

  it('mounts the Duck review only from a finished game, the analysis board and a study', () => {
    expect(mentions(/\bmountDuckXiangqiReview\b/)).toEqual([
      'duck-xiangqi-postgame.ts',
      'review/duck-xiangqi-review.ts',
      'review/study-review.ts',
      'variant-analysis.ts',
    ]);
  });

  it('starts no engine from the live or the watched game', () => {
    const live = files.filter((file) => /^(?:live|watch)-duck-xiangqi/.test(file));
    expect(live).toContain('live-duck-xiangqi.ts');
    const engine = mentions(/\b(?:createCeval|createEnginePanel|DuckXiangqiCeval|new Worker)\b/);
    expect(live.filter((file) => engine.includes(file))).toEqual([]);
  });
});
