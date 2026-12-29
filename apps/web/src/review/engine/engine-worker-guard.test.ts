import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as analytics from '../../analytics.js';
import * as ceval from './ceval.js';
import type { CevalHandle, CevalRequest } from './ceval-types.js';
import { createEnginePanel } from './engine-panel.js';
import { PikafishCeval } from './pikafish-ceval.js';
import { PikaJieQiCeval } from './pikajieqi-ceval.js';

const TRAP = 'Uncaught RuntimeError: Out of bounds memory access';

/** A worker whose searches run until told otherwise, and which can die. */
class MortalWorker {
  static all: MortalWorker[] = [];
  /** Workers from this index on die as they start. */
  static dieOnInitFrom = Number.POSITIVE_INFINITY;
  readonly index = MortalWorker.all.length;
  readonly commands: string[] = [];
  terminated = 0;
  /** A search that no longer answers `stop`, as one about to trap may not. */
  deaf = false;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  onmessageerror: ((event: MessageEvent) => void) | null = null;
  private listeners = new Set<(event: MessageEvent) => void>();

  constructor(_url: string | URL) {
    MortalWorker.all.push(this);
  }
  addEventListener(_type: string, listener: (event: MessageEvent) => void): void {
    this.listeners.add(listener);
  }
  removeEventListener(_type: string, listener: (event: MessageEvent) => void): void {
    this.listeners.delete(listener);
  }
  postMessage(message: { type: string; command?: string }): void {
    if (message.type === 'init') {
      queueMicrotask(() => {
        if (this.index >= MortalWorker.dieOnInitFrom) this.die();
        else this.emit({ type: 'ready' });
      });
      return;
    }
    const command = message.command ?? '';
    this.commands.push(command);
    const reply = { uci: 'uciok', isready: 'readyok', stop: 'bestmove a0a1' }[command];
    if (reply && !(this.deaf && command === 'stop')) queueMicrotask(() => this.line(reply));
  }
  terminate(): void {
    this.terminated += 1;
  }
  line(line: string): void {
    this.emit({ type: 'line', line });
  }
  finish(depth: number): void {
    this.line(`info depth ${depth} seldepth 9 multipv 1 score cp 24 nodes 9 nps 9 pv a0a1`);
    this.line('bestmove a0a1');
  }
  emit(data: unknown): void {
    const event = { data } as MessageEvent;
    this.onmessage?.(event);
    for (const listener of [...this.listeners]) listener(event);
  }
  die(): ErrorEvent {
    const event = new ErrorEvent('error', { message: TRAP, cancelable: true });
    this.onerror?.(event);
    return event;
  }
  get searching(): boolean {
    return this.commands.some((command) => command.startsWith('go '));
  }
}

const worker = (index: number) => MortalWorker.all[index] as MortalWorker;
const searching = (index: number) =>
  vi.waitFor(() => expect(MortalWorker.all[index]?.searching).toBe(true));

