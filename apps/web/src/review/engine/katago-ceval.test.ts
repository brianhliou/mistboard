import { createGoState, goPosition, parseGoMove, playGoMove } from '@mistboard/game';
import { describe, expect, it, vi } from 'vitest';
import type { CevalHandle, CevalRequest, CevalUpdate } from './ceval-types.js';
import { goCevalState, goWinRateToCevalCp } from './go-ceval-core.js';
import {
  KATAGO_MAX_MULTIPV,
  KATAGO_SLICE_MS,
  KataGoCeval,
  KatagoCrashError,
  type KatagoEnvironment,
  KatagoGtpSession,
  type KatagoTransport,
  type KatagoTransportEvents,
  KatagoWithFallback,
  katagoAssetUrls,
  katagoBuildFor,
  katagoGtpConfig,
  katagoMaxMoves,
  katagoPvForState,
  katagoSearchMs,
  katagoSyncSuffix,
  katagoThreads,
  katagoUpdate,
  parseKatagoInfoLine,
} from './katago-ceval.js';

// KataGo's browser build behind the Go panel: its analysis lines parse into
// the panel's shape, the build follows what the browser offers, the GTP
// session matches replies to commands, searches run as time slices on one
// tree, and MistyGo answers whatever KataGo cannot.

// A line KataGo 1.18.2 printed in Node for the empty 9x9 board after E5.
const REAL_LINE =
  'info move D6 visits 16 edgeVisits 16 utility 0.952 winrate 0.995463 scoreMean 15.1263 ' +
  'scoreStdev 9.1 scoreLead 15.1263 scoreSelfplay 16.2 prior 0.372 lcb 0.97 utilityLcb 0.88 ' +
  'weight 16 order 0 pv D6 E6 D7 E7 G3 D4 rootInfo visits 60 utility 0.94 winrate 0.99 ' +
  'scoreSelfplay 15.9 scoreLead 14.9 scoreStdev 9.3';

// Lines the browser build (simd) printed in Node for maxmoves 3. After E5 C4,
// black to move: one `info` entry per move, best first, then the root.
const THREE_MOVE_LINE =
  'info move D3 visits 76 edgeVisits 76 utility 0.0385718 winrate 0.517219 scoreMean 0.0451584 ' +
  'scoreStdev 10.3868 scoreLead 0.0451584 scoreSelfplay 0.146226 prior 0.795046 lcb 0.479142 ' +
  'utilityLcb -0.0680441 weight 76 order 0 pv D3 F3 C3 G5 D7 C7 C6 D6 E6 B6 D5 ' +
  'info move C6 visits 8 edgeVisits 8 utility -0.0434949 winrate 0.487916 scoreMean -0.157244 ' +
  'scoreStdev 10.106 scoreLead -0.157244 scoreSelfplay -0.0914381 prior 0.0291333 lcb 0.38325 ' +
  'utilityLcb -0.336559 weight 8 order 1 pv C6 E3 F3 F2 F4 ' +
  'info move D7 visits 2 edgeVisits 2 utility -0.164146 winrate 0.441742 scoreMean -0.442887 ' +
  'scoreStdev 10.46 scoreLead -0.442887 scoreSelfplay -0.379681 prior 0.0334043 lcb -0.0934324 ' +
  'utilityLcb -1.66263 weight 2 order 2 pv D7 G6 ' +
  'rootInfo visits 87 utility 0.0352346 winrate 0.515731 scoreMean 0.0379151 scoreStdev 10.3914 ' +
  'scoreLead 0.0379151 scoreSelfplay 0.139769 weight 85.9919 rawStWrError -1 rawStScoreError -1 ' +
  'rawVarTimeLeft -1';
