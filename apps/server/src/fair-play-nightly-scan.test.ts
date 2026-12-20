import assert from 'node:assert/strict';
import test from 'node:test';
import {
  FAST_MOVES_MIN,
  median,
  peakOverlap,
  runFairPlayNightlyScan,
  type ScanDependencies,
  type ScanSeat,
  scanFindings,
  seatsToReplay,
  seatThinkTimes,
} from './fair-play-nightly-scan.js';
import type { FairPlayMove } from './fair-play-summary.js';
import type { ScanReportInput } from './persistence-player-reports.js';

const NOW = new Date('2026-12-20T17:23:00.000Z');
const at = (minutes: number) => new Date(NOW.getTime() - (24 * 60 - minutes) * 60_000);

/** A game of `plies` moves, red first: the seat's own moves take `own(i)` ms
 * (i counts its own moves past the opening), the opponent's 5 s. */
function moves(
  plies: number,
  own: (i: number) => number,
  color = 'red',
  legal: (ply: number) => number = () => 30,
): FairPlayMove[] {
  let mine = 0;
  return Array.from({ length: plies }, (_, ply) => {
    const mover = ply % 2 === 0 ? 'red' : 'black';
    const isOwn = mover === color;
    const spentMs = isOwn && ply >= 10 ? own(mine++) : isOwn ? 3000 : 5000;
    return {
      color: mover,
      uci: `m${ply}`,
      legalMoves: Array.from({ length: legal(ply) }, (_, i) => `l${i}`),
      spentMs,
    };
  });
}

function seat(overrides: Partial<ScanSeat> & Pick<ScanSeat, 'gameId'>): ScanSeat {
  return {
    variant: 'xiangqi',
    startedAt: at(0),
    endedAt: at(10),
    accountId: 'user_a',
    color: 'red',
    plyCount: 0,
    moves: null,
    ...overrides,
  };
}

test('peak overlap counts games live at one moment, not games that touch end to start', () => {
  const chain = [
    seat({ gameId: 'g1', startedAt: at(0), endedAt: at(10) }),
    seat({ gameId: 'g2', startedAt: at(10), endedAt: at(20) }),
    seat({ gameId: 'g3', startedAt: at(20), endedAt: at(30) }),
  ];
  assert.equal(peakOverlap(chain).count, 1);

  const three = [
    seat({ gameId: 'g1', startedAt: at(0), endedAt: at(30) }),
    seat({ gameId: 'g2', startedAt: at(5), endedAt: at(25) }),
    seat({ gameId: 'g3', startedAt: at(10), endedAt: at(15) }),
    seat({ gameId: 'g4', startedAt: at(26), endedAt: at(40) }),
  ];
  const peak = peakOverlap(three);
  assert.equal(peak.count, 3);
  assert.deepEqual([...peak.gameIds].sort(), ['g1', 'g2', 'g3']);
});

test('think times leave out the opening, forced replies, the opponent and premove variants', () => {
  const game = moves(
    40,
    () => 100,
    'red',
    (ply) => (ply === 12 ? 1 : 30),
  );
  const times = seatThinkTimes(seat({ gameId: 'g', moves: game }));
  // Red's plies 10, 14, 16, ..., 38: ply 12 had one legal reply.
  assert.equal(times.length, 14);
  assert.ok(times.every((ms) => ms === 100));
  assert.deepEqual(seatThinkTimes(seat({ gameId: 'g', variant: 'chess', moves: game })), []);
  assert.deepEqual(seatThinkTimes(seat({ gameId: 'g', moves: null })), []);
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([1, 2, 3, 4]), 2.5);
  assert.equal(median([]), null);
});

test('a planted machine-pace account is flagged; a fast human-ish one is not', () => {
  // Machine: 150 ms on every real move, 70 of its own past the opening.
  const machine = [
    seat({ gameId: 'm1', accountId: 'user_bot', moves: moves(80, () => 150) }),
    seat({
      gameId: 'm2',
      accountId: 'user_bot',
      color: 'black',
      moves: moves(80, () => 120, 'black'),
    }),
  ];
  // A fast bullet player: instant openings and recaptures, forced replies at
  // 50 ms, but a real think on the rest; median well over the line.
  const human = [
    seat({
      gameId: 'h1',
      accountId: 'user_fast',
      moves: moves(
        120,
        (i) => (i % 3 === 0 ? 250 : 700 + (i % 7) * 100),
        'red',
        (ply) => (ply % 10 === 4 ? 1 : 25),
      ),
    }),
  ];
  const findings = scanFindings([...machine, ...human], []);
  assert.deepEqual(
    findings.map((f) => [f.reportedId, f.signal]),
    [['user_bot', 'fast_moves']],
  );
  assert.match(
    findings[0]!.details,
    /median think time 1\d\d ms over \d+ of its own moves in 2 games/,
  );
  assert.deepEqual([...findings[0]!.gameIds].sort(), ['m1', 'm2']);
});