beforeEach(() => {
  MortalWorker.all = [];
  MortalWorker.dieOnInitFrom = Number.POSITIVE_INFINITY;
  vi.stubGlobal('Worker', MortalWorker);
  vi.stubGlobal('navigator', {
    hardwareConcurrency: 8,
    languages: ['en'],
    userAgent: 'test',
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe.each<[string, () => CevalHandle, number | null]>([
  ['pikafish-ceval', () => new PikafishCeval('xiangqi'), 1],
  // One search thread always, and Threads is never sent.
  ['pikajieqi-ceval', () => new PikaJieQiCeval('jieqi'), null],
])('%s when its worker dies', (source, create, restartThreads) => {
  const request = (over: Partial<CevalRequest> = {}): CevalRequest => ({
    movesUci: ['a1a2'],
    initialFen: '4k4/9/9/9/9/9/9/9/9/R3K4 w - - 0 1',
    searchMs: 5_000,
    ...over,
  });

  it('restarts once on the least resources and finishes the same search', async () => {
    const handle = create();
    const result = handle.evaluate(request({ threads: 7, hashMb: 256 }));
    await searching(0);
    worker(0).die();
    await searching(1);
    expect(worker(0).terminated).toBe(1);
    const commands = worker(1).commands;
    expect(commands.filter((c) => c.startsWith('position'))).toEqual(
      worker(0).commands.filter((c) => c.startsWith('position')),
    );
    expect(commands.filter((c) => c.includes('name Hash'))).toEqual([
      'setoption name Hash value 16',
    ]);
    expect(commands.filter((c) => c.includes('name Threads'))).toEqual(
      restartThreads === null ? [] : [`setoption name Threads value ${restartThreads}`],
    );
    // Neither control is offered where the engine will not honour it.
    expect(handle.settings).toEqual({});
    worker(1).finish(12);
    await expect(result).resolves.toMatchObject({ depth: 12 });
    handle.dispose();
  });

  it('stops after the second death: rejects, and starts nothing again', async () => {
    const handle = create();
    const result = handle.evaluate(request());
    const failed = expect(result).rejects.toThrow(`${source}: worker error: ${TRAP}`);
    await searching(0);
    worker(0).die();
    await searching(1);
    worker(1).die();
    await failed;
    await expect(handle.evaluate(request())).rejects.toThrow('worker error');
    await expect(handle.preload()).rejects.toThrow('worker error');
    expect(MortalWorker.all.map((w) => w.terminated)).toEqual([1, 1]);
    handle.dispose();
  });

  it('counts one death when every search thread reports it, and silences the rest', async () => {
    const handle = create();
    const result = handle.evaluate(request());
    await searching(0);
    const events = Array.from({ length: 6 }, () => worker(0).die());
    expect(events.map((event) => event.defaultPrevented)).toEqual([
      false,
      true,
      true,
      true,
      true,
      true,
    ]);
    await searching(1);
    worker(0).die();
    worker(1).finish(9);
    await expect(result).resolves.toMatchObject({ depth: 9 });
    expect(MortalWorker.all).toHaveLength(2);
    expect(worker(0).terminated).toBe(1);
    handle.dispose();
  });

  it('treats an unreadable message and a late error message as a death', async () => {
    const handle = create();
    const result = handle.evaluate(request());
    const failed = expect(result).rejects.toThrow('unreachable');
    await searching(0);
    worker(0).onmessageerror?.(new MessageEvent('messageerror'));
    await searching(1);
    worker(1).emit({ type: 'error', error: 'unreachable' });
    await failed;
    handle.dispose();
  });

  it('retries a death on the way up once', async () => {
    MortalWorker.dieOnInitFrom = 0;
    const handle = create();
    await expect(handle.preload()).rejects.toThrow('worker error');
    expect(MortalWorker.all).toHaveLength(2);
    handle.dispose();
  });

  it('restarts for the next position when it died with no search running', async () => {
    const handle = create();
    const first = handle.evaluate(request());
    await searching(0);
    worker(0).finish(5);
    await first;
    worker(0).die();
    expect(MortalWorker.all).toHaveLength(1);
    const second = handle.evaluate(request());
    await searching(1);
    worker(1).finish(6);
    await expect(second).resolves.toMatchObject({ depth: 6 });
    handle.dispose();
  });

  it('does not resume a search that was stopped or replaced', async () => {
    const handle = create();
    const old = handle.evaluate(request({ movesUci: ['a1a2'] }));
    await searching(0);
    worker(0).deaf = true;
    const next = handle.evaluate(request({ movesUci: ['a1a3'] }));
    await vi.waitFor(() => expect(worker(0).commands).toContain('stop'));
    worker(0).die();
    await expect(old).resolves.toMatchObject({ lines: [] });
    await searching(1);
    expect(worker(1).commands.filter((c) => c.startsWith('position'))).toHaveLength(1);
    worker(1).finish(7);
    await expect(next).resolves.toMatchObject({ depth: 7 });
    handle.dispose();
  });
});

describe('the engine panel when the engine dies', () => {
  const failures = (track: { mock: { calls: unknown[][] } }) =>
    track.mock.calls.filter(([event]) => event === 'engine_failed');

  function openPanel() {
    vi.spyOn(ceval, 'cevalSupported').mockReturnValue(true);
    const track = vi.spyOn(analytics, 'track');
    const panel = createEnginePanel({ variant: 'xiangqi' });
    document.body.append(panel.el);
    panel.setPosition([], undefined, true);
    panel.setOn(true);
    return { panel, track, text: () => panel.el.querySelector('.engine-panel__sub')?.textContent };
  }

  it('shows the lines of the restarted engine and reports no failure', async () => {
    const { panel, track, text } = openPanel();
    await searching(0);
    worker(0).die();
    await searching(1);
    worker(1).finish(14);
    await vi.waitFor(() => expect(text()).toContain('14'));
    expect(failures(track)).toEqual([]);
    panel.dispose();
  });

  it('says the engine stopped, once, when the restart dies too', async () => {
    const { panel, track, text } = openPanel();
    await searching(0);
    worker(0).die();
    await searching(1);
    worker(1).die();
    const message = 'The engine stopped working. Reload the page to try again.';
    await vi.waitFor(() => expect(text()).toBe(message));
    // Neither the switch nor another position starts a third worker or a second event.
    panel.setOn(false);
    panel.setOn(true);
    await vi.waitFor(() => expect(text()).toBe(message));
    panel.setPosition(['h3e3'], undefined, true);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(text()).toBe(message);
    expect(MortalWorker.all).toHaveLength(2);
    expect(failures(track)).toEqual([
      [
        'engine_failed',
        expect.objectContaining({
          stage: 'search',
          reason: 'crashed',
          source: 'pikafish-ceval',
          variant: 'xiangqi',
        }),
      ],
    ]);
    panel.dispose();
  });
});