// After E5 alone, white to move: the position is symmetric, and KataGo lists
// C5's mirror images G5 and E7 as moves of their own.
const SYMMETRIC_LINE =
  'info move C5 visits 30 edgeVisits 30 winrate 0.535662 weight 30 order 0 pv C5 G4 D7 C4 B4 ' +
  'info move G5 visits 30 edgeVisits 30 winrate 0.535662 weight 30 isSymmetryOf C5 order 1 ' +
  'pv G5 C4 F7 G4 H4 ' +
  'info move E7 visits 30 edgeVisits 30 winrate 0.535662 weight 30 isSymmetryOf C5 order 2 ' +
  'pv E7 F3 C6 F7 F8 ' +
  'rootInfo visits 39 winrate 0.533367 weight 39';

describe('parseKatagoInfoLine', () => {
  it('reads the best move, its win rate, its line and the tree size', () => {
    expect(parseKatagoInfoLine(REAL_LINE)).toEqual({
      moves: [
        {
          move: 'D6',
          winrate: 0.995463,
          scoreLead: 15.1263,
          pv: ['D6', 'E6', 'D7', 'E7', 'G3', 'D4'],
        },
      ],
      rootVisits: 60,
    });
  });

  it('reads every move of a multi-move report, best first, and ignores ownership', () => {
    expect(parseKatagoInfoLine(THREE_MOVE_LINE)).toEqual({
      moves: [
        {
          move: 'D3',
          winrate: 0.517219,
          scoreLead: 0.0451584,
          pv: ['D3', 'F3', 'C3', 'G5', 'D7', 'C7', 'C6', 'D6', 'E6', 'B6', 'D5'],
        },
        { move: 'C6', winrate: 0.487916, scoreLead: -0.157244, pv: ['C6', 'E3', 'F3', 'F2', 'F4'] },
        { move: 'D7', winrate: 0.441742, scoreLead: -0.442887, pv: ['D7', 'G6'] },
      ],
      rootVisits: 87,
    });
    expect(parseKatagoInfoLine(SYMMETRIC_LINE)?.moves.map((m) => m.symmetryOf)).toEqual([
      undefined,
      'C5',
      'C5',
    ]);
    const line =
      'info move E5 visits 9 winrate 0.4 pv E5 pass info move C3 visits 3 winrate 0.3 pv C3 ' +
      'rootInfo visits 13 winrate 0.41 ownership 0.1 0.2 0.3';
    expect(parseKatagoInfoLine(line)).toEqual({
      moves: [
        { move: 'E5', winrate: 0.4, pv: ['E5', 'pass'] },
        { move: 'C3', winrate: 0.3, pv: ['C3'] },
      ],
      rootVisits: 13,
    });
  });

  it('is null for anything but an analysis report', () => {
    for (const line of ['play D6', '=3', '', 'info', 'info move D6 visits 3 pv D6'])
      expect(parseKatagoInfoLine(line)).toBeNull();
  });
});

