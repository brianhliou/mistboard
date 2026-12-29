import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applyJungleMove,
  createInitialJungleState,
  engineUciToJungleMove,
  getJungleLegalMoves,
  isJungleLegalMove,
  type JungleGameState,
  type JungleMove,
  jungleMoveToEngineUci,
  jungleRepSeedFens,
  moveJudgment,
  winPercent,
} from '@mistboard/game';
import { type AnalysisJobProgress, withAnalysisJobProgress } from './analysis-job-progress.js';
import type { AnalysisProgress } from './game-analysis-kernel.js';
import type { SweepPlyEval } from './game-analysis-sweep.js';
import {
  analyzeJunglePostgame,
  extendJungleLine,
  isVacuousAnalysis,
  JUNGLE_ANALYSIS_ENGINE_ID,
  JUNGLE_LINE_MAX_SEARCHES,
  JUNGLE_LINE_PLIES,
  type JungleAnalysisCache,
  type JungleGameAnalysis,
  resolveJungleAnalysis,
  VacuousAnalysisError,
} from './jungle-analysis.js';

// A few real legal moves, taken from the kernel so they are always valid (jungle has
// no 2-move win, so this stays in the playing phase — exactly what we want to exercise
// the per-ply evaluate path).
function openingMoves(count: number): JungleMove[] {
  let state = createInitialJungleState('t');
  const moves: JungleMove[] = [];
  for (let i = 0; i < count; i += 1) {
    const move = getJungleLegalMoves(state)[0]!;
    moves.push(move);
    state = applyJungleMove(state, move);
  }
  return moves;
}

function memoryCache(): JungleAnalysisCache & { saves: number } {
  const store = new Map<string, SweepPlyEval[]>();
  const cache = {
    saves: 0,
    async get(roomId: string, engineId: string, depth: number) {
      return store.get(`${roomId}:${engineId}:${depth}`) ?? null;
    },
    async save(roomId: string, engineId: string, depth: number, plies: SweepPlyEval[]) {
      cache.saves += 1;
      store.set(`${roomId}:${engineId}:${depth}`, plies);
    },
  };
  return cache;
}

test('analyzeJunglePostgame reconstructs N+1 plies and evaluates each playing position', async () => {
  const moves = openingMoves(4);
  const seenTurns: string[] = [];
  // Injected evaluator: the sweep is exercised without spawning the engine binary.
  const analysis = await analyzeJunglePostgame(moves, async (state) => {
    assert.equal(state.status.type, 'playing');
    seenTurns.push(state.status.type === 'playing' ? state.status.turn : 'x');
    return { cp: 42, mate: null, best: 'z' };
  });

  // Ply 0 (initial) .. ply N (after the last move): N+1 contiguous points.
  assert.equal(analysis.plies.length, moves.length + 1);
  analysis.plies.forEach((ply, i) => {
    assert.equal(ply.ply, i);
  });
  // Reconstruction walked the true move history, red moving first, alternating.
  assert.deepEqual(seenTurns, ['red', 'black', 'red', 'black', 'red']);
  assert.ok(analysis.plies.every((ply) => ply.cp === 42));
  assert.equal(analysis.engineId, JUNGLE_ANALYSIS_ENGINE_ID);
});

test('resolveJungleAnalysis: pure cache read misses without computing', async () => {
  const cache = memoryCache();
  let computes = 0;
  const analyze = async (): Promise<JungleGameAnalysis> => {
    computes += 1;
    return { engineId: JUNGLE_ANALYSIS_ENGINE_ID, depth: 12, plies: [] };
  };
  const result = await resolveJungleAnalysis('room-a', [], cache, analyze, false);
  assert.equal(result, null);
  assert.equal(computes, 0);
  assert.equal(cache.saves, 0);
});

test('resolveJungleAnalysis computes once, persists, then serves from cache', async () => {
  const cache = memoryCache();
  let computes = 0;
  const analyze = async (): Promise<JungleGameAnalysis> => {
    computes += 1;
    return {
      engineId: JUNGLE_ANALYSIS_ENGINE_ID,
      depth: 12,
      plies: [{ ply: 0, cp: 0, mate: null, best: null }],
    };
  };
  const first = await resolveJungleAnalysis('room-b', [], cache, analyze, true);
  assert.ok(first);
  assert.equal(computes, 1);
  assert.equal(cache.saves, 1);

  // Second viewer: served from cache, no recompute.
  const second = await resolveJungleAnalysis('room-b', [], cache, analyze, true);
  assert.ok(second);
  assert.equal(computes, 1);
  assert.deepEqual(second!.plies, first!.plies);
});

test('resolveJungleAnalysis coalesces concurrent viewers into one compute', async () => {
  const cache = memoryCache();
  let computes = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const analyze = async (): Promise<JungleGameAnalysis> => {
    computes += 1;
    await gate;
    return { engineId: JUNGLE_ANALYSIS_ENGINE_ID, depth: 12, plies: [] };
  };
  const a = resolveJungleAnalysis('room-c', [], cache, analyze, true);
  const b = resolveJungleAnalysis('room-c', [], cache, analyze, true);
  release();
  await Promise.all([a, b]);
  assert.equal(computes, 1);
  assert.equal(cache.saves, 1);
});

