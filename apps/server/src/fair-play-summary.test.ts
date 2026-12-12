import assert from 'node:assert/strict';
import test from 'node:test';
import { winPercent } from '@mistboard/game';
import {
  FAIR_PLAY_MIN_CHECKED,
  FAIR_PLAY_MIN_GAMES,
  type FairPlaySummaryGame,
  summarizeFairPlayAccount,
  summarizeFairPlayGame,
} from './fair-play-summary.js';

/** Giving up a +1.00 edge, in points of win chance. */
const LOSS_100 = winPercent(100, null) - 50;

function fixture(overrides: Partial<FairPlaySummaryGame> = {}): FairPlaySummaryGame {
  return {
    roomId: 'game',
    variant: 'xiangqi',
    timeClass: 'blitz',
    rating: 1700,
    playerColor: 'red',
    endedAt: '2026-11-16T00:00:00.000Z',
    engineId: 'fixture-analysis@1',
    depth: 12,
    moves: Array.from({ length: 14 }, (_, i) => ({
      color: i % 2 ? 'black' : 'red',
      uci: i % 2 ? 'other' : 'best',
      legalMoves: ['best', 'other'],
    })),
    analysis: Array.from({ length: 15 }, (_, ply) => ({
      ply,
      cp: ply % 2 ? 0 : 100,
      mate: null,
      best: 'best',
    })),
    ...overrides,
  };
}

test('known engine lines: account matches every best move, opponents never do', () => {
  const result = summarizeFairPlayGame(fixture());
  assert.deepEqual(result.account.topMoveMatch, { matches: 2, samples: 2, rate: 1 });
  assert.deepEqual(result.opponents.topMoveMatch, { matches: 0, samples: 2, rate: 0 });
  assert.deepEqual(result.account.averageLoss, { total: 0, samples: 2, points: 0 });
  assert.deepEqual(result.opponents.averageLoss, {
    total: 2 * LOSS_100,
    samples: 2,
    points: LOSS_100,
  });
  assert.equal(result.account.skipped.opening, 5);
  assert.equal(result.opponents.skipped.opening, 5);
  const black = summarizeFairPlayGame(fixture({ playerColor: 'black' }));
  assert.deepEqual(black.account, result.opponents);
  assert.deepEqual(black.opponents, result.account);
});

test('the first ten plies, forced moves, and +/-500cp or mate before the move are excluded', () => {
  const game = fixture();
  game.moves = game.moves!.map((move, i) =>
    i === 10 ? { ...move, legalMoves: [move.uci] } : move,
  );
  game.analysis = game.analysis!.map((row) => ({
    ...row,
    ...(row.ply === 11
      ? { cp: 500 }
      : row.ply === 12
        ? { cp: -500 }
        : row.ply === 13
          ? { cp: null, mate: 2 }
          : {}),
  }));
  const result = summarizeFairPlayGame(game);
  assert.equal(result.account.skipped.forced, 1);
  assert.equal(result.account.skipped.decided, 1);
  assert.equal(result.opponents.skipped.decided, 2);
  assert.equal(result.account.topMoveMatch.samples + result.opponents.topMoveMatch.samples, 0);
  assert.equal(result.account.averageLoss.points, null);
});

test('499cp remains eligible, missing child scores have separate sample counts, unstable rows are unjudged', () => {
  const game = fixture();
  game.analysis = game.analysis!.map((row) => ({
    ...row,
    ...(row.ply === 10
      ? { cp: 499 }
      : row.ply === 11
        ? { cp: null }
        : row.ply === 13
          ? { unstable: true }
          : {}),
  }));
  const result = summarizeFairPlayGame(game);
  assert.equal(result.account.topMoveMatch.samples, 1);
  assert.equal(result.account.averageLoss.samples, 0);
  assert.equal(result.account.skipped.unavailable, 1);
  assert.equal(result.opponents.skipped.unavailable, 2);
});

test('missing/illegal engine bests do not inflate match rates and improvements cannot create negative loss', () => {
  const game = fixture({ playerColor: 'black' });
  game.analysis = game.analysis!.map((row) => ({
    ...row,
    best: 'not-a-legal-move',
    cp: row.ply % 2 ? 100 : 0,
  }));
  const result = summarizeFairPlayGame(game);
  assert.equal(result.account.topMoveMatch.rate, null);
  assert.equal(result.account.topMoveMatch.samples, 0);
  assert.equal(result.account.averageLoss.points, 0);
});