describe('katagoUpdate', () => {
  const state = goCevalState({ movesUci: ['E5', 'C4'] });
  const info = parseKatagoInfoLine(THREE_MOVE_LINE)!;

  it('reports one line per move, as many as asked, each with its own score', () => {
    const update = katagoUpdate(state, info, 50, 3);
    expect(update).toEqual({
      depth: 11,
      seldepth: 11,
      nodes: 87,
      nps: 50,
      lines: [
        {
          multipv: 1,
          depth: 11,
          scoreCp: goWinRateToCevalCp(0.517219),
          scoreLead: 0.0451584,
          mate: null,
          pvUci: ['D3', 'F3', 'C3', 'G5', 'D7', 'C7', 'C6', 'D6', 'E6', 'B6', 'D5'],
        },
        {
          multipv: 2,
          depth: 5,
          scoreCp: goWinRateToCevalCp(0.487916),
          scoreLead: -0.157244,
          mate: null,
          pvUci: ['C6', 'E3', 'F3', 'F2', 'F4'],
        },
        {
          multipv: 3,
          depth: 2,
          scoreCp: goWinRateToCevalCp(0.441742),
          scoreLead: -0.442887,
          mate: null,
          pvUci: ['D7', 'G6'],
        },
      ],
    });
    expect(katagoUpdate(state, info, 50, 2)?.lines.map((l) => l.pvUci[0])).toEqual(['D3', 'C6']);
    expect(katagoUpdate(state, info, 50)?.lines).toHaveLength(1);
  });

  it('drops a move the kernel refuses and numbers the rest from 1', () => {
    const withIllegal = parseKatagoInfoLine(
      'info move E5 visits 9 winrate 0.5 pv E5 D6 info move C3 visits 3 winrate 0.3 pv C3 ' +
        'rootInfo visits 13',
    )!;
    const update = katagoUpdate(state, withIllegal, 0, 3);
    expect(update?.lines.map((l) => [l.multipv, l.pvUci])).toEqual([[1, ['C3']]]);
    expect(update?.depth).toBe(1);
  });

  it('leaves out the mirror images of a move in a symmetric position', () => {
    const symmetric = goCevalState({ movesUci: ['E5'] });
    const update = katagoUpdate(symmetric, parseKatagoInfoLine(SYMMETRIC_LINE)!, 0, 3);
    expect(update?.lines.map((l) => l.pvUci[0])).toEqual(['C5']);
  });

  it('asks for enough moves that mirror images cannot crowd out the lines', () => {
    expect(katagoMaxMoves(1)).toBe(1);
    expect(katagoMaxMoves(3)).toBe(24);
    expect(katagoMaxMoves(KATAGO_MAX_MULTIPV)).toBe(40);
    expect(katagoMaxMoves(20)).toBe(82);
  });
});

describe('katagoPvForState', () => {
  it('keeps the moves the kernel takes and cuts the line at the first it refuses', () => {
    const state = goCevalState({ movesUci: ['E5'] });
    expect(katagoPvForState(state, ['D6', 'pass', 'C3'])).toEqual(['D6', 'pass', 'C3']);
    // E5 is occupied; nothing after it is shown.
    expect(katagoPvForState(state, ['D6', 'E5', 'C3'])).toEqual(['D6']);
    expect(katagoPvForState(state, ['Z1'])).toEqual([]);
  });
});

const env = (over: Partial<KatagoEnvironment> = {}): KatagoEnvironment => ({
  crossOriginIsolated: true,
  sharedArrayBuffer: true,
  worker: true,
  validate: () => true,
  ...over,
});

describe('katagoBuildFor', () => {
  it('picks the FMA build with relaxed SIMD and the plain SIMD build without it', () => {
    expect(katagoBuildFor(env())).toBe('fma');
    // Safari: SIMD, no relaxed SIMD.
    let probes = 0;
    expect(katagoBuildFor(env({ validate: () => ++probes === 1 }))).toBe('simd');
  });

  it('leaves Go to MistyGo without isolation, threads, workers or SIMD', () => {
    expect(katagoBuildFor(env({ crossOriginIsolated: false }))).toBeNull();
    expect(katagoBuildFor(env({ sharedArrayBuffer: false }))).toBeNull();
    expect(katagoBuildFor(env({ worker: false }))).toBeNull();
    expect(katagoBuildFor(env({ validate: () => false }))).toBeNull();
  });

  it('probes with modules a real WebAssembly accepts', () => {
    const seen: Uint8Array[] = [];
    katagoBuildFor(
      env({
        validate: (bytes) => {
          seen.push(bytes);
          return true;
        },
      }),
    );
    expect(seen).toHaveLength(2);
    // Node's WebAssembly has SIMD; the probe must at least be well formed.
    expect(WebAssembly.validate(seen[0] as BufferSource)).toBe(true);
  });
});

