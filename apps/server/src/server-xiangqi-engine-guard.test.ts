import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applyStandardXiangqiRuledMove,
  getStandardXiangqiLegalMoves,
  STANDARD_XIANGQI_WXF_RULE,
  type XiangqiGameState,
  type XiangqiMove,
} from '@mistboard/game';
import { guardXiangqiEngineMove } from './server-xiangqi-engine.js';
import { xiangqiTenant } from './xiangqi-tenant.js';

// The bots' immediate-loss guard judges repetitions with the room's own rule,
// so a bot never walks into a perpetual check or perpetual chase loss while it
// has another move. Positions come from stored mistboard.com games
// (packages/game/fixtures/xiangqi-repetition-games.json).

function play(setup: unknown, line: string): XiangqiGameState {
  let state = xiangqiTenant.rules.createInitialState('xq_guard', setup);
  for (const token of line.split(' ')) {
    const move = getStandardXiangqiLegalMoves(state).find((m) => m.from + m.to === token);
    assert.ok(move, `illegal ${token}`);
    state = xiangqiTenant.rules.applyMove(state, move);
  }
  assert.equal(state.status.type, 'playing');
  return state;
}

function legalMove(state: XiangqiGameState, token: string): XiangqiMove {
  const move = getStandardXiangqiLegalMoves(state).find((m) => m.from + m.to === token);
  assert.ok(move, `illegal ${token}`);
  return move;
}

// xq_483eaf3b: the level 5 bot (Black) shuffled its chariot i8-i9 against the
// red chariot's g8-g9 until Red's g8g9 completed the repetition. Under the WXF
// rule Black chased on every move of the cycle, so i9i8 lets Red win at once.
const CHASE_LINE =
  'h1g3 h10g8 b3b5 b8e8 b5g5 h8h6 g5g8 i10i8 g8g9 h6i6 h3i3 i6i3 i1i3 i8i9 g9g8 i9i8 g8g9 i8i9 g9g8';

const WXF_V1 = { progressClockLimit: 120, adjudicationRule: STANDARD_XIANGQI_WXF_RULE };

test('the guard keeps a bot out of a perpetual chase loss in a wxf-v1 room', () => {
  const state = play(WXF_V1, CHASE_LINE);
  assert.equal(state.status.type === 'playing' && state.status.turn, 'black');
  const chosen = legalMove(state, 'i9i8');
  // The loss the guard has to see: Red's reply ends the game on the chase.
  const after = applyStandardXiangqiRuledMove(state, chosen);
  const reply = applyStandardXiangqiRuledMove(after, legalMove(after, 'g8g9'));
  assert.deepEqual(reply.status, { type: 'finished', winner: 'red', reason: 'perpetual-chase' });

  const legal = getStandardXiangqiLegalMoves(state);
  const guarded = guardXiangqiEngineMove(state, chosen, legal);
  assert.notDeepEqual(guarded, chosen);
  const next = applyStandardXiangqiRuledMove(state, guarded);
  assert.equal(next.status.type, 'playing');
});

test('in a new room the guard avoids only the repeat the bot would make itself', () => {
  const state = play(xiangqiTenant.rules.createSetup?.(), CHASE_LINE);
  // Red's reply completes the repetition, and the game goes on: nothing to avoid.
  const chosen = legalMove(state, 'i9i8');
  const legal = getStandardXiangqiLegalMoves(state);
  assert.deepEqual(guardXiangqiEngineMove(state, chosen, legal), chosen);

  // From there i8i9 repeats on Black's own move and loses, so the guard varies.
  const continued = play(xiangqiTenant.rules.createSetup?.(), `${CHASE_LINE} i9i8 g8g9`);
  const repeat = legalMove(continued, 'i8i9');
  assert.deepEqual(applyStandardXiangqiRuledMove(continued, repeat).status, {
    type: 'finished',
    winner: 'red',
    reason: 'perpetual-chase',
  });
  const guarded = guardXiangqiEngineMove(
    continued,
    repeat,
    getStandardXiangqiLegalMoves(continued),
  );
  assert.notDeepEqual(guarded, repeat);
  assert.equal(applyStandardXiangqiRuledMove(continued, guarded).status.type, 'playing');
});

test('a room from before the chase rule still lets the bot repeat a chase to a draw', () => {
  // Planted: the same line under the old rule is a draw, so the guard keeps it.
  const state = play({ progressClockLimit: 120 }, CHASE_LINE);
  const chosen = legalMove(state, 'i9i8');
  const legal = getStandardXiangqiLegalMoves(state);
  assert.deepEqual(guardXiangqiEngineMove(state, chosen, legal), chosen);
});

// xq_b09b399a: Red checked with the chariot on every move (f9-e9-f9) and lost
// on its own third repetition. The guard used to pass a move that ends the
// game, so it let the bot make the losing check itself.
test('the guard keeps a bot from completing its own perpetual check', () => {
  const line =
    'b1c3 b8e8 h3e3 h8h3 e3e7 f10e9 b3b8 b10c8 i1i3 h3h4 e7e5 a10b10 i3h3 b10b8 h1g3 b8b3 a1a3 b3a3 g3e2 a3b3 c4c5 e10f10 c5c6 c7c6 e2d4 b3c3 c1e3 h10g8 e5i5 i10h10 h3f3 f10e10 i5d5 h4e4 d4e2 c3d3 d5e5 h10h6 f3f9 h6d6 e5d5 d6d5 f9e9 e10f10 e9f9 f10e10 f9e9 e10f10 e9f9 f10e10';
  for (const setup of [{ progressClockLimit: 120 }, WXF_V1, xiangqiTenant.rules.createSetup?.()]) {
    const state = play(setup, line);
    const chosen = legalMove(state, 'f9e9');
    const after = applyStandardXiangqiRuledMove(state, chosen);
    assert.deepEqual(after.status, { type: 'finished', winner: 'black', reason: 'chasing' });
    const guarded = guardXiangqiEngineMove(state, chosen, getStandardXiangqiLegalMoves(state));
    assert.notDeepEqual(guarded, chosen);
  }
});
