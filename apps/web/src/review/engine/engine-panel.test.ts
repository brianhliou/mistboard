import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as analytics from '../../analytics.js';
import * as ceval from './ceval.js';
import {
  createEnginePanel,
  engineFailureReason,
  formatEngineLabel,
  nearestTick,
  numberPvMoves,
  SEARCH_TIME_TICKS,
} from './engine-panel.js';
import { createEvalBar } from './eval-bar.js';

// Settings are kept in this browser (#1285); each test starts with none kept.
// happy-dom here has no localStorage of its own, so each test gets a fresh map.
beforeEach(() => {
  const values = new Map<string, string>();
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      get length() {
        return values.size;
      },
      clear: () => values.clear(),
      getItem: (key: string) => values.get(key) ?? null,
      key: (index: number) => [...values.keys()][index] ?? null,
      removeItem: (key: string) => values.delete(key),
      setItem: (key: string, value: string) => values.set(key, String(value)),
    } satisfies Storage,
  });
});

it('forwards explicit Jieqi rules, preserves them on retuning and clears them when omitted', async () => {
  vi.useFakeTimers();
  vi.spyOn(ceval, 'cevalSupported').mockReturnValue(true);
  const evaluate = vi.fn(async (_request: ceval.CevalRequest) => ({
    depth: 0,
    seldepth: 0,
    nodes: 0,
    nps: 0,
    lines: [],
  }));
  const dispose = vi.fn();
  vi.spyOn(ceval, 'createCeval').mockReturnValue({
    variant: 'jieqi',
    preload: async () => {},
    evaluate,
    stop: vi.fn(),
    dispose,
  });
  const panel = createEnginePanel({ variant: 'jieqi' });
  try {
    panel.setPosition([], 'public w - 0 1', true, undefined, 'legacy');
    panel.setOn(true);
    await vi.advanceTimersByTimeAsync(151);
    expect(evaluate.mock.lastCall?.[0]).toMatchObject({ jieqiRule: 'legacy' });

    const slider = panel.el.querySelector<HTMLInputElement>('input[type="range"]')!;
    slider.value = '2';
    slider.dispatchEvent(new Event('change'));
    await vi.advanceTimersByTimeAsync(151);
    expect(evaluate.mock.lastCall?.[0]).toMatchObject({ multiPv: 2, jieqiRule: 'legacy' });

    panel.setPosition([], 'public b - 0 1', true, undefined, 'jqe-v1');
    await vi.advanceTimersByTimeAsync(151);
    expect(evaluate.mock.lastCall?.[0]).toMatchObject({ jieqiRule: 'jqe-v1' });

    panel.setPosition([], 'public w - 0 1');
    await vi.advanceTimersByTimeAsync(151);
    expect(evaluate.mock.lastCall?.[0]).not.toHaveProperty('jieqiRule');
    expect(ceval.createCeval).toHaveBeenCalledTimes(1);
  } finally {
    panel.dispose();
    vi.restoreAllMocks();
    vi.useRealTimers();
  }
});

it('reads another position with its own settings, painting nothing (retro)', async () => {
  vi.useFakeTimers();
  vi.spyOn(ceval, 'cevalSupported').mockReturnValue(true);
  const answer = (scoreCp: number) => ({
    depth: 9,
    seldepth: 9,
    nodes: 20,
    nps: 1,
    lines: [{ multipv: 1, depth: 9, scoreCp, mate: null, pvUci: ['h8'] }],
  });
  const evaluate = vi.fn(async (request: ceval.CevalRequest) => {
    const update = answer(request.movesUci.length === 2 ? 70 : 10);
    request.onUpdate?.(update);
    return update;
  });
  vi.spyOn(ceval, 'createCeval').mockReturnValue({
    variant: 'gomoku',
    preload: async () => {},
    evaluate,
    stop: vi.fn(),
    dispose: vi.fn(),
  });
  const onLines = vi.fn();
  const panel = createEnginePanel({ variant: 'gomoku', onLines });
  try {
    // Off: no engine to ask.
    expect(await panel.readLine?.({ movesUci: ['a1', 'b2'] })).toBeNull();
    panel.setPosition(['a1']);
    panel.setOn(true);
    await vi.advanceTimersByTimeAsync(151);
    const own = evaluate.mock.lastCall![0];
    onLines.mockClear();
    const read = panel.readLine?.({ movesUci: ['a1', 'b2'] });
    expect((await read)?.scoreCp).toBe(70);
    expect(evaluate.mock.lastCall![0]).toMatchObject({
      movesUci: ['a1', 'b2'],
      multiPv: own.multiPv,
      searchMs: own.searchMs,
    });
    expect(onLines).not.toHaveBeenCalled();
    // The reader moved on before the answer came.
    const cut = panel.readLine?.({ movesUci: ['a1', 'b2'] });
    panel.setPosition(['c3']);
    expect(await cut).toBeNull();
  } finally {
    panel.dispose();
    vi.restoreAllMocks();
    vi.useRealTimers();
  }
});

// happy-dom is not cross-origin isolated, so cevalSupported() is false here:
// the panel mounts hidden and disabled and never touches the WASM engine. That still pins
// the arrow-feed contract on the clear path — onLines(null) fires whenever the
// output clears, starting with the initial clearOutput() at construction.