test('aggregate rates are weighted by move samples and groups carry the account rating', () => {
  const a = fixture();
  const b = fixture({ roomId: 'b', playerColor: 'black' });
  b.moves = b.moves!.slice(0, 12);
  const c = fixture({ roomId: 'c', variant: 'jungle', timeClass: 'correspondence', rating: 1810 });
  const result = summarizeFairPlayAccount('user', [a, b, c]);
  assert.deepEqual(result.account.topMoveMatch, { matches: 4, samples: 5, rate: 0.8 });
  assert.equal(result.groups.length, 2);
  assert.equal(result.groups[0]!.rating, 1700);
  assert.equal(result.groups[1]!.rating, 1810);
  assert.equal(result.groups[1]!.timeClass, 'correspondence');
});

test('all rating classes group separately, with null for a missing rating', () => {
  const result = summarizeFairPlayAccount(
    'user',
    ['bullet', 'blitz', 'rapid', 'correspondence'].map((timeClass) =>
      fixture({ timeClass: timeClass as FairPlaySummaryGame['timeClass'], rating: null }),
    ),
  );
  assert.equal(result.groups.length, 4);
  assert.ok(result.groups.every((group) => group.rating === null));
});

test('missing analysis is counted/listed; failed replays are evidence gaps', () => {
  const result = summarizeFairPlayAccount('user', [
    fixture({ roomId: 'missing', analysis: null, moves: null, engineId: null, depth: null }),
    fixture({ roomId: 'old-rules', moves: null }),
  ]);
  assert.equal(result.gamesConsidered, 2);
  assert.equal(result.analyzedGames, 1);
  assert.equal(result.missingAnalysisGameCount, 1);
  assert.deepEqual(result.missingAnalysisGames, ['missing']);
  assert.deepEqual(result.unavailableGames, ['old-rules']);
  assert.equal(result.groups[0]!.missingAnalysisGames, 1);
  assert.equal(result.account.topMoveMatch.rate, null);
});

test('empty input reports zero samples and null rates, with no invented rating', () => {
  const result = summarizeFairPlayAccount('user', []);
  assert.equal(result.gamesConsidered, 0);
  assert.deepEqual(result.groups, []);
  assert.deepEqual(result.games, []);
  assert.deepEqual(result.missingAnalysisGames, []);
  assert.deepEqual(result.account.topMoveMatch, { matches: 0, samples: 0, rate: null });
  assert.deepEqual(result.opponents.averageLoss, { total: 0, samples: 0, points: null });
});

test('whole payload contains only summary fields, never stored lines or positions, and leaves input immutable', () => {
  const game = fixture({ variant: 'jieqi' });
  const before = JSON.stringify(game);
  const payload = JSON.stringify(summarizeFairPlayAccount('user', [game]));
  assert.doesNotMatch(payload, /"(?:analysis|moves|legalMoves|best|pv|board|setup|deal|seats)":/);
  assert.equal(JSON.stringify(game), before);
});

test('Gomoku stored scores use Black POV, while fog uses White POV', () => {
  for (const [variant, positive, negative] of [
    ['gomoku', 'black', 'white'],
    ['dark-chess', 'white', 'black'],
  ]) {
    const game = fixture({ variant, playerColor: negative });
    game.moves = game.moves!.map((move, i) => ({ ...move, color: i % 2 ? negative : positive }));
    const result = summarizeFairPlayGame(game);
    assert.equal(result.account.averageLoss.points, LOSS_100);
    assert.equal(result.opponents.averageLoss.points, 0);
  }
});

test('a move into mate or a huge swing loses at most the whole win chance', () => {
  const game = fixture();
  // Red's move 10 walks from +100 into a mate against; Black's move 11 then
  // throws that away for a +5000 red eval; Red's move 12 gets mated again.
  game.analysis = game.analysis!.map((row) => ({
    ...row,
    ...(row.ply === 10
      ? { cp: 100 }
      : row.ply === 11
        ? { cp: null, mate: -3 }
        : row.ply === 12
          ? { cp: 5000 }
          : row.ply === 13
            ? { cp: null, mate: -1 }
            : {}),
  }));
  game.moves = game.moves!.map((move) => ({ ...move, uci: 'other' }));
  const result = summarizeFairPlayGame(game);
  // Ply 10: a small edge to nothing. Plies 11 and 12 start from a mate or >= 500cp: decided.
  assert.deepEqual(result.account.averageLoss, {
    total: winPercent(100, null),
    samples: 1,
    points: winPercent(100, null),
  });
  assert.equal(result.account.skipped.decided, 1);
  assert.equal(result.opponents.skipped.decided, 2);
  assert.equal(result.opponents.averageLoss.samples, 0);
});

