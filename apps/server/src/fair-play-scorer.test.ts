import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createFairPlayScorer,
  type FairPlayScorerDeps,
  fairPlayAnalysisPerHour,
  fairPlayScorerEnabled,
  startFairPlayScorer,
} from './fair-play-scorer.js';
import type { FairPlayMove, FairPlaySummaryGame } from './fair-play-summary.js';
import {
  effectiveFairPlayMode,
  type FairPlayMode,
  fairPlayModeForTick,
} from './fair-play-switch.js';
import type {
  FairPlayCandidateSeat,
  FairPlayCursor,
  FairPlayQueuedScore,
  FairPlayScoreRow,
} from './persistence-fair-play-scores.js';
import type { StoredPlyEval } from './persistence-game-analysis.js';

const LEGAL = ['a0a1', 'b0b1', 'c0c1', 'd0d1'];
const HUMAN = [1800, 4200, 950, 7600, 2400, 610, 12800, 3100, 1500, 5200, 880, 2700, 21000, 1300];

function moves(time: (i: number) => number): FairPlayMove[] {
  const out: FairPlayMove[] = [];
  for (let ply = 0, red = 0; ply < 80; ply++) {
    if (ply % 2 === 0) {
      out.push({ color: 'red', uci: 'a0a1', legalMoves: LEGAL, spentMs: time(red++) });
    } else {
      out.push({ color: 'black', uci: 'b9b8', legalMoves: ['b9b8', 'c9c8'], spentMs: 900 });
    }
  }
  return out;
}

function analysis(list: readonly FairPlayMove[], share: number): StoredPlyEval[] {
  let red = 0;
  return Array.from({ length: list.length + 1 }, (_, ply) => {
    const move = list[ply];
    let best: string | null = 'b9b8';
    if (move?.color === 'red') best = (red++ * 0.61) % 1 < share ? move.uci : 'b0b1';
    return { ply, cp: 10, mate: null, best };
  });
}

function seat(gameId: string, list: FairPlayMove[], variant = 'xiangqi'): FairPlayCandidateSeat {
  return {
    gameId,
    variant,
    mode: 'pve',
    timeClass: 'blitz',
    endedAt: new Date('2026-12-12T10:00:00Z'),
    color: 'red',
    accountId: `user_${gameId}`,
    moves: list,
  };
}