test('isVacuousAnalysis flags an all-null sweep but not a scored or empty one', () => {
  assert.equal(
    isVacuousAnalysis([
      { ply: 0, cp: null, mate: null, best: 'a1b1' },
      { ply: 1, cp: null, mate: null, best: 'c7d7' },
    ]),
    true,
  );
  // One real score anywhere → not vacuous.
  assert.equal(
    isVacuousAnalysis([
      { ply: 0, cp: null, mate: null, best: 'a1b1' },
      { ply: 1, cp: 3, mate: null, best: 'c7d7' },
    ]),
    false,
  );
  // A mate-only ply still counts as scored.
  assert.equal(isVacuousAnalysis([{ ply: 0, cp: null, mate: 2, best: null }]), false);
  // Empty is "nothing to judge", not "engine broken".
  assert.equal(isVacuousAnalysis([]), false);
});

test('resolveJungleAnalysis fails closed on a scoreless sweep: throws and caches nothing', async () => {
  const cache = memoryCache();
  const analyze = async (): Promise<JungleGameAnalysis> => ({
    engineId: JUNGLE_ANALYSIS_ENGINE_ID,
    depth: 12,
    // Engine emitted moves but no evals — the broken-binary signature.
    plies: [
      { ply: 0, cp: null, mate: null, best: 'a1b1' },
      { ply: 1, cp: null, mate: null, best: 'c7d7' },
    ],
  });
  await assert.rejects(
    resolveJungleAnalysis('room-vacuous', [], cache, analyze, true),
    VacuousAnalysisError,
  );
  // Nothing persisted, so a fixed engine can recompute later.
  assert.equal(cache.saves, 0);
  // And the in-flight key was cleared (a retry re-runs rather than wedging).
  await assert.rejects(
    resolveJungleAnalysis('room-vacuous', [], cache, analyze, true),
    VacuousAnalysisError,
  );
});

test('JUNGLE_ANALYSIS_ENGINE_ID is a stable, version-tagged identifier', () => {
  assert.match(JUNGLE_ANALYSIS_ENGINE_ID, /^misty-jungle-analysis@/);
});

// ── The better lines ─────────────────────────────────────────────────────────

function positions(moves: readonly JungleMove[]): JungleGameState[] {
  const states = [createInitialJungleState('t')];
  for (const move of moves) states.push(applyJungleMove(states.at(-1)!, move));
  return states;
}

/** A stand-in engine: always answers the last legal move, never the first one
 *  openingMoves plays, and scores the position by its ply. */
function scripted(cpAt: (ply: number) => number, plyOf: (state: JungleGameState) => number) {
  return async (state: JungleGameState) => ({
    cp: cpAt(plyOf(state)),
    mate: null,
    best: jungleMoveToEngineUci(getJungleLegalMoves(state).at(-1)!),
  });
}

test('a mistake gets a line several moves long that plays out from its position', async () => {
  const moves = openingMoves(4);
  const states = positions(moves);
  // Level, until Black's first move (ply 1 -> 2) hands Red the game.
  const cps = [0, 0, 900, 900, 900];
  let sweep = 0;
  const analysis = await analyzeJunglePostgame(
    moves,
    scripted(
      (ply) => cps[ply] ?? 900,
      () => sweep++,
    ),
  );
  assert.deepEqual(
    analysis.plies.filter((ply) => ply.pv).map((ply) => ply.ply),
    [1],
    'only the position the blunder was played from gets a line',
  );
  const { pv, best } = analysis.plies[1]!;
  assert.equal(pv![0], best);
  assert.equal(pv!.length, JUNGLE_LINE_PLIES);
  let state = states[1]!;
  for (const uci of pv!) {
    const move = engineUciToJungleMove(uci)!;
    assert.ok(isJungleLegalMove(state, move), `${uci} is legal where the line plays it`);
    state = applyJungleMove(state, move);
  }
  // Scores are the sweep's alone: the extra searches change no point of the chart.
  assert.deepEqual(
    analysis.plies.map((ply) => ply.cp),
    cps,
  );
});

test('an inaccuracy gets a line too', async () => {
  const moves = openingMoves(4);
  const judged = async (swing: number) => {
    let sweep = 0;
    const analysis = await analyzeJunglePostgame(
      moves,
      scripted(
        (ply) => (ply < 2 ? 0 : swing),
        () => sweep++,
      ),
    );
    const [before, after] = [0, swing].map((cp) => winPercent(cp, null, JUNGLE_ANALYSIS_ENGINE_ID));
    return { judgment: moveJudgment(after! - before!, 0), pv: analysis.plies[1]!.pv };
  };
  const swings = Array.from({ length: 60 }, (_, i) => (i + 1) * 10);
  const results = await Promise.all(swings.map(judged));
  const inaccuracy = results.find(({ judgment }) => judgment === 'inaccuracy');
  assert.equal(inaccuracy?.pv?.length, JUNGLE_LINE_PLIES);
  const unmarked = results.find(({ judgment }) => judgment === null);
  assert.ok(unmarked && !unmarked.pv, 'a move the review leaves unmarked gets no line');
});

