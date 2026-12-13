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
  let clock = Date.parse('2026-12-13T00:00:00Z');
  const moveOf = new Map(seats.map((s) => [s.gameId, s.moves!]));
  const deps: FairPlayScorerDeps = {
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
    baseline: async () => [2600, 2900, 2300, 3100, 2500, 2700],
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
  try {
    await scorer.tick();
    await scorer.settled();
  } finally {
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

test('the scorer is off unless the flag says on, and the rate defaults to 2 an hour', () => {
  assert.equal(fairPlayScorerEnabled({}), false);
  assert.equal(fairPlayScorerEnabled({ MISTBOARD_FAIR_PLAY_SCORER: '1' }), false);
  assert.equal(fairPlayScorerEnabled({ MISTBOARD_FAIR_PLAY_SCORER: 'on' }), true);
  assert.equal(startFairPlayScorer({}), null);
  assert.equal(fairPlayAnalysisPerHour({}), 2);
  assert.equal(fairPlayAnalysisPerHour({ MISTBOARD_FAIR_PLAY_ANALYSIS_PER_HOUR: '6' }), 6);
  assert.equal(fairPlayAnalysisPerHour({ MISTBOARD_FAIR_PLAY_ANALYSIS_PER_HOUR: 'lots' }), 2);
});