describe('katagoAssetUrls', () => {
  it('names the build in the worker URL, which its pthreads load from', () => {
    for (const build of ['simd', 'fma'] as const) {
      const urls = katagoAssetUrls(build);
      expect(new URL(urls.worker, 'https://x.test').searchParams.get('build')).toBe(build);
    }
  });
});

describe('config and budgets', () => {
  it('leaves one core and uses at most four threads', () => {
    expect(katagoThreads(undefined)).toBe(1);
    expect(katagoThreads(2)).toBe(1);
    expect(katagoThreads(8)).toBe(4);
  });

  it('writes every key KataGo requires and reports the side to move', () => {
    const config = katagoGtpConfig(3);
    for (const key of [
      'logAllGTPCommunication = false',
      'resignThreshold = -0.9',
      'resignConsecTurns = 3',
      'reportAnalysisWinratesAs = SIDETOMOVE',
      'numSearchThreads = 3',
      'allowResignation = false',
      'friendlyPass = false',
      'cleanupBeforePass = false',
    ])
      expect(config).toContain(`${key}\n`);
  });

  it('meets a search time as given and maps depth and effort onto their bands', () => {
    expect(katagoSearchMs({ searchMs: 3_500 })).toBe(3_500);
    expect(katagoSearchMs({ effort: 'quick' })).toBe(2_000);
    expect(katagoSearchMs({})).toBe(5_000);
    expect(katagoSearchMs({ maxDepth: 20 })).toBe(12_000);
    expect(katagoSearchMs({ effort: 'infinite', searchMs: 3_000 })).toBeNull();
  });

  it('sends only the new moves when the position extends the last one', () => {
    const before = ['clear_board', 'komi 7', 'play B E5'];
    expect(katagoSyncSuffix(before, [...before, 'play W C3'])).toEqual(['play W C3']);
    expect(katagoSyncSuffix(before, before)).toEqual([]);
    expect(katagoSyncSuffix(null, before)).toEqual(before);
    // A take-back starts over.
    expect(katagoSyncSuffix(before, before.slice(0, 2))).toEqual(before.slice(0, 2));
  });
});

describe('KatagoGtpSession', () => {
  it('matches numbered replies, streams a reply as it comes and reports errors', async () => {
    const sent: string[] = [];
    const session = new KatagoGtpSession({ send: (line) => sent.push(line), terminate() {} });
    const streamed: string[] = [];
    const first = session.command('boardsize 9');
    const second = session.command('kata-search_analyze b', (line) => streamed.push(line));
    const third = session.command('play B Z9');
    expect(sent).toEqual(['1 boardsize 9', '2 kata-search_analyze b', '3 play B Z9']);
    for (const line of ['GTP ready', '=1 ', '', '=2', 'info move E5', 'play E5', '', '?3 bad', ''])
      session.line(line);
    await expect(first).resolves.toEqual({ ok: true, lines: [''] });
    await expect(second).resolves.toEqual({ ok: true, lines: ['', 'info move E5', 'play E5'] });
    await expect(third).resolves.toEqual({ ok: false, lines: ['bad'] });
    expect(streamed).toEqual(['info move E5', 'play E5']);
  });

  it('rejects every waiting command when the worker dies', async () => {
    const session = new KatagoGtpSession({ send() {}, terminate() {} });
    const waiting = session.command('boardsize 9');
    session.fail(new KatagoCrashError('gone'));
    await expect(waiting).rejects.toThrow('gone');
    await expect(session.command('komi 7')).rejects.toThrow('gone');
  });
});

/** A KataGo stand-in speaking GTP: each search slice advances the clock by
 *  its maxTime and grows the tree by `visitsPerSlice`. */
