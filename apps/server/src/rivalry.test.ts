import assert from 'node:assert/strict';
import test from 'node:test';
import type { GameTimeClass } from './persistence-counted-games.js';
import type { RivalryAnalysisRow, RivalryGameRow } from './persistence-rivalry.js';
import type { ProfileGameOpening } from './profile-game-openings.js';
import {
  buildRivalry,
  MIN_SLICE_GAMES,
  type RivalryInput,
  summarizeGameAnalysis,
} from './rivalry.js';

const ENGINE = 'fairy-stockfish-xiangqi-analysis@14';
const players: RivalryInput['players'] = [
  { handle: 'alice', displayName: 'Alice', title: null, flair: null },
  { handle: 'bob', displayName: 'Bob', title: null, flair: null },
];

let clock = Date.UTC(2026, 0, 1);
function row(
  winner: 'a' | 'b' | null,
  options: Partial<
    Pick<RivalryGameRow, 'variant' | 'timeClass' | 'aColor' | 'plyCount' | 'roomId'>
  > = {},
): RivalryGameRow {
  clock += 86_400_000;
  const variant = options.variant ?? 'xiangqi';
  const aColor = options.aColor ?? (variant === 'xiangqi' || variant === 'jieqi' ? 'red' : 'white');
  return {
    roomId: options.roomId ?? `room-${clock}`,
    variant,
    result: winner === null ? 'draw' : ('red-wins' as RivalryGameRow['result']),
    endedAt: new Date(clock),
    plyCount: options.plyCount ?? 40,
    timeClass: options.timeClass ?? ('blitz' as GameTimeClass),
    aColor,
    winner,
  };
}

function build(
  games: RivalryGameRow[],
  extra: Partial<Omit<RivalryInput, 'games' | 'players'>> = {},
) {
  return buildRivalry({
    players,
    viewerSide: null,
    games,
    analyses: new Map(),
    openings: new Map(),
    reviewUrl: (roomId) => `/xiangqi/game/${roomId}`,
    ...extra,
  });
}

// A flat eval with one drop: the first seat throws the game at `dropPly`.
function evals(plyCount: number, dropPly: number | null, firstSeatCpAfterDrop = -900) {
  return Array.from({ length: plyCount + 1 }, (_, ply) => ({
    ply,
    cp: dropPly !== null && ply >= dropPly ? firstSeatCpAfterDrop : 20,
    mate: null,
    best: null,
  }));
}

function analysis(roomId: string, plyCount: number, dropPly: number | null, cp?: number) {
  return [
    roomId,
    {
      roomId,
      engineId: ENGINE,
      plies: evals(plyCount, dropPly, cp),
    } as unknown as RivalryAnalysisRow,
  ] as const;
}

test('score, running series, streaks and milestones come from the outcomes in order', () => {
  const games = [row('a'), row('a'), row(null), row('b'), row('b'), row('b')];
  const rivalry = build(games);
  assert.deepEqual(rivalry.score, { a: 2, b: 3, draws: 1, total: 6 });
  assert.deepEqual(
    rivalry.series.map((point) => point.diff),
    [1, 2, 2, 1, 0, -1],
  );
  assert.deepEqual(rivalry.milestones.longestStreak, { a: 2, b: 3 });
  assert.deepEqual(rivalry.milestones.currentStreak, { who: 'b', length: 3 });
  assert.equal(rivalry.milestones.games, 6);
  assert.equal(rivalry.milestones.variants, 1);
  assert.equal(rivalry.firstGameAt, games[0]!.endedAt.toISOString());
  assert.equal(rivalry.lastGameAt, games[5]!.endedAt.toISOString());
  // Newest first.
  assert.equal(rivalry.games[0]!.roomId, games[5]!.roomId);
  assert.equal(rivalry.games[0]!.outcome, 'b');
  assert.equal(rivalry.games[3]!.outcome, 'draw');
  assert.equal(rivalry.games[0]!.aSeat, 'white');
  assert.deepEqual(rivalry.headline, { kind: 'streak', who: 'b', length: 3 });
});

test('a draw breaks a streak, and round-number games are marked', () => {
  const games = [...Array.from({ length: 9 }, () => row('a')), row(null), row('a')];
  const rivalry = build(games);
  assert.equal(rivalry.milestones.longestStreak.a, 9);
  assert.deepEqual(rivalry.milestones.currentStreak, { who: 'a', length: 1 });
  assert.deepEqual(
    rivalry.milestones.marks.map((mark) => [mark.count, mark.roomId]),
    [[10, games[9]!.roomId]],
  );
});

