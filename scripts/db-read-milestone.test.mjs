import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { peopleGamesQuery, summarizePeopleGames } from './milestone-people-games.mjs';

const game = (variant, termination, result, plies, seats = 2) => ({
  variant,
  termination,
  result,
  plies,
  seats,
});

test('games between people are split by variant, ending and length', () => {
  const summary = summarizePeopleGames([
    game('xiangqi', 'checkmate', 'red-wins', 61),
    game('jieqi', 'resignation', 'black-wins', 40),
    game('jieqi', 'agreement', 'draw', 150),
    game('jieqi', 'resignation', 'red-wins', 7),
    game('banqi', 'timeout', 'draw', 20),
    game('banqi', 'timeout', 'red-wins', 30),
  ]);
  assert.deepEqual(summary, {
    games: 6,
    draws: 2,
    variants: [
      { variant: 'jieqi', games: 3 },
      { variant: 'banqi', games: 2 },
      { variant: 'xiangqi', games: 1 },
    ],
    endings: [
      { ending: 'resignation', games: 2, draws: 0 },
      { ending: 'timeout', games: 2, draws: 1 },
      { ending: 'agreement', games: 1, draws: 1 },
      { ending: 'checkmate', games: 1, draws: 0 },
    ],
    // One side's moves: 4, 10, 15, 20, 31, 75.
    medianMoves: 17.5,
    longestMoves: 75,
    longestVariant: 'jieqi',
  });
});

test('an odd number of games has a whole median, and every split adds up to the total', () => {
  const rows = [3, 9, 100].map((plies) => game('xiangqi', 'checkmate', 'red-wins', plies));
  const summary = summarizePeopleGames(rows);
  assert.equal(summary.medianMoves, 5);
  for (const split of [summary.variants, summary.endings]) {
    assert.equal(
      split.reduce((sum, row) => sum + row.games, 0),
      summary.games,
    );
  }
});

test('a game for four is divided by its four seats', () => {
  const rows = [game('mahjong', 'win', 'east-wins', 90, 4), game('xiangqi', 'x', 'draw', 50)];
  const summary = summarizePeopleGames(rows);
  assert.equal(summary.longestMoves, 25);
  assert.equal(summary.longestVariant, 'xiangqi');
  assert.equal(summary.medianMoves, 24);
});

test('no games is zero with no length, not a crash', () => {
  assert.deepEqual(summarizePeopleGames([]), {
    games: 0,
    draws: 0,
    variants: [],
    endings: [],
    medianMoves: null,
    longestMoves: null,
    longestVariant: null,
  });
});

test('planted: a row without a length or an ending stops the read', () => {
  assert.throws(() => summarizePeopleGames([game('xiangqi', 'checkmate', 'red-wins', null)]), {
    message: /Invalid game length/,
  });
  assert.throws(() => summarizePeopleGames([game('xiangqi', null, 'red-wins', 10)]), {
    message: /missing its variant, ending or result/,
  });
});

// Which games the filter drops is proved against Postgres in
// persistence-counted-games*.test.ts. Here: the query is that filter.
test('the query is one SELECT on the canonical people-games filter', async () => {
  const filters = await import('../apps/server/src/persistence-counted-games.ts');
  const sql = peopleGamesQuery(filters);
  assert.ok(sql.endsWith(`WHERE ${filters.countedPublicGame('g')} AND g.mode = 'pvp'`));
  const bare = sql.replace(/'[^']*'/g, "''");
  assert.match(bare, /^SELECT /);
  assert.ok(!bare.includes(';'));
  assert.doesNotMatch(bare, /\b(INSERT|UPDATE|DELETE|MERGE|CREATE|DROP|ALTER|TRUNCATE|SET)\b/i);
});

test('the milestone script puts the breakdown, and its total, in the record', () => {
  const source = readFileSync(new URL('./db-read-milestone.mjs', import.meta.url), 'utf8');
  assert.match(source, /client\.query\(\s*peopleGamesQuery\(\{ countedPublicGame \}\),?\s*\)/);
  assert.match(source, /gamesBetweenPeople: peopleGames\.games,/);
  assert.match(source, /^ {2}peopleGames,$/m);
});
