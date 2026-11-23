import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyChineseCheckersMove,
  createChineseCheckersGame,
  getChineseCheckersDestinations,
  getChineseCheckersLegalMoves,
} from '@mistboard/game';
import {
  CHINESE_CHECKERS_NO_SELECTION,
  type ChineseCheckersInputContext,
  type ChineseCheckersSelection,
  type ChineseCheckersTapResult,
  chineseCheckersInputContext,
  chineseCheckersTap,
} from './chinese-checkers-input.js';

type Tap = typeof chineseCheckersTap;

const start = createChineseCheckersGame();
const redContext = chineseCheckersInputContext(start, 'red');
const moves = getChineseCheckersLegalMoves(start);
const first = moves[0]!;
const second = moves.find((m) => m.from !== first.from)!;
const emptyNonDestination = start.board.findIndex(
  (piece, id) => piece === null && !getChineseCheckersDestinations(start, first.from).includes(id),
);
const bluePiece = start.board.indexOf('blue');

/** Runs the tap-tap script against a machine and returns the first broken
 * expectation, or null when it holds. */
function scriptFailure(tap: Tap, context: ChineseCheckersInputContext): string | null {
  let selection: ChineseCheckersSelection = CHINESE_CHECKERS_NO_SELECTION;
  let result: ChineseCheckersTapResult;
  const step = (hole: number | null) => {
    result = tap(selection, hole, context);
    selection = result.selection;
    return result;
  };
  if (step(first.from).selection.selected !== first.from) return 'select own piece';
  const expected = getChineseCheckersDestinations(start, first.from);
  if (selection.destinations.join() !== expected.join()) return 'destinations shown';
  if (step(second.from).selection.selected !== second.from) return 'reselect another own piece';
  if (step(second.from).selection.selected !== null) return 'tap selected piece clears';
  step(first.from);
  if (step(emptyNonDestination).move !== null || selection.selected !== null)
    return 'tap empty non-destination clears without a move';
  step(first.from);
  if (step(bluePiece).selection.selected !== null) return 'tap opponent piece clears';
  step(first.from);
  if (step(null).selection.selected !== null) return 'tap off the board clears';
  step(first.from);
  const made = step(first.to).move;
  if (made?.from !== first.from || made.to !== first.to) return 'tap destination moves';
  if (selection.selected !== null) return 'move clears the selection';
  return null;
}

test('tap-tap: select, reselect, clear and move', () => {
  assert.equal(scriptFailure(chineseCheckersTap, redContext), null);
});

test('planted: a machine that moves to any empty hole breaks the script', () => {
  const anyEmpty: Tap = (current, hole, context) =>
    current.selected !== null && hole !== null && context.board[hole] === null
      ? { selection: CHINESE_CHECKERS_NO_SELECTION, move: { from: current.selected, to: hole } }
      : chineseCheckersTap(current, hole, context);
  assert.equal(
    scriptFailure(anyEmpty, redContext),
    'tap empty non-destination clears without a move',
  );
});

test('planted: a machine that keeps the selection on a second tap breaks the script', () => {
  const sticky: Tap = (current, hole, context) =>
    hole === current.selected
      ? { selection: current, move: null }
      : chineseCheckersTap(current, hole, context);
  assert.equal(scriptFailure(sticky, redContext), 'tap selected piece clears');
});

test('nothing selects off turn, for a spectator, or after the game', () => {
  for (const context of [
    chineseCheckersInputContext(start, 'blue'),
    chineseCheckersInputContext(start, null),
  ]) {
    assert.equal(
      chineseCheckersTap(CHINESE_CHECKERS_NO_SELECTION, first.from, context).selection.selected,
      null,
    );
    assert.equal(
      chineseCheckersTap(CHINESE_CHECKERS_NO_SELECTION, bluePiece, context).selection.selected,
      null,
    );
  }
  // A selection held from before the turn passed cannot move.
  const held = chineseCheckersTap(CHINESE_CHECKERS_NO_SELECTION, first.from, redContext).selection;
  const after = applyChineseCheckersMove(start, first);
  assert.ok(after.ok);
  const stale = chineseCheckersTap(held, first.to, chineseCheckersInputContext(after.state, 'red'));
  assert.equal(stale.move, null);
  assert.equal(stale.selection.selected, null);
  // Blue, to move now, selects its own piece.
  const blue = chineseCheckersInputContext(after.state, 'blue');
  assert.equal(
    chineseCheckersTap(CHINESE_CHECKERS_NO_SELECTION, bluePiece, blue).selection.selected,
    bluePiece,
  );
  const finished = {
    ...start,
    status: { type: 'finished', winner: null, reason: 'ply-cap' } as const,
  };
  assert.equal(
    chineseCheckersTap(
      CHINESE_CHECKERS_NO_SELECTION,
      first.from,
      chineseCheckersInputContext(finished, 'red'),
    ).selection.selected,
    null,
  );
});

test('an own piece with no legal move does not select, and drops a held selection', () => {
  const blocked = start.board.findIndex(
    (piece, id) => piece === 'red' && getChineseCheckersDestinations(start, id).length === 0,
  );
  assert.ok(blocked >= 0, 'the start has a blocked red piece');
  const fresh = chineseCheckersTap(CHINESE_CHECKERS_NO_SELECTION, blocked, redContext);
  assert.deepEqual(fresh, { selection: CHINESE_CHECKERS_NO_SELECTION, move: null });
  const held = chineseCheckersTap(CHINESE_CHECKERS_NO_SELECTION, first.from, redContext).selection;
  const after = chineseCheckersTap(held, blocked, redContext);
  assert.equal(after.move, null);
  assert.equal(after.selection.selected, null);
});