function fakeKatago(opts: { visitsPerSlice?: number; failLoad?: boolean; reject?: RegExp } = {}) {
  const clock = { t: 0 };
  const commands: string[] = [];
  let events: KatagoTransportEvents | null = null;
  let maxTime = 0.5;
  let visits = 0;
  let moves = 0;
  const transport: KatagoTransport = {
    send(line) {
      const [, id, text] = /^(\d+) (.*)$/.exec(line) as RegExpExecArray;
      commands.push(text as string);
      const out: string[] = [];
      if (opts.reject?.test(text as string)) out.push(`?${id} illegal move`, '');
      else if (text?.startsWith('kata-set-param maxTime ')) {
        maxTime = Number(text.split(' ')[2]);
        out.push(`=${id} `, '');
      } else if (text?.startsWith('kata-search_analyze')) {
        visits += opts.visitsPerSlice ?? 100;
        clock.t += maxTime * 1000;
        const maxMoves = Number(/maxmoves (\d+)/.exec(text)?.[1] ?? 1);
        const segments = [
          `info move C3 visits ${visits - 1} winrate 0.25 pv C3 D3`,
          'info move G7 visits 1 winrate 0.2 pv G7 C3',
          'info move D4 visits 1 winrate 0.1 pv D4',
        ].slice(0, maxMoves);
        out.push(`=${id}`, `${segments.join(' ')} rootInfo visits ${visits}`, 'play C3', '');
      } else {
        if (text?.startsWith('clear_board')) moves = 0;
        if (text?.startsWith('play')) moves++;
        // Any change of position starts a new tree.
        if (text?.startsWith('clear_board') || text?.startsWith('play')) visits = 0;
        out.push(`=${id} `, '');
      }
      // A search answers on a later task, as the worker's messages do, so a
      // test can stop or kill it between slices.
      const deliver = () => {
        for (const reply of out) events?.line(reply);
      };
      if (text?.startsWith('kata-search_analyze')) setTimeout(deliver, 0);
      else queueMicrotask(deliver);
    },
    terminate() {},
  };
  const factory = async (e: KatagoTransportEvents) => {
    events = e;
    if (opts.failLoad) throw new KatagoCrashError('no wasm');
    e.progress({ loaded: 12, total: 12 });
    return transport;
  };
  return {
    clock,
    commands,
    moves: () => moves,
    die: () => events?.fail(new KatagoCrashError('worker died')),
    handle: () => new KataGoCeval(factory, () => clock.t),
  };
}

const evaluate = (handle: CevalHandle, req: Partial<CevalRequest> = {}) =>
  handle.evaluate({ movesUci: [], ...req });