test('variant and clock slices under five games are left out', () => {
  const games = [
    ...Array.from({ length: MIN_SLICE_GAMES }, () => row('a', { timeClass: 'rapid' })),
    ...Array.from({ length: MIN_SLICE_GAMES - 1 }, () =>
      row('b', { variant: 'jieqi', timeClass: 'bullet' }),
    ),
  ];
  const rivalry = build(games);
  assert.deepEqual(
    rivalry.byVariant.map((slice) => [slice.key, slice.total]),
    [['xiangqi', 5]],
  );
  assert.deepEqual(
    rivalry.byClock.map((slice) => slice.key),
    ['rapid'],
  );
  assert.equal(rivalry.milestones.variants, 2);
});

test('no insight card, moment or headline split under five games in all', () => {
  const rivalry = build([row('a'), row('b'), row('a')]);
  assert.deepEqual(rivalry.byVariant, []);
  assert.deepEqual(rivalry.byClock, []);
  assert.deepEqual(rivalry.openings, []);
  assert.equal(rivalry.firstMistake, null);
  assert.deepEqual(rivalry.headline, { kind: 'lead', who: 'a', margin: 1 });
});

test('the headline names a split by pace before anything else', () => {
  const games = [
    ...Array.from({ length: 5 }, () => row('a', { timeClass: 'classical' })),
    ...Array.from({ length: 5 }, () => row('b', { timeClass: 'blitz' })),
    row('b', { timeClass: 'bullet' }),
  ];
  assert.deepEqual(build(games).headline, { kind: 'clock-split', slow: 'a', fast: 'b' });
});

test('the headline falls back to a split by game, then a level score', () => {
  const games = [
    ...Array.from({ length: 5 }, () => row('a')),
    ...Array.from({ length: 5 }, () => row('b', { variant: 'jieqi' })),
  ];
  assert.deepEqual(build(games).headline, { kind: 'variant-split', a: 'xiangqi', b: 'jieqi' });
  assert.deepEqual(build([row('a'), row('b')]).headline, { kind: 'level' });
  assert.equal(build([]).headline, null);
});

test('opening pairings are xiangqi only, keyed by opening and who played red, five games up', () => {
  const games = [
    ...Array.from({ length: 5 }, (_, i) => row(i < 4 ? 'a' : 'b', { aColor: 'red' })),
    ...Array.from({ length: 4 }, () => row('b', { aColor: 'black' })),
    ...Array.from({ length: 5 }, () => row('a', { variant: 'jieqi' })),
  ];
  const opening: ProfileGameOpening = { moves: [], name: 'central-cannon' };
  const openings = new Map(games.map((game) => [game.roomId, opening]));
  const rivalry = build(games, { openings });
  assert.deepEqual(rivalry.openings, [
    { opening: 'central-cannon', red: 'a', a: 4, b: 1, draws: 0, total: 5 },
  ]);
});

test('summarizeGameAnalysis reads accuracy, first mistakes, the biggest drop and each low', () => {
  // The first seat holds +20 until its move at ply 11 drops to -900.
  const summary = summarizeGameAnalysis(evals(30, 11), ENGINE, 30);
  assert.ok(summary);
  assert.equal(summary.firstMistake.first, 11);
  assert.equal(summary.firstMistake.second, null);
  assert.equal(summary.biggestDrop?.ply, 11);
  assert.equal(summary.biggestDrop?.seat, 'first');
  assert.ok(summary.accuracy.first < summary.accuracy.second);
  assert.equal(summary.low.first.ply, 11);
  assert.ok(summary.low.first.win < 10);
});

test('summarizeGameAnalysis refuses evals that do not cover the game', () => {
  assert.equal(summarizeGameAnalysis(evals(10, null), ENGINE, 40), null);
  assert.equal(summarizeGameAnalysis([], ENGINE, 40), null);
});

