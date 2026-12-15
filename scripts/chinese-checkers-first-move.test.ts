import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chineseCheckersEngines } from '../packages/game/src/chinese-checkers-engine-registry.js';
import {
  type ChineseCheckersSide,
  chineseCheckersNeighbors,
  chineseCheckersTargetHoles,
} from '../packages/game/src/variants-chinese-checkers.js';
import { parseMatchSide } from './chinese-checkers-engine-match.js';
import {
  checkTally,
  type GameRecord,
  hasFillingMove,
  runFirstMoveMatch,
  soloMoves,
  summarize,
  tallyBySeat,
} from './chinese-checkers-first-move.js';

const side = (text: string) => parseMatchSide(text, chineseCheckersEngines);

test('a tiny fixed-seed mirror match tallies by seat, and repeats exactly', async () => {
  // Seed 5 is one whose six level-1 games split 2-4; the level table and the
  // bot's search decide that, so a change to either may need another seed (7
  // went 3-3 after a level 1 change, 3 after the move 50 rule, 540466244, and
  // 12 went 5-1 once the bot steers its last pieces out of its corner; seed 5
  // went from 4-2 to 2-4 once it guards its last piece outside the target).
  const options = { red: side('1'), blue: side('1'), games: 6, seed: 5, noSolo: true } as const;
  const records = await runFirstMoveMatch(options);
  const tally = tallyBySeat(records);
  assert.deepEqual(tally, { red: 2, blue: 4, draws: 0 });
  assert.equal(checkTally(records, tally), null);
  const again = await runFirstMoveMatch(options);
  assert.deepEqual(
    again.map((r) => r.sequence),
    records.map((r) => r.sequence),
  );
  // The planted check: the same counts with the seats swapped must fail.
  assert.notEqual(tally.red, tally.blue, 'the fixture needs unequal seats to catch a swap');
  const swapped = { red: tally.blue, blue: tally.red, draws: tally.draws };
  assert.match(checkTally(records, swapped) ?? '', /^red: tally 4, records 2$/);
});

test('the stronger side wins from either seat, and the tally follows the seat', async () => {
  const strongRed = await runFirstMoveMatch({
    red: side('6'),
    blue: side('1'),
    games: 3,
    seed: 11,
    noSolo: true,
  });
  const strongBlue = await runFirstMoveMatch({
    red: side('1'),
    blue: side('6'),
    games: 3,
    seed: 11,
    noSolo: true,
  });
  assert.deepEqual(tallyBySeat(strongRed), { red: 3, blue: 0, draws: 0 });
  assert.deepEqual(tallyBySeat(strongBlue), { red: 0, blue: 3, draws: 0 });
  // Since the all-pieces-home rule (2026-12-04) a level-1 piece left in the
  // stronger side's target holds off its win until the move 50 rule ends the
  // game on the weaker side's own 50th move. At seed 11 five of the six games
  // ended that way until the bot learned to steer its last pieces out of its
  // corner; now all six end by all ten home, and the deadline branch below
  // checks any game that still ends by the move 50 rule.
  for (const r of [...strongRed, ...strongBlue]) {
    const redMovedLast = r.redMoves === r.blueMoves + 1;
    if (r.reason === 'home') {
      assert.equal(redMovedLast, r.winner === 'red', `${r.winner} wins on its own move`);
    } else {
      assert.equal(r.reason, 'home-deadline');
      assert.equal(redMovedLast, r.winner === 'blue', `${r.winner} wins on the loser's move`);
      assert.equal(r.winner === 'red' ? r.blueMoves : r.redMoves, 50, 'on the loser’s move 50');
    }
  }
  assert.ok(
    [...strongRed, ...strongBlue].some((r) => r.reason === 'home'),
    'at least one game ends with all ten home',
  );
});

test('summarize refuses records whose tally it cannot reproduce', () => {
  const record = (winner: ChineseCheckersSide | null, oneMove: boolean): GameRecord => ({
    game: 0,
    red: 'a',
    blue: 'b',
    winner,
    reason: winner === null ? 'repetition' : 'home',
    plies: winner === 'red' ? 61 : 60,
    redMoves: winner === 'red' ? 31 : 30,
    blueMoves: 30,
    firstMoveHop: true,
    loserHome: winner === null ? null : 9,
    loserDistanceExcess: winner === null ? null : 1,
    loserOneMove: winner === null ? null : oneMove,
    loserSolo: winner === null ? null : 1,
    winnerInLoserTarget: 0,
    sequence: `${winner}-${oneMove}`,
  });
  const summary = summarize([
    record('red', true),
    record('red', false),
    record('blue', true),
    record(null, false),
  ]);
  assert.deepEqual(summary.tally, { red: 2, blue: 1, draws: 1 });
  assert.equal(summary.redScore, 2.5 / 4);
  // Equal turns only turns a Red win into a draw; Blue already had as many moves.
  assert.equal(summary.equalTurnsDraws, 1);
  assert.equal(summary.oneTempo, 2);
});

test('hasFillingMove sees a one-move finish and nothing further away', () => {
  const target = chineseCheckersTargetHoles('red', 10);
  const gap = target[0]!;
  const approach = chineseCheckersNeighbors(gap).find((id) => !target.includes(id))!;
  const board: (ChineseCheckersSide | null)[] = Array(49).fill(null);
  for (const id of target.slice(1)) board[id] = 'red';
  board[1] = 'blue';
  board[approach] = 'red';
  assert.equal(hasFillingMove(board, 'red'), true);
  board[approach] = null;
  board[0] = 'red';
  assert.equal(hasFillingMove(board, 'red'), false);
});

test('solo moves from the start are deterministic and near the race length', async () => {
  const start: (ChineseCheckersSide | null)[] = Array(49).fill(null);
  for (let id = 0; id < 10; id += 1) start[id] = 'red';
  const engine = chineseCheckersEngines.engine('cc-alphabeta');
  const first = await soloMoves(engine, 6, start, 'red', 5, 40_000);
  const second = await soloMoves(engine, 6, start, 'red', 5, 40_000);
  assert.equal(first, second);
  assert.ok(first !== null && first >= 18 && first <= 40, `solo took ${first}`);
});