describe('KataGoCeval', () => {
  it('sets up once, plays the position and searches in slices until the time is spent', async () => {
    const fake = fakeKatago();
    const handle = fake.handle();
    const progress = vi.fn();
    await handle.preload(progress);
    expect(progress).toHaveBeenCalledWith({ loaded: 12, total: 12 });
    const updates: CevalUpdate[] = [];
    const result = await evaluate(handle, {
      movesUci: ['E5'],
      searchMs: 1_200,
      onUpdate: (u) => updates.push(u),
    });
    expect(fake.commands).toEqual([
      'boardsize 9',
      'kata-set-rules chinese-ogs',
      'clear_board',
      'komi 7',
      'play B E5',
      `kata-set-param maxTime ${KATAGO_SLICE_MS / 1000}`,
      'kata-search_analyze w interval 10 maxmoves 1 rootInfo true',
      'kata-search_analyze w interval 10 maxmoves 1 rootInfo true',
      'kata-set-param maxTime 0.2',
      'kata-search_analyze w interval 10 maxmoves 1 rootInfo true',
    ]);
    expect(updates.map((u) => u.nodes)).toEqual([100, 200, 300]);
    expect(result).toEqual({
      depth: 2,
      seldepth: 2,
      nodes: 300,
      nps: Math.round((300 - 100) / 1.2),
      lines: [{ multipv: 1, depth: 2, scoreCp: -500, mate: null, pvUci: ['C3', 'D3'] }],
    });
  });

  it('keeps the tree for a position that extends the last one', async () => {
    const fake = fakeKatago();
    const handle = fake.handle();
    await evaluate(handle, { movesUci: ['E5'], searchMs: 400 });
    fake.commands.length = 0;
    await evaluate(handle, { movesUci: ['E5', 'C3'], searchMs: 400 });
    expect(fake.commands.filter((c) => !c.startsWith('kata-'))).toEqual(['play W C3']);
    expect(fake.commands.at(-1)).toMatch(/^kata-search_analyze b /);
  });

  it('asks for the lines the panel requests and reports each', async () => {
    const fake = fakeKatago();
    const handle = fake.handle();
    expect(handle.maxMultiPv).toBe(KATAGO_MAX_MULTIPV);
    const result = await evaluate(handle, { movesUci: ['E5'], searchMs: 300, multiPv: 3 });
    expect(fake.commands.at(-1)).toBe(
      'kata-search_analyze w interval 10 maxmoves 24 rootInfo true',
    );
    expect(result.lines.map((l) => [l.multipv, l.pvUci, l.scoreCp])).toEqual([
      [1, ['C3', 'D3'], goWinRateToCevalCp(0.25)],
      [2, ['G7', 'C3'], goWinRateToCevalCp(0.2)],
      [3, ['D4'], goWinRateToCevalCp(0.1)],
    ]);
    // More than the panel offers is held to its most.
    await evaluate(handle, { movesUci: ['E5'], searchMs: 300, multiPv: 9 });
    expect(fake.commands.at(-1)).toMatch(/ maxmoves 40 /);
  });

  it('stops: the stopped search never answers and the next one runs after it', async () => {
    const fake = fakeKatago();
    const handle = fake.handle();
    const stopped = vi.fn();
    void evaluate(handle, { movesUci: ['E5'], effort: 'infinite' }).then(stopped);
    await new Promise((resolve) => setTimeout(resolve, 0));
    handle.stop();
    const next = await evaluate(handle, { movesUci: ['E5', 'D4'], searchMs: 300 });
    expect(next.lines[0]?.pvUci).toEqual(['C3', 'D3']);
    expect(stopped).not.toHaveBeenCalled();
  });

  it('ends an unlimited search when the tree stops growing at the visit cap', async () => {
    const fake = fakeKatago({ visitsPerSlice: 0 });
    const handle = fake.handle();
    const result = await evaluate(handle, { effort: 'infinite' });
    expect(result.nodes).toBe(0);
    expect(fake.commands.filter((c) => c.startsWith('kata-search_analyze'))).toHaveLength(2);
  });

  it('places a set-up position with set_position and searches for the side to move', async () => {
    const fake = fakeKatago();
    const handle = fake.handle();
    let set = createGoState({ size: 9, komi: 6.5 });
    for (const move of ['E5', 'C3', 'G7']) {
      const next = playGoMove(set, parseGoMove(move, 9)!);
      if (!next.ok) throw new Error('setup');
      set = next.state;
    }
    // The analysis board sends each node as a position with no moves after it.
    await evaluate(handle, {
      initialFen: goPosition(set),
      movesUci: ['D4'],
      searchMs: 200,
    });
    expect(fake.commands.filter((c) => !c.startsWith('kata-'))).toEqual([
      'boardsize 9',
      'clear_board',
      'komi 6.5',
      'set_position W C3 B E5 B G7',
      'play W D4',
    ]);
    expect(fake.commands.at(-1)).toMatch(/^kata-search_analyze b /);
  });

  it('refuses a position KataGo cannot be given, and answers a counted one empty', async () => {
    const handle = fakeKatago().handle();
    await expect(
      evaluate(handle, { initialFen: goPosition(createGoState({ size: 13 })) }),
    ).rejects.toThrow(/cannot be given/);
    const counted = await evaluate(handle, { movesUci: ['E5', 'pass', 'pass'] });
    expect(counted.lines).toEqual([]);
  });
});