test('fast moves need the minimum count of own moves', () => {
  // 15 own moves past the opening in a 40-ply game: too few to judge.
  const short = [seat({ gameId: 's1', accountId: 'user_short', moves: moves(40, () => 100) })];
  assert.ok(seatThinkTimes(short[0]!).length < FAST_MOVES_MIN);
  assert.deepEqual(scanFindings(short, []), []);
});

test('three overlapping games and fast puzzle solves each file one finding', () => {
  const seats = [
    seat({ gameId: 'o1', accountId: 'user_multi', startedAt: at(0), endedAt: at(30) }),
    seat({ gameId: 'o2', accountId: 'user_multi', startedAt: at(1), endedAt: at(31) }),
    seat({ gameId: 'o3', accountId: 'user_multi', startedAt: at(2), endedAt: at(32) }),
    seat({ gameId: 'p1', accountId: 'user_two', startedAt: at(0), endedAt: at(30) }),
    seat({ gameId: 'p2', accountId: 'user_two', startedAt: at(1), endedAt: at(31) }),
  ];
  const findings = scanFindings(seats, [
    { accountId: 'user_puzzles', solves: 40, fastSolves: 12 },
    { accountId: 'user_quick_eye', solves: 30, fastSolves: 4 },
  ]);
  assert.deepEqual(
    findings.map((f) => [f.reportedId, f.signal]),
    [
      ['user_multi', 'overlapping_games'],
      ['user_puzzles', 'fast_puzzles'],
    ],
  );
  assert.match(findings[0]!.details, /3 timed games live at the same time/);
  assert.match(findings[1]!.details, /12 of 40 puzzle solves came under 2 s/);
  for (const finding of findings) {
    assert.ok(finding.details.length >= 5 && finding.details.length <= 3000);
  }
});

test('only accounts with enough plies in non-premove variants get their logs replayed', () => {
  const seats = [
    seat({ gameId: 'a1', accountId: 'user_long', plyCount: 50 }),
    seat({ gameId: 'a2', accountId: 'user_long', plyCount: 40, color: 'black' }),
    seat({ gameId: 'b1', accountId: 'user_brief', plyCount: 60 }),
    seat({ gameId: 'c1', accountId: 'user_chess', variant: 'chess', plyCount: 200 }),
  ];
  assert.deepEqual(
    [...seatsToReplay(seats)].map((key) => key.split('\u0000')[0]),
    ['a1', 'a2'],
  );
});

test('the run files each finding, counts reports already open, and a dry run files none', async () => {
  const filed: ScanReportInput[] = [];
  const open = new Set<string>();
  const deps: ScanDependencies = {
    loadSeats: async (since, until, replay) => {
      assert.equal(until.getTime(), NOW.getTime());
      assert.equal(until.getTime() - since.getTime(), 24 * 60 * 60 * 1000);
      const seats = [seat({ gameId: 'm1', accountId: 'user_bot', plyCount: 160 })];
      for (const s of seats) {
        if (replay(seats).size > 0) s.moves = moves(160, () => 90);
      }
      return seats;
    },
    loadPuzzlePace: async () => [{ accountId: 'user_bot', solves: 9, fastSolves: 9 }],
    fileReport: async (input) => {
      const key = `${input.reportedId}/${input.signal}`;
      if (open.has(key)) return false;
      open.add(key);
      filed.push(input);
      return true;
    },
  };
  const dry = await runFairPlayNightlyScan(deps, { now: NOW, dryRun: true });
  assert.deepEqual(dry.found, { overlapping_games: 0, fast_moves: 1, fast_puzzles: 1 });
  assert.equal(dry.filed, 0);
  assert.equal(filed.length, 0);

  const first = await runFairPlayNightlyScan(deps, { now: NOW, dryRun: false });
  assert.equal(first.filed, 2);
  assert.equal(first.alreadyOpen, 0);
  const second = await runFairPlayNightlyScan(deps, { now: NOW, dryRun: false });
  assert.equal(second.filed, 0);
  assert.equal(second.alreadyOpen, 2);
  // Counts only: nothing in the result names an account.
  assert.doesNotMatch(JSON.stringify(first), /user_/);
});