test('a position is decided by win chance on the engine that scored it, never by the raw score', () => {
  const decided = (engineId: string, cp: number) => {
    const game = fixture({ engineId });
    game.analysis = game.analysis!.map((row) => ({ ...row, cp: row.ply === 10 ? cp : 0 }));
    return summarizeFairPlayGame(game).account.skipped.decided === 1;
  };
  // 500 is a 75% win chance in Go, still a game; the shared cutoff dropped it.
  assert.equal(decided('katago-go-analysis@2+net', 500), false);
  assert.equal(decided('katago-go-analysis@2+net', -500), false);
  assert.equal(decided('katago-go-analysis@2+net', 800), true);
  // 100 is near certain in Chinese Checkers; the shared cutoff kept it.
  assert.equal(decided('cc-analysis@3+x', 100), true);
  assert.equal(decided('cc-analysis@3+x', -100), true);
  assert.equal(decided('cc-analysis@3+x', 40), false);
  assert.equal(decided('fixture-analysis@1', 500), true);
});

/** A game whose player has `checked` judged moves and matches `matched` of them. */
function played(roomId: string, checked: number, matched: number): FairPlaySummaryGame {
  const plies = 10 + 2 * checked;
  return fixture({
    roomId,
    moves: Array.from({ length: plies }, (_, i) => ({
      color: i % 2 ? 'black' : 'red',
      uci: i % 2 === 0 && (i - 10) / 2 < matched ? 'best' : 'other',
      legalMoves: ['best', 'other'],
    })),
    analysis: Array.from({ length: plies + 1 }, (_, ply) => ({
      ply,
      cp: 0,
      mate: null,
      best: 'best',
    })),
  });
}

test('a short perfect game is not enough data, alone or repeated', () => {
  const one = summarizeFairPlayAccount('user', [played('short', 8, 8)]);
  assert.equal(one.groups[0]!.account.topMoveMatch.rate, 1);
  assert.deepEqual(one.groups[0]!.enoughData, { account: false, opponents: false });
  assert.equal(one.games[0]!.enoughData, false);
  // Even so, the likely range says how little eight moves show.
  assert.ok(one.groups[0]!.likelyRange.account.topMoveMatch!.low < 0.7);
  assert.equal(one.groups[0]!.likelyRange.account.averageLoss, null);

  const few = Array.from({ length: FAIR_PLAY_MIN_GAMES }, (_, i) => played(`s${i}`, 8, 8));
  assert.equal(summarizeFairPlayAccount('user', few).groups[0]!.enoughData.account, false);
});

test('a group is read only with both enough games and enough checked moves', () => {
  const enough = (games: FairPlaySummaryGame[]) =>
    summarizeFairPlayAccount('user', games).groups[0]!.enoughData.account;
  const each = FAIR_PLAY_MIN_CHECKED / FAIR_PLAY_MIN_GAMES;
  const full = Array.from({ length: FAIR_PLAY_MIN_GAMES }, (_, i) => played(`g${i}`, each, 4));
  assert.equal(enough(full), true);
  assert.equal(enough([...full.slice(1), played('less', each - 1, 4)]), false);
  // One long game has the moves and not the games. A game with nothing checked
  // does not count as one of the five.
  assert.equal(enough([played('long', 2 * FAIR_PLAY_MIN_CHECKED, 4)]), false);
  assert.equal(enough([...full.slice(1), played('empty', 0, 0), played('x', 0, 0)]), false);
});

