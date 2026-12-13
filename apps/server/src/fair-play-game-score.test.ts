import assert from 'node:assert/strict';
import test from 'node:test';
import {
  FAIR_PLAY_DEFAULT_LINES,
  fairPlayLinesFor,
  fairPlaySignalsOver,
  isFairPlayFlagged,
  passesTimingScreen,
  scoreFairPlayEngine,
  scoreFairPlayTiming,
} from './fair-play-game-score.js';
import type { FairPlayMove, FairPlaySummaryGame } from './fair-play-summary.js';
import type { StoredPlyEval } from './persistence-game-analysis.js';

const PLIES = 80;
const LEGAL = ['a0a1', 'b0b1', 'c0c1', 'd0d1', 'e0e1', 'f0f1'];

/** A player's think times as people take them: long-tailed, quick on obvious
 * moves and slow on hard ones (ms). */
const HUMAN_TIMES = [
  1800, 4200, 950, 7600, 2400, 610, 12800, 3100, 1500, 5200, 880, 2700, 21000, 1300, 3900, 760,
  6400, 2100, 1150, 9800,
];

/** Red is the player; black is the bot. `time(i)` gives red's i-th move time,
 * `forced(i)` makes it a one-reply move. */
function game(opts: { time: (i: number) => number; forced?: (i: number) => boolean }) {
  const moves: FairPlayMove[] = [];
  let red = 0;
  for (let ply = 0; ply < PLIES; ply++) {
    if (ply % 2 === 0) {
      const forced = opts.forced?.(red) ?? false;
      moves.push({
        color: 'red',
        uci: 'a0a1',
        legalMoves: forced ? ['a0a1'] : LEGAL,
        spentMs: opts.time(red),
      });
      red++;
    } else {
      moves.push({ color: 'black', uci: 'b9b8', legalMoves: ['b9b8', 'c9c8'], spentMs: 900 });
    }
  }
  return moves;
}

const humanMoves = game({
  time: (i) => HUMAN_TIMES[i % HUMAN_TIMES.length]!,
  forced: (i) => i % 9 === 4,
});
/** The planted case: every reply about 250 ms, forced or not, in xiangqi
 * (no premove), against the same player's usual ~2.5 s. */
const relayedMoves = game({ time: (i) => 240 + ((i * 7) % 25), forced: (i) => i % 9 === 4 });
const usualMedians = [2600, 2900, 2300, 3100, 2500, 2700];
/** The same player's earlier games, each long enough to be scored itself. */
const usualBaseline = usualMedians.map((medianMs) => ({ medianMs, timedMoves: 40 }));

/** Analysis where the player's move is the engine's first choice `share` of
 * the time; every position level, so nothing is skipped as decided. */
function analysisFor(moves: readonly FairPlayMove[], share: number): StoredPlyEval[] {
  let red = 0;
  const rows: StoredPlyEval[] = [];
  for (let ply = 0; ply <= moves.length; ply++) {
    const move = moves[ply];
    let best: string | null = 'b9b8';
    if (move?.color === 'red') {
      best = (red * 0.61) % 1 < share ? move.uci : 'b0b1';
      red++;
    }
    rows.push({ ply, cp: 10, mate: null, best });
  }
  return rows;
}

function summaryGame(
  moves: readonly FairPlayMove[],
  share: number,
  variant = 'xiangqi',
): FairPlaySummaryGame {
  return {
    roomId: 'fp_score',
    variant,
    timeClass: 'blitz',
    rating: null,
    playerColor: 'red',
    endedAt: '2026-12-13T00:00:00.000Z',
    engineId: 'pikafish-xiangqi-analysis@6',
    depth: 12,
    analysis: analysisFor(moves, share),
    moves,
  };
}

function score(moves: readonly FairPlayMove[], engineShare: number, variant = 'xiangqi') {
  const timing = scoreFairPlayTiming({
    variant,
    timeClass: 'blitz',
    color: 'red',
    moves,
    baseline: usualBaseline,
  });
  const engine = scoreFairPlayEngine(summaryGame(moves, engineShare, variant));
  const signals = { ...timing.signals, ...(engine ? { engineAgreement: engine } : {}) };
  return { timing, signals };
}

test('a human-like bot game with varied think times does not flag', () => {
  const { timing, signals } = score(humanMoves, 0.55);
  assert.equal(passesTimingScreen(timing.signals), false);
  assert.equal(fairPlaySignalsOver(signals), 0);
  assert.equal(isFairPlayFlagged(signals), false);
  assert.ok(signals.flatTimes!.value! > 0.8, 'human think times are long-tailed');
  assert.ok(signals.engineAgreement!.samples >= 20);
});

test('PLANTED: flat ~250 ms replies in a no-premove variant with high engine agreement flags', () => {
  const { timing, signals } = score(relayedMoves, 0.95);
  assert.equal(passesTimingScreen(timing.signals), true, 'goes to the engine lane');
  assert.equal(signals.fastReplies!.over, true);
  assert.equal(signals.flatTimes!.over, true);
  assert.equal(signals.fastVsBaseline!.over, true);
  assert.equal(signals.engineAgreement!.over, true);
  assert.equal(isFairPlayFlagged(signals), true);
  assert.ok(timing.medianMs! < 300);
});