test('extra searches stay under the game cap, and the worst moves get their lines first', async () => {
  const moves = openingMoves(60);
  // Every move is a blunder: the score swings against whoever just moved, and Red's
  // third move (ply 4 -> 5) swings furthest.
  const cpAt = (ply: number) => (ply === 5 ? -900 : ply % 2 === 0 ? 300 : -300);
  let calls = 0;
  const analysis = await analyzeJunglePostgame(
    moves,
    scripted(cpAt, () => calls++),
  );
  const extra = calls - (moves.length + 1);
  assert.ok(extra > 0 && extra <= JUNGLE_LINE_MAX_SEARCHES, `${extra} extra searches`);
  const lined = analysis.plies.filter((ply) => ply.pv);
  assert.ok(lined.length < moves.length, 'the cap was reached');
  assert.ok(analysis.plies[4]!.pv, 'the largest swing has its line');
});

test('each step of a line carries the repetition history of the game and the line', async () => {
  // A shuffle: both sides step out and back, so the start position has occurred twice.
  let state = createInitialJungleState('t');
  const out = getJungleLegalMoves(state)[0]!;
  const reply = getJungleLegalMoves(applyJungleMove(state, out))[0]!;
  const back = ({ from, to }: JungleMove): JungleMove => ({ from: to, to: from });
  const shuffle = [out, reply, back(out), back(reply)];
  const history = positions(shuffle);
  assert.equal(jungleRepSeedFens(history).length, 1);
  state = history.at(-1)!;

  // The line shuffles again; its engine is told what has occurred twice at every step.
  const answers = shuffle.slice(1).map(jungleMoveToEngineUci);
  const seeds: number[] = [];
  const line = await extendJungleLine(history, jungleMoveToEngineUci(out), async (at, reps) => {
    assert.equal(at.status.type, 'playing');
    seeds.push(reps!.length);
    return { cp: 0, mate: null, best: answers.shift() ?? null };
  });
  // Seen twice: the start and `out`, then `reply`, then `back(out)`.
  assert.deepEqual(seeds, [2, 3, 4]);
  // The fourth move is the start position's third occurrence, which ends the game.
  assert.deepEqual(line, shuffle.map(jungleMoveToEngineUci));
});

test('a line stops at a move the rules refuse', async () => {
  const history = positions([]);
  const first = jungleMoveToEngineUci(getJungleLegalMoves(history[0]!)[0]!);
  const stub = async () => ({ cp: 0, mate: null, best: 'a1a9' });
  assert.deepEqual(await extendJungleLine(history, first, stub), [first]);
  assert.deepEqual(await extendJungleLine(history, 'a1a9', stub), []);
});

test('the waiting count covers the line searches and never runs past its total', async () => {
  const moves = openingMoves(4);
  const seen: Partial<AnalysisJobProgress>[] = [];
  let sweep = 0;
  await withAnalysisJobProgress(
    (update) => seen.push(update),
    () =>
      analyzeJunglePostgame(
        moves,
        scripted(
          (ply) => [0, 0, 900, 900][ply] ?? 900,
          () => sweep++,
        ),
      ),
  );
  const total = moves.length + 1 + JUNGLE_LINE_PLIES - 1;
  assert.ok(seen.every((update) => update.total === total && update.completed! <= total));
  assert.equal(seen.at(-1)?.completed, total);
});

test('a resumed analysis keeps its finished sweep and lines', async () => {
  const moves = openingMoves(4);
  let saved: AnalysisProgress<SweepPlyEval> | null = null;
  const store = {
    load: async () => saved,
    save: async (progress: AnalysisProgress<SweepPlyEval>) => {
      saved = structuredClone(progress);
    },
  };
  let calls = 0;
  const run = () =>
    analyzeJunglePostgame(
      moves,
      scripted(
        (ply) => [0, 0, 900, 900][ply] ?? 900,
        () => calls++,
      ),
      store,
    );
  const first = await run();
  assert.equal(calls, moves.length + 1 + JUNGLE_LINE_PLIES - 1);
  const second = await run();
  assert.equal(calls, moves.length + 1 + JUNGLE_LINE_PLIES - 1, 'nothing is searched again');
  assert.deepEqual(second.plies, first.plies);
});

test('an analysis stored before the lines existed is still served, one move and all', async () => {
  const cache = memoryCache();
  const old: SweepPlyEval[] = [
    { ply: 0, cp: 0, mate: null, best: 'a3a4' },
    { ply: 1, cp: -900, mate: null, best: null },
  ];
  // The literal id rows are stored under. It moves only with the scores (an engine
  // bump), and then every stored analysis is recomputed; the lines did not move it.
  await cache.save('room-old', 'misty-jungle-analysis@0.0.7', 12, old);
  const served = await resolveJungleAnalysis('room-old', openingMoves(1), cache, undefined, false);
  assert.deepEqual(served?.plies, old);
});