/** An in-memory score table and a hand-driven analysis queue. */
function fakeWorld(seats: FairPlayCandidateSeat[], engineShare: Record<string, number>) {
  const rows = new Map<string, FairPlayScoreRow>();
  const stored = new Map<string, StoredPlyEval[]>();
  const jobs: { gameId: string; finish: () => void; fail: (e: unknown) => void }[] = [];
  let cursor: FairPlayCursor | null = null;
  let pending = 0;
  let mode: FairPlayMode = 'full';
  let clock = Date.parse('2026-12-13T00:00:00Z');
  const moveOf = new Map(seats.map((s) => [s.gameId, s.moves!]));
  const deps: FairPlayScorerDeps = {
    mode: async () => mode,
    readCursor: async () => cursor,
    writeCursor: async (next) => {
      cursor = next;
    },
    listCandidates: async (after) => {
      const fresh = seats.filter((s) => !cursor || s.gameId > after.roomId);
      const last = fresh.at(-1);
      return {
        seats: fresh,
        lastRead: last ? { endedAt: last.endedAt, roomId: last.gameId } : null,
      };
    },
    baseline: async () =>
      [2600, 2900, 2300, 3100, 2500, 2700].map((medianMs) => ({ medianMs, timedMoves: 40 })),
    upsert: async (row) => {
      rows.set(row.gameId, row);
    },
    listQueued: async () =>
      [...rows.values()]
        .filter((row) => row.engineStatus === 'queued')
        .map((row) => ({ ...row }) as FairPlayQueuedScore),
    engineInput: async (score): Promise<FairPlaySummaryGame> => ({
      roomId: score.gameId,
      variant: score.variant,
      timeClass: score.timeClass as FairPlaySummaryGame['timeClass'],
      rating: null,
      playerColor: score.color,
      endedAt: score.endedAt.toISOString(),
      engineId: 'pikafish-xiangqi-analysis@6',
      depth: 12,
      analysis: stored.get(score.gameId) ?? null,
      moves: moveOf.get(score.gameId)!,
    }),
    finishEngine: async (score, result) => {
      const row = rows.get(score.gameId)!;
      rows.set(score.gameId, { ...row, ...result });
    },
    prune: async () => 0,
    canAnalyse: (variant) => variant !== 'gomoku',
    pendingJobs: () => pending,
    analyse: async (_variant, gameId) => {
      let finish = () => {};
      let fail: (e: unknown) => void = () => {};
      const done = new Promise<void>((resolve, reject) => {
        finish = () => {
          stored.set(gameId, analysis(moveOf.get(gameId)!, engineShare[gameId] ?? 0.5));
          resolve();
        };
        fail = reject;
      });
      jobs.push({ gameId, finish, fail });
      return { done };
    },
    now: () => clock,
  };
  return {
    deps,
    rows,
    jobs,
    setPending: (n: number) => {
      pending = n;
    },
    setMode: (next: FairPlayMode) => {
      mode = next;
    },
    cursor: () => cursor,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

const honest = seat(
  'g1_honest',
  moves((i) => HUMAN[i % HUMAN.length]!),
);
const assisted = seat(
  'g2_assisted',
  moves((i) => 240 + ((i * 7) % 25)),
);

test('PLANTED: an assisted bot game flags once its analysis lands; the human game never queues', async () => {
  const world = fakeWorld([honest, assisted], { g2_assisted: 0.95 });
  const scorer = createFairPlayScorer(world.deps, { perHour: 2 });
  const first = await scorer.tick();
  assert.equal(first.scored, 2);
  assert.equal(world.rows.get('g1_honest')!.engineStatus, 'not_needed');
  assert.equal(world.rows.get('g1_honest')!.flagged, false);
  // Flat and fast are two timing lines, so the seat shows before the engine
  // pass; the engine figure then lands beside them.
  assert.equal(world.rows.get('g2_assisted')!.engineStatus, 'queued');
  assert.equal(world.rows.get('g2_assisted')!.signals.engineAgreement, undefined);
  assert.equal(first.analysesStarted, 1);

  world.jobs[0]!.finish();
  await scorer.settled();
  const row = world.rows.get('g2_assisted')!;
  assert.equal(row.engineStatus, 'done');
  assert.equal(row.signals.engineAgreement!.over, true);
  assert.equal(row.flagged, true);
  assert.ok(row.signalsOver >= 2);
});

test('the engine pass waits for an idle queue and keeps to the hourly rate', async () => {
  const many = ['g3', 'g4', 'g5'].map((id) =>
    seat(
      id,
      moves((i) => 240 + ((i * 7) % 25)),
    ),
  );
  const world = fakeWorld(many, {});
  const scorer = createFairPlayScorer(world.deps, { perHour: 2 });

  world.setPending(1);
  assert.equal((await scorer.tick()).analysesStarted, 0, 'a reader is waiting');
  world.setPending(0);
  assert.equal((await scorer.tick()).analysesStarted, 1);
  assert.equal((await scorer.tick()).analysesStarted, 0, 'one at a time');
  world.jobs[0]!.finish();
  await scorer.settled();
  assert.equal((await scorer.tick()).analysesStarted, 1);
  world.jobs[1]!.finish();
  await scorer.settled();
  assert.equal((await scorer.tick()).analysesStarted, 0, 'two this hour already');
  world.advance(61 * 60_000);
  assert.equal((await scorer.tick()).analysesStarted, 1);
});

test('a failed or lost analysis finishes the seat as unavailable', async () => {
  const world = fakeWorld([assisted], {});
  const scorer = createFairPlayScorer(world.deps, { perHour: 5, analysisTimeoutMs: 20 });
  const errors: unknown[] = [];
  const original = console.error;
  console.error = (line: unknown) => errors.push(line);
  // The scorer's timeout timer is unref'd, as a server timer should be; with
  // nothing else pending, node would end the event loop before it fires.
  const keepAlive = setInterval(() => {}, 1000);
  try {
    await scorer.tick();
    await scorer.settled();
  } finally {
    clearInterval(keepAlive);
    console.error = original;
  }
  assert.equal(world.rows.get('g2_assisted')!.engineStatus, 'unavailable');
  assert.ok(String(errors[0]).includes('analysis_timeout'));
});

test('a variant with no analysis route keeps its timing score and is never queued', async () => {
  const gomoku = seat(
    'g6',
    moves((i) => 240 + ((i * 7) % 25)),
    'gomoku',
  );
  const world = fakeWorld([gomoku], {});
  await createFairPlayScorer(world.deps).tick();
  assert.equal(world.rows.get('g6')!.engineStatus, 'unavailable');
});

test('switch off: a tick reads nothing and the cursor stays put', async () => {
  const world = fakeWorld([honest, assisted], {});
  world.setMode('off');
  const scorer = createFairPlayScorer(world.deps, { perHour: 2 });
  const result = await scorer.tick();
  assert.deepEqual(result, { mode: 'off', scored: 0, engineDone: 0, analysesStarted: 0 });
  assert.equal(world.rows.size, 0);
  assert.equal(world.cursor(), null);
  assert.equal(world.jobs.length, 0);
});

test('switch timing: seats are scored and screened ones wait queued, with no analysis started', async () => {
  const world = fakeWorld([honest, assisted], { g2_assisted: 0.95 });
  world.setMode('timing');
  const scorer = createFairPlayScorer(world.deps, { perHour: 2 });
  const first = await scorer.tick();
  assert.equal(first.mode, 'timing');
  assert.equal(first.scored, 2);
  assert.equal(first.analysesStarted, 0);
  assert.equal(world.jobs.length, 0);
  assert.equal(world.rows.get('g2_assisted')!.engineStatus, 'queued');
  assert.equal(world.rows.get('g2_assisted')!.flagged, true, 'two timing lines flag on their own');

  // The next tick after a switch to full picks the waiting seat up, no restart.
  world.setMode('full');
  const second = await scorer.tick();
  assert.equal(second.mode, 'full');
  assert.equal(second.scored, 0);
  assert.equal(second.analysesStarted, 1);
  world.jobs[0]!.finish();
  await scorer.settled();
  assert.equal(world.rows.get('g2_assisted')!.engineStatus, 'done');
});

test('the env hard kill: never started, and the switch reads off whatever the row says', async () => {
  const killed = { MISTBOARD_FAIR_PLAY_SCORER: 'off' };
  assert.equal(fairPlayScorerEnabled(killed), false);
  assert.equal(startFairPlayScorer(killed), null);
  assert.equal(effectiveFairPlayMode('full', killed), 'off');
  let reads = 0;
  const db = {
    query: async <T>() => {
      reads++;
      return {
        rows: [{ mode: 'full', changed_at: new Date(), changed_by: null, on_since: null }] as T[],
      };
    },
  };
  assert.equal(await fairPlayModeForTick(db, killed), 'off');
  assert.equal(reads, 0, 'the kill never reads the switch');
  assert.equal(await fairPlayModeForTick(db, {}), 'full');
  // Unset or any other value leaves the switch in charge.
  assert.equal(fairPlayScorerEnabled({}), true);
  assert.equal(fairPlayScorerEnabled({ MISTBOARD_FAIR_PLAY_SCORER: 'on' }), true);
  assert.equal(effectiveFairPlayMode('timing', {}), 'timing');
});

test('a switch that cannot be read is off, and an unknown stored mode is off', async () => {
  const original = console.error;
  console.error = () => {};
  try {
    const broken = {
      query: async () => {
        throw new Error('relation "fair_play_switch" does not exist');
      },
    };
    assert.equal(await fairPlayModeForTick(broken, {}), 'off');
  } finally {
    console.error = original;
  }
  const odd = {
    query: async <T>() => ({
      rows: [{ mode: 'loud', changed_at: new Date(), changed_by: null, on_since: null }] as T[],
    }),
  };
  assert.equal(await fairPlayModeForTick(odd, {}), 'off');
  const empty = { query: async <T>() => ({ rows: [] as T[] }) };
  assert.equal(await fairPlayModeForTick(empty, {}), 'off');
});

test('the analysis rate defaults to 2 an hour', () => {
  assert.equal(fairPlayAnalysisPerHour({}), 2);
  assert.equal(fairPlayAnalysisPerHour({ MISTBOARD_FAIR_PLAY_ANALYSIS_PER_HOUR: '6' }), 6);
  assert.equal(fairPlayAnalysisPerHour({ MISTBOARD_FAIR_PLAY_ANALYSIS_PER_HOUR: 'lots' }), 2);
});