test('analysed games give accuracy, first-mistake averages, moments and top games', () => {
  const games = [
    // b (black) blunders at ply 12 and loses: a 3-move... first mistakes by b.
    ...Array.from({ length: 4 }, () => row('a', { plyCount: 30 })),
    // a, red, throws a won game at ply 21 and loses.
    row('b', { plyCount: 30 }),
    // A long unanalysed game.
    row(null, { plyCount: 120 }),
  ];
  const analyses = new Map([
    ...games.slice(0, 4).map((game) => analysis(game.roomId, 30, 12, 900)),
    analysis(games[4]!.roomId, 30, 21, -1500),
  ]);
  const rivalry = build(games, { analyses });
  assert.ok(rivalry.games.find((game) => game.roomId === games[0]!.roomId)?.accuracy);
  assert.equal(rivalry.games.find((game) => game.roomId === games[5]!.roomId)?.accuracy, null);
  assert.deepEqual(rivalry.firstMistake, { games: 5, a: 11, b: 6, aClean: 4, bClean: 1 });

  const [swing, ...rest] = rivalry.moments;
  assert.equal(swing?.kind, 'swing');
  assert.equal(swing?.roomId, games[4]!.roomId);
  assert.equal(swing?.by, 'a');
  assert.equal(swing?.ply, 21);
  assert.equal(swing?.move, 11);
  assert.equal(swing?.reviewUrl, `/xiangqi/game/${games[4]!.roomId}?ply=21`);
  // A comeback needs the winner to have been losing: a winner of the other
  // four games never was, so the next moment is the longest game.
  assert.deepEqual(
    rest.map((moment) => [moment.kind, moment.roomId, moment.ply]),
    [['longest', games[5]!.roomId, 120]],
  );
  assert.equal(rivalry.topGames.length, 3);
  assert.ok(rivalry.topGames.every((game) => game.roomId !== games[4]!.roomId));
});

test('a comeback is the winner who was furthest behind', () => {
  // a is red and sinks to -900 at ply 5, then b, black, gives it all back at ply 10.
  const game = row('a', { plyCount: 20 });
  const plies = Array.from({ length: 21 }, (_, ply) => ({
    ply,
    cp: ply < 5 ? 0 : ply < 10 ? -900 : 900,
    mate: null,
    best: null,
  }));
  const rivalry = build([game], {
    analyses: new Map([
      [
        game.roomId,
        { roomId: game.roomId, engineId: ENGINE, plies } as unknown as RivalryAnalysisRow,
      ],
    ]),
  });
  // The swing (b at ply 10) and a's comeback are one game; a
  // game is named once, so the comeback moment goes to no other game here.
  assert.equal(rivalry.moments[0]?.kind, 'swing');
  assert.equal(rivalry.moments[0]?.by, 'b');
  assert.equal(rivalry.moments[0]?.ply, 10);
  const other = row('b', { plyCount: 20, aColor: 'red' });
  const twoGames = build([game, other], {
    analyses: new Map([
      [
        game.roomId,
        { roomId: game.roomId, engineId: ENGINE, plies } as unknown as RivalryAnalysisRow,
      ],
      [
        other.roomId,
        {
          roomId: other.roomId,
          engineId: ENGINE,
          // b, black, is lost from ply 3 (first seat +900) and wins on a slow turn.
          plies: Array.from({ length: 21 }, (_, ply) => ({
            ply,
            cp: ply < 3 ? 0 : ply < 15 ? 900 - (ply - 3) * 60 : -900,
            mate: null,
            best: null,
          })),
        } as unknown as RivalryAnalysisRow,
      ],
    ]),
  });
  const comeback = twoGames.moments.find((moment) => moment.kind === 'comeback');
  assert.equal(comeback?.roomId, other.roomId);
  assert.equal(comeback?.by, 'b');
  assert.equal(comeback?.ply, 3);
});

test('hidden-information variants never feed analysis, swings or accuracy', () => {
  const games = Array.from({ length: 6 }, () => row('a', { variant: 'jieqi', plyCount: 30 }));
  const analyses = new Map(games.map((game) => analysis(game.roomId, 30, 12, 900)));
  const rivalry = build(games, { analyses });
  assert.ok(rivalry.games.every((game) => game.accuracy === null));
  assert.equal(rivalry.firstMistake, null);
  assert.deepEqual(rivalry.topGames, []);
  assert.deepEqual(
    rivalry.moments.map((moment) => moment.kind),
    ['longest'],
  );
  assert.equal(rivalry.moments[0]?.board, null);
});