/** A MistyGo stand-in. */
function fakeMisty() {
  const calls: CevalRequest[] = [];
  const handle: CevalHandle = {
    variant: 'go',
    preload: async () => {},
    evaluate: async (req) => {
      calls.push(req);
      return { depth: 1, seldepth: 1, nodes: 7, nps: 0, lines: [] };
    },
    stop() {},
    dispose() {},
  };
  return { calls, handle };
}

describe('KatagoWithFallback', () => {
  it('runs MistyGo alone where the browser cannot run KataGo', async () => {
    const misty = fakeMisty();
    const createKatago = vi.fn();
    const handle = new KatagoWithFallback(null, createKatago, () => misty.handle);
    expect(handle.engineName).toBe('MistyGo');
    expect(handle.maxMultiPv).toBe(1);
    expect((await evaluate(handle)).nodes).toBe(7);
    expect(createKatago).not.toHaveBeenCalled();
    expect(handle.usingFallback).toBe(true);
  });

  it('answers with KataGo where it runs and names it', async () => {
    const fake = fakeKatago();
    const misty = fakeMisty();
    const handle = new KatagoWithFallback(
      'fma',
      () => fake.handle(),
      () => misty.handle,
    );
    expect(handle.engineName).toBe('KataGo');
    expect(handle.engineLabel).toEqual({ kind: 'net', netBytes: 12_003_213 });
    expect(handle.maxMultiPv).toBe(KATAGO_MAX_MULTIPV);
    expect((await evaluate(handle, { searchMs: 300 })).nodes).toBe(100);
    expect(misty.calls).toHaveLength(0);
  });

  it('falls back for good when KataGo will not load', async () => {
    const misty = fakeMisty();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const handle = new KatagoWithFallback(
      'simd',
      () => fakeKatago({ failLoad: true }).handle(),
      () => misty.handle,
    );
    await handle.preload();
    expect(handle.usingFallback).toBe(true);
    expect(handle.engineName).toBe('MistyGo');
    expect((await evaluate(handle)).nodes).toBe(7);
    warn.mockRestore();
  });

  it('falls back for good when the worker dies mid-search', async () => {
    const fake = fakeKatago();
    const misty = fakeMisty();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const handle = new KatagoWithFallback(
      'fma',
      () => fake.handle(),
      () => misty.handle,
    );
    await handle.preload();
    const pending = evaluate(handle, { effort: 'infinite' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    fake.die();
    expect((await pending).nodes).toBe(7);
    expect(handle.usingFallback).toBe(true);
    warn.mockRestore();
  });

  it('hands one position KataGo cannot take to MistyGo and keeps KataGo for the next', async () => {
    const fake = fakeKatago({ reject: /^play W C3$/ });
    const misty = fakeMisty();
    const handle = new KatagoWithFallback(
      'fma',
      () => fake.handle(),
      () => misty.handle,
    );
    expect((await evaluate(handle, { movesUci: ['E5', 'C3'], searchMs: 300 })).nodes).toBe(7);
    expect(handle.engineName).toBe('MistyGo');
    expect(handle.maxMultiPv).toBe(1);
    expect((await evaluate(handle, { movesUci: ['E5', 'D4'], searchMs: 300 })).nodes).toBe(100);
    expect(handle.engineName).toBe('KataGo');
    expect(handle.usingFallback).toBe(false);
    // The rejected sync left the engine's position unknown, so it started over.
    expect(fake.commands.filter((c) => c === 'clear_board')).toHaveLength(2);
  });

  it('passes a bad request through instead of giving up on KataGo', async () => {
    const handle = new KatagoWithFallback(
      'fma',
      () => fakeKatago().handle(),
      () => fakeMisty().handle,
    );
    await expect(evaluate(handle, { movesUci: ['E5', 'E5'] })).rejects.toThrow(/Illegal Go move/);
    expect(handle.usingFallback).toBe(false);
  });
});