describe('createEnginePanel onLines', () => {
  it('fires null on construction (cleared output = no arrows)', () => {
    const onLines = vi.fn();
    const panel = createEnginePanel({ variant: 'xiangqi', onLines });
    expect(onLines).toHaveBeenCalledWith(null);
    expect(onLines).toHaveBeenCalledTimes(1);
    panel.dispose();
  });

  it('hides the whole engine row where the engine cannot run', () => {
    // #576: a disabled switch with an explanation is a control the reader can
    // never use, so an unsupported browser gets no engine row at all.
    const panel = createEnginePanel({ variant: 'xiangqi' });
    expect(panel.supported).toBe(false);
    expect(panel.el.hidden).toBe(true);
    expect(panel.el.dataset.engineSupported).toBe('false');
    panel.dispose();
  });

  it('does not tell an unsupported browser to reload, even on the hidden row', () => {
    // happy-dom is not cross-origin isolated, so this exercises the unsupported
    // branch. The old copy ("needs a cross-origin-isolated reload") was a dead
    // end: a browser that cannot isolate does not start isolating on reload.
    const panel = createEnginePanel({ variant: 'xiangqi' });
    const text = panel.el.textContent ?? '';
    expect(text).toContain('unavailable in this browser');
    expect(text.toLowerCase()).not.toContain('reload');
    panel.dispose();
  });

  it('tells Chrome on an iPhone it is the platform, not Safari', () => {
    const ua = vi
      .spyOn(navigator, 'userAgent', 'get')
      .mockReturnValue(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/139.0.7258.76 Mobile/15E148 Safari/604.1',
      );
    const panel = createEnginePanel({ variant: 'xiangqi' });
    const text = panel.el.textContent ?? '';
    expect(text).toContain('needs iOS or iPadOS 15.2');
    expect(text).not.toContain('Safari');
    panel.dispose();
    ua.mockRestore();
  });

  it('does not feed arrows from setPosition while the engine is unsupported/off', () => {
    const onLines = vi.fn();
    const panel = createEnginePanel({ variant: 'xiangqi', onLines });
    onLines.mockClear();
    panel.setPosition(['h3e3']);
    expect(onLines).not.toHaveBeenCalled();
    panel.dispose();
  });

  it('shows terminal Misty positions as game over and resumes after stepping back', async () => {
    vi.useFakeTimers();
    class FakeWorker extends EventTarget {
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: ((event: ErrorEvent) => void) | null = null;

      postMessage(message: { type: string; id?: number }): void {
        const data =
          message.type === 'init'
            ? { type: 'ready' }
            : {
                type: 'result',
                id: message.id,
                json: JSON.stringify({
                  lines: [{ uci: 'a0a0', cp: 1000, depth: 24 }],
                }),
              };
        queueMicrotask(() => {
          const event = new MessageEvent('message', { data });
          this.onmessage?.(event);
          this.dispatchEvent(event);
        });
      }

      terminate(): void {}
    }
    vi.stubGlobal('Worker', FakeWorker);

    try {
      const panel = createEnginePanel({ variant: 'banqi' });
      panel.setPosition([], 'terminal w - - 0 1', false);
      panel.el.querySelector<HTMLButtonElement>('.engine-panel__switch')?.click();

      expect(panel.el.querySelector('.engine-panel__sub')?.textContent).toBe('Game over');
      expect(panel.el.querySelector('.engine-panel__eval')?.textContent).toBe('–');
      expect(panel.el.querySelectorAll('.engine-panel__line')).toHaveLength(0);

      panel.setPosition([], 'playable w - - 0 1', true);
      await vi.advanceTimersByTimeAsync(151);

      expect(panel.el.querySelector('.engine-panel__sub')?.textContent).toBe('Depth 24');
      expect(panel.el.querySelector('.engine-panel__eval')?.textContent).toBe('+1.00');
      expect(panel.el.querySelectorAll('.engine-panel__line')).toHaveLength(1);
      panel.dispose();
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});

describe('createEnginePanel at a position the caller did not mark terminal', () => {
  it('says Game over when the finished search found no move, not thinking… for good', async () => {
    // #619: xiangqi's review presentation has no canEvaluatePosition, so its
    // checkmate reached the engine as searchable; the engine answered with no
    // line and the panel (and the phone bar mirroring it) read "thinking…"
    // forever. A search that ends with no line means no legal move.
    vi.useFakeTimers();
    let lines: Array<{ uci: string; cp: number; depth: number }> = [];
    class FakeWorker extends EventTarget {
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: ((event: ErrorEvent) => void) | null = null;
      postMessage(message: { type: string; id?: number }): void {
        const data =
          message.type === 'init'
            ? { type: 'ready' }
            : { type: 'result', id: message.id, json: JSON.stringify({ lines }) };
        queueMicrotask(() => {
          const event = new MessageEvent('message', { data });
          this.onmessage?.(event);
          this.dispatchEvent(event);
        });
      }
      terminate(): void {}
    }
    vi.stubGlobal('Worker', FakeWorker);
    try {
      const panel = createEnginePanel({ variant: 'banqi' });
      const sub = () => panel.el.querySelector('.engine-panel__sub')?.textContent;
      panel.setPosition([], 'mated w - - 0 1', true);
      panel.el.querySelector<HTMLButtonElement>('.engine-panel__switch')?.click();
      await vi.advanceTimersByTimeAsync(151);

      expect(sub()).toBe('Game over');
      expect(panel.el.querySelectorAll('.engine-panel__line')).toHaveLength(0);

      // A playable position afterwards searches and shows its line as usual.
      lines = [{ uci: 'a0a0', cp: 50, depth: 12 }];
      panel.setPosition([], 'playable w - - 0 1', true);
      await vi.advanceTimersByTimeAsync(151);
      expect(sub()).toBe('Depth 12');
      expect(panel.el.querySelectorAll('.engine-panel__line')).toHaveLength(1);
      panel.dispose();
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});

describe('createEnginePanel eval bar at a position with no legal move', () => {
  // A mated xiangqi position has no search: the bar fills for the side that
  // moved, as a forced-mate score does, instead of sitting level and dim.
  function mount() {
    vi.spyOn(ceval, 'cevalSupported').mockReturnValue(true);
    const evaluate = vi.fn(async () => ({ depth: 0, seldepth: 0, nodes: 0, nps: 0, lines: [] }));
    vi.spyOn(ceval, 'createCeval').mockReturnValue({
      variant: 'xiangqi',
      preload: async () => {},
      evaluate,
      stop: vi.fn(),
      dispose: vi.fn(),
    });
    const evalBar = createEvalBar();
    const panel = createEnginePanel({ variant: 'xiangqi', evalBar });
    const fill = () =>
      evalBar.el.querySelector<HTMLElement>('.review-eval-bar__fill')!.style.height;
    const idle = () => evalBar.el.classList.contains('review-eval-bar--idle');
    const headline = () => panel.el.querySelector('.engine-panel__eval')?.textContent;
    return { panel, evalBar, evaluate, fill, idle, headline };
  }

  it('fills the bar for Red when Black is mated, and for Black when Red is', () => {
    const { panel, evalBar, evaluate, fill, idle, headline } = mount();
    try {
      panel.setPosition(['i8i10'], undefined, false, undefined, undefined, 'red');
      panel.setOn(true);
      expect(fill()).toBe('100.0%');
      expect(evalBar.el.classList.contains('review-eval-bar--red-ahead')).toBe(true);
      expect(idle()).toBe(false);
      expect(headline()).toBe('#');
      expect(panel.el.querySelector('.engine-panel__sub')?.textContent).toBe('Game over');

      panel.setPosition(['a2a1'], undefined, false, undefined, undefined, 'black');
      expect(fill()).toBe('0.0%');
      expect(evalBar.el.classList.contains('review-eval-bar--red-ahead')).toBe(false);
      expect(idle()).toBe(false);
      expect(headline()).toBe('-#');
      expect(evaluate).not.toHaveBeenCalled();
    } finally {
      panel.dispose();
      vi.restoreAllMocks();
    }
  });

  it('keeps a finished position with no named winner level and dim', () => {
    const { panel, fill, idle, headline } = mount();
    try {
      panel.setPosition(['h3e3'], undefined, false);
      panel.setOn(true);
      expect(fill()).toBe('50.0%');
      expect(idle()).toBe(true);
      expect(headline()).toBe('–');
    } finally {
      panel.dispose();
      vi.restoreAllMocks();
    }
  });

  it('leaves the bar inactive while the engine is off, mate or not', () => {
    const { panel, fill, idle } = mount();
    try {
      panel.setPosition(['i8i10'], undefined, false, undefined, undefined, 'red');
      expect(fill()).toBe('50.0%');
      expect(idle()).toBe(true);
    } finally {
      panel.dispose();
      vi.restoreAllMocks();
    }
  });
});

describe('createEnginePanel flip-game opening scores', () => {
  it('uses a neutral first-player label, Misty scale, and tied-flip note before binding', async () => {
    vi.useFakeTimers();
    class FakeWorker extends EventTarget {
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: ((event: ErrorEvent) => void) | null = null;

      postMessage(message: { type: string; id?: number }): void {
        const data =
          message.type === 'init'
            ? { type: 'ready' }
            : {
                type: 'result',
                id: message.id,
                json: JSON.stringify({
                  lines: [
                    { uci: 'a0a0', cp: -201, depth: 2 },
                    { uci: 'b0b0', cp: -201, depth: 2 },
                    { uci: 'c0c0', cp: -201, depth: 2 },
                  ],
                }),
              };
        queueMicrotask(() => {
          const event = new MessageEvent('message', { data });
          this.onmessage?.(event);
          this.dispatchEvent(event);
        });
      }

      terminate(): void {}
    }
    vi.stubGlobal('Worker', FakeWorker);

    try {
      const evalBar = createEvalBar();
      const panel = createEnginePanel({ variant: 'jungleflip', evalBar });
      panel.setPosition([], 'XXXX/XXXX/XXXX/XXXX - RCDWPTLErcdwptle 0 1');
      panel.el.querySelector<HTMLButtonElement>('.engine-panel__switch')?.click();
      await vi.advanceTimersByTimeAsync(1);

      expect(panel.el.querySelector('.engine-panel__eval')?.textContent).toBe('P1 -0.20');
      expect(panel.el.querySelector('.engine-panel__eval')?.getAttribute('title')).toBe(
        'First player perspective',
      );
      expect(panel.el.querySelector('.engine-panel__sub')?.textContent).toBe(
        'Depth 2 · Top flips tied',
      );
      expect(
        [...panel.el.querySelectorAll('.engine-panel__line-eval')].map((node) => ({
          text: node.textContent,
          tone: node.classList.contains('is-even'),
        })),
      ).toEqual([
        { text: '-0.20', tone: true },
        { text: '-0.20', tone: true },
        { text: '-0.20', tone: true },
      ]);
      expect(evalBar.el.classList.contains('review-eval-bar--neutral')).toBe(true);
      expect(evalBar.el.querySelector('.review-eval-bar__label')).toBeNull();

      panel.setPosition([], 'XXXX/XXXX/XXXX/XXXX r RCDWPTLErcdwptle 0 2');
      await vi.advanceTimersByTimeAsync(151);

      expect(panel.el.querySelector('.engine-panel__eval')?.textContent).toBe('-0.20');
      expect(panel.el.querySelector('.engine-panel__eval')?.hasAttribute('title')).toBe(false);
      expect(evalBar.el.classList.contains('review-eval-bar--neutral')).toBe(false);
      panel.dispose();
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it('reports the best score on the panel axis with its request, never before binding (#1281)', async () => {
    vi.useFakeTimers();
    class FakeWorker extends EventTarget {
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: ((event: ErrorEvent) => void) | null = null;

      postMessage(message: { type: string; id?: number }): void {
        const data =
          message.type === 'init'
            ? { type: 'ready' }
            : {
                type: 'result',
                id: message.id,
                json: JSON.stringify({ lines: [{ uci: 'a0a0', cp: -201, depth: 3 }] }),
              };
        queueMicrotask(() => {
          const event = new MessageEvent('message', { data });
          this.onmessage?.(event);
          this.dispatchEvent(event);
        });
      }

      terminate(): void {}
    }
    vi.stubGlobal('Worker', FakeWorker);
    const onEval = vi.fn();
    try {
      const panel = createEnginePanel({ variant: 'jungleflip', evalBar: createEvalBar(), onEval });
      // An unbound flip position scores from the first player's seat: not recorded.
      panel.setPosition([], 'XXXX/XXXX/XXXX/XXXX - RCDWPTLErcdwptle 0 1');
      panel.el.querySelector<HTMLButtonElement>('.engine-panel__switch')?.click();
      await vi.advanceTimersByTimeAsync(1);
      expect(panel.el.querySelector('.engine-panel__eval')?.textContent).toBe('P1 -0.20');
      expect(onEval).not.toHaveBeenCalled();

      // Black to move: the side-to-move -201 is Red +201, as the headline reads it.
      panel.setPosition([], 'XXXX/XXXX/XXXX/XXXX b RCDWPTLErcdwptle 0 2', true, 40);
      await vi.advanceTimersByTimeAsync(151);
      expect(panel.el.querySelector('.engine-panel__eval')?.textContent).toBe('+0.20');
      expect(onEval).toHaveBeenLastCalledWith({
        depth: 3,
        cp: 201,
        mate: null,
        input: {
          movesUci: [],
          initialFen: 'XXXX/XXXX/XXXX/XXXX b RCDWPTLErcdwptle 0 2',
          noProgressLimit: 40,
        },
      });
      panel.dispose();
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});

describe('createEnginePanel engine name', () => {
  it('links Pikafish to its home page where xiangqi analyses on its net', () => {
    const panel = createEnginePanel({ variant: 'xiangqi' });
    const link = panel.el.querySelector<HTMLAnchorElement>('.engine-panel__name a');
    expect(link?.textContent).toBe('Pikafish');
    expect(link?.getAttribute('href')).toBe('https://pikafish.com/');
    expect(link?.target).toBe('_blank');
    expect(link?.rel).toContain('noopener');
    panel.dispose();
  });

  it('keeps a plain label for engines other than Pikafish', () => {
    const panel = createEnginePanel({ variant: 'fortressxiangqi' });
    const name = panel.el.querySelector('.engine-panel__name');
    expect(name?.querySelector('a')).toBeNull();
    expect(name?.textContent).not.toBe('Pikafish');
    panel.dispose();
  });
});

describe('createEnginePanel run-time engine identity (#800)', () => {
  function mountWith(handle: Partial<ceval.CevalHandle>) {
    vi.useFakeTimers();
    vi.spyOn(ceval, 'cevalSupported').mockReturnValue(true);
    const evaluate = vi.fn(async (request: ceval.CevalRequest) => {
      const update = {
        depth: 14,
        seldepth: 18,
        nodes: 1000,
        nps: 1_000_000,
        lines: [{ multipv: 1, depth: 14, scoreCp: 409, mate: null, pvUci: ['b2b9'] }],
      };
      request.onUpdate?.(update);
      return update;
    });
    vi.spyOn(ceval, 'createCeval').mockReturnValue({
      variant: 'jieqi',
      preload: async () => {},
      evaluate,
      stop: vi.fn(),
      dispose: vi.fn(),
      ...handle,
    });
    const evalBar = createEvalBar();
    const setEval = vi.spyOn(evalBar, 'setEval');
    const panel = createEnginePanel({ variant: 'jieqi', evalBar });
    return { panel, evaluate, setEval };
  }

  const multiPvRow = (panel: { el: HTMLElement }) =>
    panel.el
      .querySelector<HTMLInputElement>('input[type="range"]')
      ?.closest<HTMLElement>('.engine-panel__setting');

  it('names the engine the handle reports, hides the lines slider and uses its curve', async () => {
    const { panel, evaluate, setEval } = mountWith({
      engineName: 'AB-JChess',
      winK: 0.00269,
      maxMultiPv: 1,
    });
    try {
      panel.setPosition([], 'public w - 0 1');
      panel.setOn(true);
      await vi.advanceTimersByTimeAsync(151);
      expect(evaluate).toHaveBeenCalled();
      expect(panel.el.querySelector('.engine-panel__name')?.textContent).toBe('AB-JChess');
      expect(multiPvRow(panel)?.hidden).toBe(true);
      expect(setEval).toHaveBeenLastCalledWith(409, null, 0.00269);
    } finally {
      panel.dispose();
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  });

  it('says what the engine evaluates with once the handle exists (#1282)', async () => {
    const { panel } = mountWith({
      engineName: 'AB-JChess',
      engineLabel: { kind: 'nnue', netBytes: 580_156 },
    });
    try {
      const name = panel.el.querySelector('.engine-panel__name');
      expect(name?.textContent).toBe(ceval.cevalEngineName('jieqi'));
      panel.setPosition([], 'public w - 0 1');
      panel.setOn(true);
      await vi.advanceTimersByTimeAsync(151);
      expect(name?.textContent).toBe('AB-JChess · NNUE 580 KB');
      expect(panel.el.querySelector('.engine-panel__name-text')?.textContent).toBe('AB-JChess');
    } finally {
      panel.dispose();
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  });

  it('keeps the static name, the slider and the default curve for a handle that reports none', async () => {
    const { panel, setEval } = mountWith({});
    try {
      panel.setPosition([], 'public w - 0 1');
      panel.setOn(true);
      await vi.advanceTimersByTimeAsync(151);
      expect(panel.el.querySelector('.engine-panel__name')?.textContent).toBe(
        ceval.cevalEngineName('jieqi'),
      );
      expect(multiPvRow(panel)?.hidden).toBe(false);
      expect(setEval).toHaveBeenLastCalledWith(409, null, undefined);
    } finally {
      panel.dispose();
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  });
});

describe('engine header label (#1282)', () => {
  it.each([
    [{ kind: 'nnue', netBytes: 11_261_932 }, 'NNUE 11 MB'],
    [{ kind: 'nnue', netBytes: 40_382_079 }, 'NNUE 40 MB'],
    [{ kind: 'nnue', netBytes: 580_156 }, 'NNUE 580 KB'],
    [{ kind: 'nnue' }, 'NNUE'],
    [{ kind: 'classical' }, 'Classical'],
    [{ kind: 'search' }, 'Search only'],
  ] as const)('%o reads %s', (label, text) => {
    expect(formatEngineLabel(label)).toBe(text);
  });

  it('every backend names its evaluation', async () => {
    const { PikafishCeval } = await import('./pikafish-ceval.js');
    const { PikaJieQiCeval } = await import('./pikajieqi-ceval.js');
    const { MistyCeval } = await import('./misty-ceval.js');
    const { RapfiCeval } = await import('./rapfi-ceval.js');
    const { AbJchessCeval, AbJchessWithFallback } = await import('./abjchess-ceval.js');
    const header = (handle: ceval.CevalHandle) =>
      handle.engineLabel ? formatEngineLabel(handle.engineLabel) : null;
    expect(header(new PikafishCeval('xiangqi'))).toBe('NNUE 11 MB');
    expect(header(new AbJchessCeval('jieqi'))).toBe('NNUE 580 KB');
    expect(header(new AbJchessWithFallback('jieqi'))).toBe('NNUE 580 KB');
    expect(header(new PikaJieQiCeval('jieqi'))).toBe('NNUE');
    expect(header(new MistyCeval('banqi'))).toBe('Search only');
    expect(header(new RapfiCeval())).toBe('NNUE 40 MB');
    expect(header(ceval.createCeval('fortressxiangqi'))).toBe('Classical');
  });
});

describe('createEnginePanel best-move arrows (#1285: the board menu owns the control)', () => {
  it('renders no arrow control in the settings popover', () => {
    const panel = createEnginePanel({ variant: 'xiangqi' });
    expect(panel.el.querySelector('input[type="checkbox"]')).toBeNull();
    expect(panel.el.textContent).not.toContain('Best move');
    panel.dispose();
  });

  it('setShowArrows reports a change, so the menu row and `a` agree', () => {
    const onShowArrowsChange = vi.fn();
    const panel = createEnginePanel({ variant: 'xiangqi', onShowArrowsChange });
    panel.setShowArrows(false);
    expect(onShowArrowsChange).toHaveBeenLastCalledWith(false);
    panel.setShowArrows(true);
    expect(onShowArrowsChange).toHaveBeenLastCalledWith(true);
    panel.dispose();
  });

  it('setShowArrows is a no-op when already in that state, including an initial off', () => {
    const onShowArrowsChange = vi.fn();
    const on = createEnginePanel({ variant: 'xiangqi', onShowArrowsChange });
    on.setShowArrows(true);
    const off = createEnginePanel({ variant: 'xiangqi', showArrows: false, onShowArrowsChange });
    off.setShowArrows(false);
    expect(onShowArrowsChange).not.toHaveBeenCalled();
    on.dispose();
    off.dispose();
  });

  it('ignores setShowArrows where the board has no arrow overlay', () => {
    const onShowArrowsChange = vi.fn();
    const panel = createEnginePanel({
      variant: 'banqi',
      arrowsSupported: false,
      onShowArrowsChange,
    });
    panel.setShowArrows(false);
    expect(onShowArrowsChange).not.toHaveBeenCalled();
    panel.dispose();
  });
});

describe('createEnginePanel search time (#1285)', () => {
  const row = (panel: { el: HTMLElement }, name: string): HTMLElement | undefined =>
    panel.el.querySelector<HTMLElement>(`[data-engine-setting="${name}"]`) ?? undefined;
  const slider = (el: HTMLElement | undefined): HTMLInputElement =>
    el!.querySelector<HTMLInputElement>('input[type="range"]')!;

  function mountMocked(
    handle: Partial<ceval.CevalHandle>,
    variant: ceval.CevalVariant = 'xiangqi',
  ) {
    vi.useFakeTimers();
    vi.spyOn(ceval, 'cevalSupported').mockReturnValue(true);
    const evaluate = vi.fn(async (_request: ceval.CevalRequest) => ({
      depth: 0,
      seldepth: 0,
      nodes: 0,
      nps: 0,
      lines: [],
    }));
    vi.spyOn(ceval, 'createCeval').mockReturnValue({
      variant,
      preload: async () => {},
      evaluate,
      stop: vi.fn(),
      dispose: vi.fn(),
      ...handle,
    });
    const panel = createEnginePanel({ variant });
    return { panel, evaluate };
  }
  function cleanup(panel: { dispose(): void }) {
    panel.dispose();
    vi.restoreAllMocks();
    vi.useRealTimers();
  }

  it('starts on 5 seconds and ends in unlimited where the engine has it', () => {
    const panel = createEnginePanel({ variant: 'jungleflip' });
    const time = row(panel, 'searchTime');
    expect(time?.textContent).toContain('Search time');
    expect(time?.textContent).toContain('5s');
    const input = slider(time);
    expect(Number(input.max)).toBe(SEARCH_TIME_TICKS.length - 1);
    input.value = input.max;
    input.dispatchEvent(new Event('input'));
    expect(time?.textContent).toContain('∞');
    expect(panel.el.textContent).not.toContain('Search effort');
    panel.dispose();
  });

  it('gives Gomoku no unlimited end', () => {
    const panel = createEnginePanel({ variant: 'gomoku' });
    const input = slider(row(panel, 'searchTime'));
    expect(Number(input.max)).toBe(SEARCH_TIME_TICKS.length - 2);
    input.value = input.max;
    input.dispatchEvent(new Event('input'));
    expect(row(panel, 'searchTime')?.textContent).toContain('60s');
    panel.dispose();
  });

  it('migrates a starting depth to the time its effort became', () => {
    const at = (maxDepth: number) => {
      const panel = createEnginePanel({ variant: 'xiangqi', maxDepth });
      const text = row(panel, 'searchTime')?.textContent;
      panel.dispose();
      return text;
    };
    expect(at(14)).toContain('2s');
    expect(at(18)).toContain('5s');
    expect(at(22)).toContain('12s');
    expect(at(26)).toContain('30s');
  });

  it('maps a search time onto the nearest tick, and unlimited where there is none', () => {
    const finite = SEARCH_TIME_TICKS.filter((ms) => ms !== null);
    expect(nearestTick(SEARCH_TIME_TICKS, 4_500)).toBe(5_000);
    expect(nearestTick(SEARCH_TIME_TICKS, 3_400)).toBe(3_000);
    expect(nearestTick(SEARCH_TIME_TICKS, 600_000)).toBe(60_000);
    expect(nearestTick(SEARCH_TIME_TICKS, null)).toBeNull();
    expect(nearestTick(finite, null)).toBe(60_000);
  });

  it('sends the search time, keeps it in the browser and starts there next time', async () => {
    const { panel, evaluate } = mountMocked({});
    try {
      panel.setPosition([], 'fen w', true);
      panel.setOn(true);
      await vi.advanceTimersByTimeAsync(151);
      expect(evaluate.mock.lastCall?.[0]).toMatchObject({ searchMs: 5_000 });
      expect(evaluate.mock.lastCall?.[0]).not.toHaveProperty('effort');

      const input = slider(row(panel, 'searchTime'));
      input.value = String(SEARCH_TIME_TICKS.indexOf(12_000));
      input.dispatchEvent(new Event('change'));
      await vi.advanceTimersByTimeAsync(151);
      expect(evaluate.mock.lastCall?.[0]).toMatchObject({ searchMs: 12_000 });

      input.value = input.max;
      input.dispatchEvent(new Event('change'));
      await vi.advanceTimersByTimeAsync(151);
      expect(evaluate.mock.lastCall?.[0]).toMatchObject({ effort: 'infinite' });
      expect(evaluate.mock.lastCall?.[0]).not.toHaveProperty('searchMs');
    } finally {
      cleanup(panel);
    }
    const next = createEnginePanel({ variant: 'xiangqi', maxDepth: 14 });
    expect(row(next, 'searchTime')?.textContent).toContain('∞');
    next.dispose();
  });

  it('keeps the number of lines in the browser', () => {
    const first = createEnginePanel({ variant: 'xiangqi' });
    const lines = first.el.querySelector<HTMLInputElement>('input[type="range"]')!;
    lines.value = '5';
    lines.dispatchEvent(new Event('change'));
    first.dispose();
    const next = createEnginePanel({ variant: 'xiangqi', multiPv: 3 });
    expect(next.el.querySelector<HTMLInputElement>('input[type="range"]')!.value).toBe('5');
    next.dispose();
  });

  it('shows no threads or memory row for an engine that offers neither', async () => {
    const { panel, evaluate } = mountMocked({});
    try {
      panel.setPosition([], 'fen w', true);
      panel.setOn(true);
      await vi.advanceTimersByTimeAsync(151);
      expect(row(panel, 'threads')).toBeUndefined();
      expect(row(panel, 'memory')).toBeUndefined();
      expect(evaluate.mock.lastCall?.[0]).not.toHaveProperty('threads');
      expect(evaluate.mock.lastCall?.[0]).not.toHaveProperty('hashMb');
    } finally {
      cleanup(panel);
    }
  });

  it('offers threads and memory the engine honours, sends them and keeps them', async () => {
    const settings: ceval.CevalEngineSettings = {
      threads: { max: 4, default: 4 },
      hashMb: { options: [16, 32, 64, 128, 256], default: 64 },
    };
    const { panel, evaluate } = mountMocked({ settings });
    try {
      // The rows are there as soon as the menu opens, before the engine runs.
      panel.el.querySelector<HTMLButtonElement>('.engine-panel__gear')?.click();
      expect(row(panel, 'threads')?.textContent).toContain('4 / 4');
      expect(row(panel, 'memory')?.textContent).toContain('64 MB');

      panel.setPosition([], 'fen w', true);
      panel.setOn(true);
      await vi.advanceTimersByTimeAsync(151);
      expect(evaluate.mock.lastCall?.[0]).toMatchObject({ threads: 4, hashMb: 64 });

      const threads = slider(row(panel, 'threads'));
      threads.value = '2';
      threads.dispatchEvent(new Event('change'));
      const memory = slider(row(panel, 'memory'));
      memory.value = '4';
      memory.dispatchEvent(new Event('change'));
      await vi.advanceTimersByTimeAsync(151);
      expect(evaluate.mock.lastCall?.[0]).toMatchObject({ threads: 2, hashMb: 256 });
    } finally {
      cleanup(panel);
    }
    const again = mountMocked({ settings });
    try {
      again.panel.setPosition([], 'fen w', true);
      again.panel.setOn(true);
      await vi.advanceTimersByTimeAsync(151);
      expect(again.evaluate.mock.lastCall?.[0]).toMatchObject({ threads: 2, hashMb: 256 });
    } finally {
      cleanup(again.panel);
    }
  });

  it('clamps a kept thread count to what this engine offers', async () => {
    window.localStorage.setItem('mistboard.review.engineThreads', '8');
    window.localStorage.setItem('mistboard.review.engineHashMb', '100');
    const { panel, evaluate } = mountMocked({
      settings: { threads: { max: 3, default: 3 }, hashMb: { options: [16, 32, 64], default: 32 } },
    });
    try {
      panel.setPosition([], 'fen w', true);
      panel.setOn(true);
      await vi.advanceTimersByTimeAsync(151);
      expect(evaluate.mock.lastCall?.[0]).toMatchObject({ threads: 3, hashMb: 64 });
    } finally {
      cleanup(panel);
    }
  });

  it('shows a failed load and reports it once with a reason code (#1418)', async () => {
    const track = vi.spyOn(analytics, 'track');
    const { panel } = mountMocked({
      preload: async () => {
        throw new Error('pikafish-ceval: timed out waiting for readyok');
      },
    });
    try {
      panel.setPosition([], 'fen w', true);
      panel.setOn(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(panel.el.querySelector('.engine-panel__sub')?.textContent).toContain(
        'timed out waiting for readyok',
      );
      panel.setOn(false);
      panel.setOn(true);
      await vi.advanceTimersByTimeAsync(0);
      const failed = track.mock.calls.filter(([event]) => event === 'engine_failed');
      expect(failed).toEqual([
        [
          'engine_failed',
          expect.objectContaining({
            stage: 'load',
            variant: 'xiangqi',
            reason: 'timeout',
            source: 'pikafish-ceval',
          }),
        ],
      ]);
    } finally {
      cleanup(panel);
    }
  });

  it('reports a crashed search once, not once per position, and never the position', async () => {
    const track = vi.spyOn(analytics, 'track');
    const { panel } = mountMocked({
      evaluate: async () => {
        throw new Error('pikafish-ceval: worker error: RuntimeError: unreachable');
      },
    });
    try {
      panel.setPosition([], 'secret-fen w', true);
      panel.setOn(true);
      await vi.advanceTimersByTimeAsync(151);
      panel.setPosition(['a1a2'], 'secret-fen b', true);
      await vi.advanceTimersByTimeAsync(151);
      const failed = track.mock.calls.filter(([event]) => event === 'engine_failed');
      expect(failed).toEqual([
        ['engine_failed', expect.objectContaining({ stage: 'search', reason: 'crashed' })],
      ]);
      expect(JSON.stringify(failed)).not.toMatch(/secret-fen|a1a2|unreachable/);
    } finally {
      cleanup(panel);
    }
  });

  it('turns engine errors into reason codes', () => {
    expect(
      engineFailureReason(new Error('ceval_unsupported: page is not cross-origin isolated')),
    ).toEqual({
      reason: 'unsupported',
      source: 'ceval_unsupported',
    });
    expect(engineFailureReason(new Error('ceval: failed to load engine script')).reason).toBe(
      'script_load',
    );
    expect(engineFailureReason(new Error('pikajieqi-ceval: worker init failed')).reason).toBe(
      'init_failed',
    );
    expect(engineFailureReason(new Error('Rapfi initialization timed out'))).toEqual({
      reason: 'timeout',
      source: 'unknown',
    });
    expect(engineFailureReason('???').reason).toBe('other');
  });

  it('keeps the download count moving when the position changes mid-download', async () => {
    let report: ((p: ceval.CevalLoadProgress) => void) | undefined;
    let finish: (() => void) | undefined;
    const { panel, evaluate } = mountMocked({
      preload: (onProgress) => {
        report = onProgress;
        return new Promise<void>((resolve) => {
          finish = resolve;
        });
      },
    });
    try {
      panel.setPosition([], 'fen w', true);
      panel.setOn(true);
      const sub = panel.el.querySelector('.engine-panel__sub')!;
      report?.({ loaded: 1_000_000, total: 10_000_000 });
      expect(sub.textContent).toContain('1 / 10 MB');
      panel.setPosition(['a1a2'], 'fen b', true);
      report?.({ loaded: 5_000_000, total: 10_000_000 });
      expect(sub.textContent).toContain('5 / 10 MB');
      finish?.();
      await vi.advanceTimersByTimeAsync(151);
      expect(evaluate).toHaveBeenCalled();
      expect(evaluate.mock.lastCall?.[0]).toMatchObject({ movesUci: ['a1a2'] });
    } finally {
      cleanup(panel);
    }
  });
});

describe('engine lines in the reader notation (#1278)', () => {
  const pv20 = Array.from({ length: 20 }, (_, i) => `m${i + 1}`);

  function mountLines(
    pvUci: string[],
    options: Partial<Parameters<typeof createEnginePanel>[0]> = {},
    variant: ceval.CevalVariant = 'xiangqi',
  ) {
    vi.useFakeTimers();
    vi.spyOn(ceval, 'cevalSupported').mockReturnValue(true);
    vi.spyOn(ceval, 'createCeval').mockReturnValue({
      variant,
      preload: async () => {},
      evaluate: async (request: ceval.CevalRequest) => {
        const update = {
          depth: 14,
          seldepth: 18,
          nodes: 1000,
          nps: 1_000_000,
          lines: [
            { multipv: 1, depth: 14, scoreCp: 40, mate: null, pvUci },
            { multipv: 2, depth: 14, scoreCp: 10, mate: null, pvUci },
          ],
        };
        request.onUpdate?.(update);
        return update;
      },
      stop: vi.fn(),
      dispose: vi.fn(),
    });
    const panel = createEnginePanel({ variant, evalBar: createEvalBar(), ...options });
    const rows = () => [...panel.el.querySelectorAll<HTMLElement>('.engine-panel__line')];
    const pvText = (row = 0) => rows()[row]?.querySelector('.engine-panel__line-pv')?.textContent;
    return { panel, rows, pvText };
  }

  async function start(panel: ReturnType<typeof createEnginePanel>, moves: string[], fen?: string) {
    panel.setPosition(moves, fen);
    panel.setOn(true);
    await vi.advanceTimersByTimeAsync(151);
  }

  function cleanup(panel: { dispose(): void }) {
    panel.dispose();
    vi.restoreAllMocks();
    vi.useRealTimers();
  }

  it('numbers from the ply of the analysed position, for either side to move', () => {
    expect(numberPvMoves(['X', 'Y', 'Z'], 22)).toBe('12. X Y 13. Z');
    expect(numberPvMoves(['Y', 'Z', 'W'], 23)).toBe('12... Y 13. Z W');
    expect(numberPvMoves(['a'], 0)).toBe('1. a');
    expect(numberPvMoves([], 5)).toBe('');
  });

  it('formats a xiangqi line in the reader notation from its start position', async () => {
    const { formatXiangqiEnginePvLine } = await import('../xiangqi-review.js');
    const { pinXiangqiNotation } = await import('../../xiangqi-notation.js');
    try {
      pinXiangqiNotation('wxf');
      // Red to move at the start: ply 0, "1. C2.5 H8+7".
      const fromStart = formatXiangqiEnginePvLine(['h3e3', 'h10g8'], { movesUci: [] });
      expect(fromStart).toEqual({ startPly: 0, moves: ['C2.5', 'H8+7'] });
      // After Red's first move, Black is to move: ply 1, "1... H8+7".
      const afterOne = formatXiangqiEnginePvLine(['h10g8', 'h1g3'], { movesUci: ['h3e3'] });
      expect(afterOne?.startPly).toBe(1);
      expect(numberPvMoves(afterOne?.moves ?? [], afterOne?.startPly ?? 0)).toBe(
        '1... H8+7 2. H2+3',
      );
      // A FEN with Black to move at move 12 starts at ply 23.
      const fen = 'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR b - - 0 12';
      expect(
        formatXiangqiEnginePvLine(['h10g8'], { movesUci: [], initialFen: fen })?.startPly,
      ).toBe(23);
      // An unreadable start position falls back to the per-move formatter.
      expect(formatXiangqiEnginePvLine(['h10g8'], { movesUci: ['zz'] })).toBeNull();
    } finally {
      pinXiangqiNotation(null);
    }
  });

  it('re-renders the lines on screen when the reader switches notation', async () => {
    const { formatXiangqiEnginePvLine } = await import('../xiangqi-review.js');
    const { pinXiangqiNotation, xiangqiNotationChangedEvent } = await import(
      '../../xiangqi-notation.js'
    );
    pinXiangqiNotation('wxf');
    const { panel, pvText } = mountLines(['h3e3', 'h10g8'], {
      formatPvMove: (uci) => `raw:${uci}`,
      formatPvLine: formatXiangqiEnginePvLine,
      relabelEvent: xiangqiNotationChangedEvent,
    });
    try {
      await start(panel, []);
      expect(pvText()).toBe('1. C2.5 H8+7');
      pinXiangqiNotation('iccs');
      window.dispatchEvent(new Event(xiangqiNotationChangedEvent));
      expect(pvText()).not.toBe('1. C2.5 H8+7');
      expect(pvText()).toMatch(/^1\. \S+ \S+$/);
    } finally {
      pinXiangqiNotation(null);
      cleanup(panel);
    }
  });

  it('keeps the per-move formatter, unnumbered, without a line formatter', async () => {
    const { panel, pvText } = mountLines(pv20, { formatPvMove: (uci) => uci.toUpperCase() });
    try {
      await start(panel, []);
      expect(pvText()).toBe('M1 M2 M3 M4 M5 M6 M7 M8');
    } finally {
      cleanup(panel);
    }
  });

  it('numbers per-move lines from the ply the caller gives, Black to move included', async () => {
    const { panel, pvText } = mountLines(['a', 'b', 'c'], { formatPvMove: (uci) => `${uci}!` });
    try {
      panel.setPosition([], 'fen', true, undefined, undefined, null, 23);
      panel.setOn(true);
      await vi.advanceTimersByTimeAsync(151);
      expect(pvText()).toBe('12... a! 13. b! c!');
      panel.setPosition([], 'fen', true, undefined, undefined, null, 4);
      await vi.advanceTimersByTimeAsync(151);
      expect(pvText()).toBe('3. a! b! 4. c!');
    } finally {
      cleanup(panel);
    }
  });

  it("numbers from the caller's ply over the line formatter's own", async () => {
    const formatPvLine = vi.fn((pvUci: readonly string[]) => ({ startPly: 40, moves: [...pvUci] }));
    const { panel, pvText } = mountLines(['a', 'b'], { formatPvLine });
    try {
      panel.setPosition(['x'], undefined, true, undefined, undefined, null, 1);
      panel.setOn(true);
      await vi.advanceTimersByTimeAsync(151);
      expect(pvText()).toBe('1... a 2. b');
      expect(formatPvLine).toHaveBeenLastCalledWith(expect.any(Array), {
        movesUci: ['x'],
        initialFen: undefined,
        ply: 1,
      });
    } finally {
      cleanup(panel);
    }
  });

  it('opens one row to 16 moves and closes it again; a new position closes it', async () => {
    const formatPvLine = vi.fn((pvUci: readonly string[]) => ({ startPly: 22, moves: [...pvUci] }));
    const { panel, rows, pvText } = mountLines(pv20, { formatPvLine });
    try {
      await start(panel, []);
      expect(rows()).toHaveLength(2);
      expect(pvText(0)).toBe('12. m1 m2 13. m3 m4 14. m5 m6 15. m7 m8');
      const toggle = () =>
        rows()[0]?.querySelector<HTMLButtonElement>('.engine-panel__line-toggle');
      expect(toggle()?.getAttribute('aria-expanded')).toBe('false');
      toggle()?.click();
      expect(rows()[0]?.classList.contains('engine-panel__line--expanded')).toBe(true);
      expect(toggle()?.getAttribute('aria-expanded')).toBe('true');
      expect(
        pvText(0)
          ?.split(' ')
          .filter((token) => token.startsWith('m')),
      ).toHaveLength(16);
      // The other row stays one clipped line.
      expect(rows()[1]?.classList.contains('engine-panel__line--expanded')).toBe(false);
      expect(pvText(1)).toBe('12. m1 m2 13. m3 m4 14. m5 m6 15. m7 m8');
      toggle()?.click();
      expect(pvText(0)).toBe('12. m1 m2 13. m3 m4 14. m5 m6 15. m7 m8');
      toggle()?.click();
      await start(panel, ['h3e3']);
      expect(rows()[0]?.classList.contains('engine-panel__line--expanded')).toBe(false);
      expect(formatPvLine).toHaveBeenLastCalledWith(expect.any(Array), {
        movesUci: ['h3e3'],
        initialFen: undefined,
      });
    } finally {
      cleanup(panel);
    }
  });
  const moveSpans = (row: HTMLElement | undefined) => [
    ...(row?.querySelectorAll<HTMLElement>('.engine-panel__pv-move') ?? []),
  ];

  it('without the play hooks every move is plain text (#1279)', async () => {
    const { panel, rows, pvText } = mountLines(['a', 'b', 'c'], {
      formatPvLine: (pvUci) => ({ startPly: 0, moves: [...pvUci] }),
    });
    try {
      await start(panel, []);
      expect(pvText()).toBe('1. a b 2. c');
      expect(moveSpans(rows()[0]).map((span) => span.textContent)).toEqual(['a', 'b', 'c']);
      expect(panel.el.querySelector('.engine-panel__pv-move--playable')).toBeNull();
    } finally {
      cleanup(panel);
    }
  });

  it('plays a line through the clicked move, only as far as the caller allows (#1279)', async () => {
    const onPlayPv = vi.fn();
    const pvPlayable = vi.fn(() => ({ length: 2, stopsAtReveal: true }));
    const { panel, rows, pvText } = mountLines(['a', 'b', 'c'], {
      formatPvLine: (pvUci) => ({ startPly: 1, moves: [...pvUci] }),
      pvPlayable,
      onPlayPv,
    });
    try {
      await start(panel, []);
      // The row still reads as one numbered string.
      expect(pvText()).toBe('1... a 2. b c');
      const spans = moveSpans(rows()[0]);
      expect(spans.map((span) => span.className)).toEqual([
        'engine-panel__pv-move engine-panel__pv-move--playable',
        'engine-panel__pv-move engine-panel__pv-move--playable',
        'engine-panel__pv-move engine-panel__pv-move--past-reveal',
      ]);
      spans[1]?.click();
      expect(onPlayPv).toHaveBeenLastCalledWith(['a', 'b']);
      spans[2]?.click();
      expect(onPlayPv).toHaveBeenCalledTimes(1);
      // Asked once per line per position, not on every repaint.
      rows()[0]?.querySelector<HTMLButtonElement>('.engine-panel__line-toggle')?.click();
      expect(onPlayPv).toHaveBeenCalledTimes(1);
      expect(pvPlayable).toHaveBeenCalledTimes(1);
    } finally {
      cleanup(panel);
    }
  });

  it('a line left on screen from the last position cannot be played (#1279)', async () => {
    const onPlayPv = vi.fn();
    const { panel, rows } = mountLines(['a', 'b'], {
      pvPlayable: () => ({ length: 2, stopsAtReveal: false }),
      onPlayPv,
    });
    try {
      await start(panel, []);
      const stale = moveSpans(rows()[0])[0];
      expect(stale?.classList.contains('engine-panel__pv-move--playable')).toBe(true);
      panel.setPosition(['x']);
      // Until the new search reports, the old line stays up as text.
      expect(panel.el.querySelector('.engine-panel__pv-move--playable')).toBeNull();
      stale?.click();
      expect(onPlayPv).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(151);
      moveSpans(rows()[0])[0]?.click();
      expect(onPlayPv).toHaveBeenLastCalledWith(['a']);
    } finally {
      cleanup(panel);
    }
  });
});

describe('createEnginePanel go deeper and search progress (#1283)', () => {
  const LINE = { multipv: 1, depth: 12, scoreCp: 20, mate: null, pvUci: ['h2e2'] };
  const update = (lines: ceval.CevalLine[] = [LINE]): ceval.CevalUpdate => ({
    depth: 12,
    seldepth: 12,
    nodes: 1000,
    nps: 0,
    lines,
  });

  // An engine whose searches the test finishes by hand.
  function mountManual(variant: ceval.CevalVariant = 'xiangqi') {
    vi.useFakeTimers();
    vi.spyOn(ceval, 'cevalSupported').mockReturnValue(true);
    const searches: { request: ceval.CevalRequest; finish(result: ceval.CevalUpdate): void }[] = [];
    const evaluate = vi.fn(
      (request: ceval.CevalRequest) =>
        new Promise<ceval.CevalUpdate>((resolve) => {
          searches.push({ request, finish: resolve });
        }),
    );
    vi.spyOn(ceval, 'createCeval').mockReturnValue({
      variant,
      preload: async () => {},
      evaluate,
      stop: vi.fn(),
      dispose: vi.fn(),
    });
    const panel = createEnginePanel({ variant });
    const deeper = () => panel.el.querySelector<HTMLButtonElement>('.engine-panel__deeper')!;
    const bar = () => panel.el.querySelector<HTMLElement>('.engine-panel__progress')!;
    const fill = () => panel.el.querySelector<HTMLElement>('.engine-panel__progress-fill')!;
    const last = () => searches[searches.length - 1]!;
    return { panel, evaluate, searches, deeper, bar, fill, last };
  }
  function cleanup(panel: { dispose(): void }) {
    panel.dispose();
    vi.restoreAllMocks();
    vi.useRealTimers();
  }

  it('offers Go deeper once a timed search ends and then searches with no limit', async () => {
    const { panel, deeper, last, evaluate } = mountManual();
    try {
      expect(deeper().hidden).toBe(true);
      expect(deeper().getAttribute('aria-label')).toBe(
        'Go deeper: keep searching with no time limit',
      );
      panel.setPosition([], 'fen w', true);
      panel.setOn(true);
      await vi.advanceTimersByTimeAsync(151);
      expect(last().request).toMatchObject({ searchMs: 5_000 });
      // Not while the timed search is still running.
      last().request.onUpdate?.(update());
      expect(deeper().hidden).toBe(true);
      last().finish(update());
      await vi.advanceTimersByTimeAsync(0);
      expect(deeper().hidden).toBe(false);

      deeper().click();
      await vi.advanceTimersByTimeAsync(0);
      expect(evaluate).toHaveBeenCalledTimes(2);
      expect(last().request).toMatchObject({ effort: 'infinite' });
      expect(last().request).not.toHaveProperty('searchMs');
      expect(deeper().hidden).toBe(true);
      last().request.onUpdate?.(update());
      expect(panel.el.querySelector('.engine-panel__sub')?.textContent).toContain('analyzing');
    } finally {
      cleanup(panel);
    }
  });

  it('stops saying analyzing when an unlimited search ends on its own', async () => {
    const { panel, deeper, last } = mountManual();
    const sub = () => panel.el.querySelector('.engine-panel__sub')?.textContent ?? '';
    try {
      panel.setPosition([], 'fen w', true);
      panel.setOn(true);
      await vi.advanceTimersByTimeAsync(151);
      last().finish(update());
      await vi.advanceTimersByTimeAsync(0);
      deeper().click();
      await vi.advanceTimersByTimeAsync(0);
      last().request.onUpdate?.(update());
      expect(sub()).toContain('analyzing');
      // MistyFFQ resolves its unlimited search once more budget changes nothing.
      last().finish(update());
      await vi.advanceTimersByTimeAsync(0);
      expect(sub()).toContain('Depth 12');
      expect(sub()).not.toContain('analyzing');
    } finally {
      cleanup(panel);
    }
  });

  it('goes back to the search time at the next position', async () => {
    const { panel, deeper, last } = mountManual();
    try {
      panel.setPosition([], 'fen w', true);
      panel.setOn(true);
      await vi.advanceTimersByTimeAsync(151);
      last().finish(update());
      await vi.advanceTimersByTimeAsync(0);
      deeper().click();
      await vi.advanceTimersByTimeAsync(0);
      expect(last().request).toMatchObject({ effort: 'infinite' });

      panel.setPosition(['h2e2'], 'fen w', true);
      await vi.advanceTimersByTimeAsync(151);
      expect(last().request).toMatchObject({ searchMs: 5_000 });
      expect(deeper().hidden).toBe(true);
    } finally {
      cleanup(panel);
    }
  });

  it('never offers Go deeper to Gomoku, whose engine always stops', async () => {
    const { panel, deeper, last } = mountManual('gomoku');
    try {
      panel.setPosition([], undefined, true);
      panel.setOn(true);
      await vi.advanceTimersByTimeAsync(151);
      last().finish(update([{ ...LINE, pvUci: ['h8'] }]));
      await vi.advanceTimersByTimeAsync(0);
      expect(deeper().hidden).toBe(true);
    } finally {
      cleanup(panel);
    }
  });

  it('offers nothing when the search found no move', async () => {
    const { panel, deeper, last } = mountManual();
    try {
      panel.setPosition([], 'fen w', true);
      panel.setOn(true);
      await vi.advanceTimersByTimeAsync(151);
      last().finish(update([]));
      await vi.advanceTimersByTimeAsync(0);
      expect(deeper().hidden).toBe(true);
      expect(panel.el.textContent).toContain('Game over');
    } finally {
      cleanup(panel);
    }
  });

  it('fills the bar with the share of the search time each report has used', async () => {
    const { panel, bar, fill, last, deeper } = mountManual();
    try {
      expect(bar().hidden).toBe(true);
      panel.setPosition([], 'fen w', true);
      panel.setOn(true);
      await vi.advanceTimersByTimeAsync(151);
      expect(bar().hidden).toBe(false);
      expect(fill().style.width).toBe('0%');
      // No report, no movement.
      await vi.advanceTimersByTimeAsync(2_000);
      expect(fill().style.width).toBe('0%');
      // The search started when the switch went on: 2.5 s of 5 s by now.
      await vi.advanceTimersByTimeAsync(349);
      last().request.onUpdate?.(update());
      expect(fill().style.width).toBe('50%');
      last().finish(update());
      await vi.advanceTimersByTimeAsync(0);
      expect(fill().style.width).toBe('100%');

      // A search with no limit has nothing to fill toward.
      deeper().click();
      await vi.advanceTimersByTimeAsync(0);
      last().request.onUpdate?.(update());
      expect(bar().hidden).toBe(true);

      panel.setPosition(['h2e2'], 'fen w', true);
      expect(bar().hidden).toBe(true);
      await vi.advanceTimersByTimeAsync(151);
      expect(bar().hidden).toBe(false);
      panel.setOn(false);
      expect(bar().hidden).toBe(true);
    } finally {
      cleanup(panel);
    }
  });

  it('shows no bar when the search time is unlimited', async () => {
    const { panel, bar, last } = mountManual();
    try {
      const time = panel.el.querySelector<HTMLElement>('[data-engine-setting="searchTime"]')!;
      const input = time.querySelector<HTMLInputElement>('input[type="range"]')!;
      input.value = input.max;
      input.dispatchEvent(new Event('change'));
      panel.setPosition([], 'fen w', true);
      panel.setOn(true);
      await vi.advanceTimersByTimeAsync(151);
      expect(last().request).toMatchObject({ effort: 'infinite' });
      last().request.onUpdate?.(update());
      expect(bar().hidden).toBe(true);
    } finally {
      cleanup(panel);
    }
  });
});

describe('createEnginePanel threat mode (#1284)', () => {
  const BASE = 'rheakaehr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RHEAKAEHR w - - 0 1';
  const FLIPPED = BASE.replace(' w ', ' b ');
  const LINE = { multipv: 1, depth: 10, scoreCp: 35, mate: null, pvUci: ['h7e7'] };
  const update = (): ceval.CevalUpdate => ({
    depth: 10,
    seldepth: 10,
    nodes: 1000,
    nps: 0,
    lines: [LINE],
  });
  type Offer = { fen: string } | { inCheck: true } | null;

  function mount(offer: { current: Offer }, withHook = true) {
    vi.useFakeTimers();
    vi.spyOn(ceval, 'cevalSupported').mockReturnValue(true);
    const searches: { request: ceval.CevalRequest; finish(result: ceval.CevalUpdate): void }[] = [];
    const evaluate = vi.fn(
      (request: ceval.CevalRequest) =>
        new Promise<ceval.CevalUpdate>((resolve) => {
          searches.push({ request, finish: resolve });
        }),
    );
    vi.spyOn(ceval, 'createCeval').mockReturnValue({
      variant: 'xiangqi',
      preload: async () => {},
      evaluate,
      stop: vi.fn(),
      dispose: vi.fn(),
    });
    const onLines = vi.fn();
    const onEval = vi.fn();
    const panel = createEnginePanel({
      variant: 'xiangqi',
      onLines,
      onEval,
      ...(withHook ? { threat: () => offer.current } : {}),
    });
    const button = () => panel.el.querySelector<HTMLButtonElement>('.engine-panel__threat')!;
    const last = () => searches[searches.length - 1]!;
    return { panel, evaluate, button, last, onLines, onEval };
  }
  function cleanup(panel: { dispose(): void }) {
    panel.dispose();
    vi.restoreAllMocks();
    vi.useRealTimers();
  }

  it('is a target icon with a spoken name, not a word in the head', () => {
    const { panel, button } = mount({ current: { fen: FLIPPED } });
    try {
      expect(button().querySelector('.menu-glyph--target')).not.toBeNull();
      expect(button().textContent).toBe('');
      expect(button().getAttribute('aria-label')).toBeTruthy();
    } finally {
      cleanup(panel);
    }
  });

  it('searches the same position with the other side to move and flags its lines', async () => {
    const { panel, button, last, onLines, onEval } = mount({ current: { fen: FLIPPED } });
    try {
      panel.setPosition(['h2e2'], BASE, true, undefined, undefined, null, 1);
      panel.setOn(true);
      await vi.advanceTimersByTimeAsync(151);
      expect(last().request).toMatchObject({ movesUci: ['h2e2'], initialFen: BASE });
      expect(button().hidden).toBe(false);
      expect(button().getAttribute('aria-pressed')).toBe('false');

      button().click();
      await vi.advanceTimersByTimeAsync(0);
      expect(last().request).toMatchObject({ movesUci: [], initialFen: FLIPPED });
      expect(button().getAttribute('aria-pressed')).toBe('true');
      expect(panel.el.classList.contains('engine-panel--threat')).toBe(true);

      onEval.mockClear();
      last().request.onUpdate?.(update());
      expect(onLines).toHaveBeenLastCalledWith([LINE], expect.objectContaining({ threat: true }));
      // The threat score belongs to no position in the game: never kept.
      expect(onEval).not.toHaveBeenCalled();
    } finally {
      cleanup(panel);
    }
  });

  it('toggleThreat (the x key) starts the engine when it is off and toggles back', async () => {
    const { panel, evaluate, last } = mount({ current: { fen: FLIPPED } });
    try {
      panel.setPosition([], BASE);
      expect(evaluate).not.toHaveBeenCalled();
      panel.toggleThreat?.();
      await vi.advanceTimersByTimeAsync(151);
      expect(last().request).toMatchObject({ movesUci: [], initialFen: FLIPPED });
      panel.toggleThreat?.();
      await vi.advanceTimersByTimeAsync(151);
      expect(last().request).toMatchObject({ movesUci: [], initialFen: BASE });
    } finally {
      cleanup(panel);
    }
  });

  it('switches off on any navigation and stays on when the same position is set again', async () => {
    const offer: { current: Offer } = { current: { fen: FLIPPED } };
    const { panel, button, last } = mount(offer);
    try {
      panel.setPosition([], BASE);
      panel.setOn(true);
      await vi.advanceTimersByTimeAsync(151);
      button().click();
      await vi.advanceTimersByTimeAsync(0);
      expect(last().request).toMatchObject({ initialFen: FLIPPED });

      // A repaint of the same position keeps threat mode.
      panel.setPosition([], BASE);
      await vi.advanceTimersByTimeAsync(151);
      expect(button().getAttribute('aria-pressed')).toBe('true');
      expect(last().request).toMatchObject({ initialFen: FLIPPED });

      // A step to another position ends it: a normal search of the new position.
      offer.current = { fen: 'other b - - 0 1' };
      panel.setPosition(['h2e2'], BASE);
      await vi.advanceTimersByTimeAsync(151);
      expect(button().getAttribute('aria-pressed')).toBe('false');
      expect(panel.el.classList.contains('engine-panel--threat')).toBe(false);
      expect(last().request).toMatchObject({ movesUci: ['h2e2'], initialFen: BASE });
    } finally {
      cleanup(panel);
    }
  });

  it('is disabled, saying why, when the side to move is in check', async () => {
    const offer: { current: Offer } = { current: { inCheck: true } };
    const { panel, button, evaluate } = mount(offer);
    try {
      panel.setPosition([], BASE);
      expect(button().hidden).toBe(false);
      expect(button().disabled).toBe(true);
      expect(button().title).toBe('No threat while the side to move is in check');
      expect(button().getAttribute('aria-label')).toBe(
        'No threat while the side to move is in check',
      );
      panel.toggleThreat?.();
      await vi.advanceTimersByTimeAsync(151);
      expect(evaluate).not.toHaveBeenCalled();
      expect(button().getAttribute('aria-pressed')).toBe('false');

      // Out of check, the control is live again with its own description.
      offer.current = { fen: FLIPPED };
      panel.setPosition(['h2e2'], BASE);
      expect(button().disabled).toBe(false);
      expect(button().title).toBe(
        'Show threat: what the other side would play if it were its turn (x)',
      );
    } finally {
      cleanup(panel);
    }
  });

  it('has no button where the surface offers no threat mode', () => {
    const { panel, button } = mount({ current: null }, false);
    try {
      panel.setPosition([], BASE);
      expect(button().hidden).toBe(true);
    } finally {
      cleanup(panel);
    }
  });
});