test('the likely range holds the rate, narrows with more games and widens when games differ', () => {
  const range = (games: FairPlaySummaryGame[]) => {
    const group = summarizeFairPlayAccount('user', games).groups[0]!;
    const { low, high } = group.likelyRange.account.topMoveMatch!;
    assert.ok(low <= group.account.topMoveMatch.rate! && group.account.topMoveMatch.rate! <= high);
    assert.ok(low >= 0 && high <= 1);
    return high - low;
  };
  const even = (count: number) => Array.from({ length: count }, (_, i) => played(`e${i}`, 20, 10));
  const uneven = Array.from({ length: 6 }, (_, i) => played(`u${i}`, 20, i % 2 ? 20 : 0));
  assert.ok(range(even(20)) < range(even(6)));
  assert.ok(range(uneven) > range(even(6)));
});

test('one unusual game stands beside the same player’s other games, its own left out', () => {
  const usual = Array.from({ length: 5 }, (_, i) => played(`u${i}`, 20, 8));
  const other = fixture({ roomId: 'other-pool', timeClass: 'rapid' });
  const result = summarizeFairPlayAccount('user', [played('odd', 20, 20), ...usual, other]);
  const odd = result.games[0]!;
  assert.equal(odd.account.topMoveMatch.rate, 1);
  assert.equal(odd.enoughData, true);
  assert.deepEqual(odd.otherGames.topMoveMatch, { matches: 40, samples: 100, rate: 0.4 });
  assert.equal(odd.otherGames.enoughData, true);
  // The usual games have the odd one among their others.
  assert.deepEqual(result.games[1]!.otherGames.topMoveMatch.matches, 52);
  assert.equal(result.games[6]!.otherGames.topMoveMatch.samples, 0);
  assert.equal(result.games[6]!.otherGames.enoughData, false);
});

/** A game where the player spends `easyMs` on easy moves and `hardMs` on others. */
function timedGame(
  roomId: string,
  easyMs: number,
  hardMs: number,
  over: Partial<FairPlaySummaryGame> = {},
): FairPlaySummaryGame {
  const game = played(roomId, 24, 4);
  return {
    ...game,
    moves: game.moves!.map((move, ply) => {
      const easy = ply % 8 < 4;
      return {
        ...move,
        takesLastMoved: easy,
        legalMoves: ['best', 'other', 'a', 'b'],
        // The opening is far off, so counting it would show.
        spentMs: ply < 10 ? 900_000 : move.color === 'red' ? (easy ? easyMs : hardMs) : 4000,
      };
    }),
    ...over,
  };
}

test('move times show an even hand beside one that stops to think', () => {
  const of = (easyMs: number, hardMs: number) =>
    summarizeFairPlayAccount(
      'user',
      Array.from({ length: 5 }, (_, i) => timedGame(`t${i}`, easyMs, hardMs)),
    ).groups[0]!.moveTimes!;
  const even = of(6000, 6100).account;
  const person = of(1500, 9000).account;
  assert.equal(even.samples, 120);
  assert.ok(even.enoughData && even.enoughEasy);
  assert.deepEqual([even.easy.medianMs, even.other.medianMs], [6000, 6100]);
  assert.ok(even.middleHalfMs!.high - even.middleHalfMs!.low <= 100);
  assert.deepEqual([person.easy.medianMs, person.other.medianMs], [1500, 9000]);
  assert.ok(person.middleHalfMs!.high - person.middleHalfMs!.low > 5000);
  assert.ok(person.averageMs! > 1500 && person.averageMs! < 9000);
  assert.equal(of(6000, 6100).opponents.averageMs, 4000);
});

test('few or untimed moves and correspondence games give no reading of move times', () => {
  const few = summarizeFairPlayAccount('user', [timedGame('one', 6000, 6000)]);
  assert.equal(few.groups[0]!.moveTimes!.account.enoughData, false);
  assert.equal(few.games[0]!.moveTimes!.enoughData, true);

  const clockless = summarizeFairPlayAccount('user', [played('clockless', 24, 4)]);
  assert.equal(clockless.games[0]!.moveTimes!.samples, 0);
  assert.equal(clockless.games[0]!.moveTimes!.averageMs, null);
  assert.equal(clockless.games[0]!.moveTimes!.enoughData, false);

  const slow = summarizeFairPlayAccount('user', [
    timedGame('post', 6000, 6000, { timeClass: 'correspondence' }),
  ]);
  assert.equal(slow.groups[0]!.moveTimes, null);
  assert.equal(slow.games[0]!.moveTimes, null);
});