test('one signal alone never flags', () => {
  // Engine agreement alone: a strong human game, times as people take them.
  const strong = score(humanMoves, 0.95).signals;
  assert.equal(strong.engineAgreement!.over, true);
  assert.equal(fairPlaySignalsOver(strong), 1);
  assert.equal(isFairPlayFlagged(strong), false);

  // Very fast replies alone: a quick player whose times still vary.
  const quick = scoreFairPlayTiming({
    variant: 'xiangqi',
    timeClass: 'bullet',
    color: 'red',
    moves: game({ time: (i) => [150, 300, 200, 2400, 350, 4100, 180, 900][i % 8]! }),
    baseline: [],
  }).signals;
  assert.equal(quick.fastReplies!.over, true);
  assert.equal(quick.flatTimes!.over, false);
  assert.equal(quick.fastVsBaseline!.value, null, 'no baseline yet');
  assert.equal(fairPlaySignalsOver(quick), 1);
  assert.equal(isFairPlayFlagged(quick), false);
  assert.equal(passesTimingScreen(quick), true, 'one timing signal still earns an engine pass');
});

test('a premove variant has no very-fast-reply signal', () => {
  const { signals } = score(relayedMoves, 0.95, 'dark-chess');
  assert.equal(signals.fastReplies, undefined);
});

test('a correspondence game and a short game give no timing figures', () => {
  const correspondence = scoreFairPlayTiming({
    variant: 'xiangqi',
    timeClass: 'correspondence',
    color: 'red',
    moves: relayedMoves,
    baseline: usualBaseline,
  });
  assert.equal(correspondence.timedMoves, 0);
  assert.equal(fairPlaySignalsOver(correspondence.signals), 0);
  const short = scoreFairPlayTiming({
    variant: 'xiangqi',
    timeClass: 'blitz',
    color: 'red',
    moves: relayedMoves.slice(0, 30),
    baseline: usualBaseline,
  });
  assert.equal(fairPlaySignalsOver(short.signals), 0);
});

function timingFor(variant: string, time: (i: number) => number, baseline = usualBaseline) {
  return scoreFairPlayTiming({
    variant,
    timeClass: 'blitz',
    color: 'red',
    moves: game({ time, forced: (i) => i % 9 === 4 }),
    baseline,
  });
}

test('the spread line is set per variant from the rehearsal, lower than the default only', () => {
  assert.equal(fairPlayLinesFor('xiangqi').flatCv, 0.25);
  assert.equal(fairPlayLinesFor('dark-chess').flatCv, 0.2);
  assert.equal(fairPlayLinesFor('jungle').flatCv, 0.15);
  // Too few seats in the rehearsal to set one.
  assert.equal(fairPlayLinesFor('crazyhouse-xiangqi').flatCv, FAIR_PLAY_DEFAULT_LINES.flatCv);
  assert.equal(fairPlayLinesFor('banqi').flatCv, 0.35);
});

test('a Jungle seat at a spread of 0.37 stays under the line; a flat one crosses', () => {
  // Alternating 1.26 s and 2.74 s: mean 2 s, spread about 0.37, as Jungle's
  // median seat in the rehearsal.
  const even = timingFor('jungle', (i) => (i % 2 ? 2740 : 1260)).signals.flatTimes!;
  assert.ok(even.value! > 0.35 && even.value! < 0.4, String(even.value));
  assert.equal(even.over, false);
  // It is above xiangqi's 0.25 line too.
  assert.equal(timingFor('xiangqi', (i) => (i % 2 ? 2740 : 1260)).signals.flatTimes!.over, false);
  // PLANTED: a relay with steady 1.9 to 2.1 s lookups.
  const flat = timingFor('jungle', (i) => 1900 + ((i * 37) % 200)).signals.flatTimes!;
  assert.ok(flat.value! < 0.15, String(flat.value));
  assert.equal(flat.over, true);
});

test('a thin baseline never fires the time-against-usual signal', () => {
  const fast = (i: number) => 240 + ((i * 7) % 25);
  const of = (games: number, timedMoves: number) =>
    usualMedians.slice(0, games).map((medianMs) => ({ medianMs, timedMoves }));
  // Crazyhouse xiangqi in the rehearsal: earlier games of 2 to 17 timed moves.
  const short = timingFor('crazyhouse-xiangqi', fast, of(6, 12)).signals.fastVsBaseline!;
  assert.equal(short.value, null);
  assert.equal(short.over, false);
  assert.equal(short.samples, 0);
  // Five scoreable games, but only 100 timed moves between them.
  const few = timingFor('crazyhouse-xiangqi', fast, of(5, 20)).signals.fastVsBaseline!;
  assert.equal(few.value, null);
  assert.equal(few.over, false);
  // Short games mixed in are left out, not averaged in.
  const mixed = [...of(6, 30), { medianMs: 100, timedMoves: 8 }];
  const full = timingFor('crazyhouse-xiangqi', fast, mixed).signals.fastVsBaseline!;
  assert.equal(full.samples, 6);
  assert.equal(full.over, true, 'a full baseline still catches the planted relay');
});
