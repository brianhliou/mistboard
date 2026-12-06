import assert from 'node:assert/strict';
import test from 'node:test';
import * as game from './index.js';

test('a new room is the kernel default game, red to move', () => {
  const room = game.createChineseCheckersRoomState('ccx_1', game.CHINESE_CHECKERS_DEFAULT_RULES);
  assert.deepEqual(room.status, { type: 'playing', turn: 'red' });
  assert.equal(room.moveNumber, 1);
  assert.equal(room.lastMove, null);
  assert.deepEqual(room.rules, game.CHINESE_CHECKERS_DEFAULT_RULES);
  const pieces = game.CHINESE_CHECKERS_DEFAULT_RULES.piecesPerSide;
  assert.equal(room.board.filter((side) => side === 'red').length, pieces);
  assert.equal(room.board.filter((side) => side === 'blue').length, pieces);
});

test('a legal move advances the turn, keeps the id and records the path', () => {
  const room = game.createChineseCheckersRoomState('ccx_1', game.CHINESE_CHECKERS_DEFAULT_RULES);
  const [move] = game.getChineseCheckersLegalMoves(game.chineseCheckersKernelState(room));
  assert.ok(move);
  const result = game.applyChineseCheckersRoomMove(room, move);
  assert.ok(result.ok);
  assert.equal(result.state.id, 'ccx_1');
  assert.deepEqual(result.state.status, { type: 'playing', turn: 'blue' });
  assert.equal(result.state.moveNumber, 1);
  assert.equal(result.state.lastMove?.from, move.from);
  assert.equal(result.state.lastMove?.to, move.to);
  assert.equal(result.state.lastMove?.path[0], move.from);
  assert.equal(result.state.lastMove?.path.at(-1), move.to);
});

test('an illegal move is refused with the kernel reason and the state is unchanged', () => {
  const room = game.createChineseCheckersRoomState('ccx_1', game.CHINESE_CHECKERS_DEFAULT_RULES);
  const blue = room.board.indexOf('blue');
  const empty = room.board.indexOf(null);
  const result = game.applyChineseCheckersRoomMove(room, { from: blue, to: empty });
  assert.deepEqual(result, { ok: false, reason: 'not-your-piece' });
});

test('a finished room refuses every move', () => {
  const room = game.createChineseCheckersRoomState('ccx_1', game.CHINESE_CHECKERS_DEFAULT_RULES);
  const done: game.ChineseCheckersRoomState = {
    ...room,
    status: { type: 'finished', winner: 'blue', reason: 'resignation' },
  };
  const [move] = game.getChineseCheckersLegalMoves(game.chineseCheckersKernelState(room));
  assert.deepEqual(game.applyChineseCheckersRoomMove(done, move!), {
    ok: false,
    reason: 'game-over',
  });
  assert.deepEqual(game.getChineseCheckersPlayerView(done, 'red').legalMoves, []);
});

test('the view lists moves only for the seat to move and drops the repetition table', () => {
  const room = game.createChineseCheckersRoomState('ccx_1', game.CHINESE_CHECKERS_DEFAULT_RULES);
  const red = game.getChineseCheckersPlayerView(room, 'red');
  assert.ok(red.legalMoves.length > 0);
  assert.equal('repetitions' in red, false);
  assert.deepEqual(game.getChineseCheckersPlayerView(room, 'blue').legalMoves, []);
  assert.deepEqual(game.getChineseCheckersPlayerView(room, 'red', true).legalMoves, []);
});

test('engine ids name exactly levels 1 to 8', () => {
  assert.equal(game.CHINESE_CHECKERS_ENGINE_IDS.length, 8);
  assert.equal(game.chineseCheckersEngineLevel('chinese-checkers-level-8'), 8);
  for (const id of ['chinese-checkers-level-0', 'chinese-checkers-level-9', 'rapfi-level-1', '']) {
    assert.equal(game.isChineseCheckersEngineId(id), false, id);
    assert.equal(game.chineseCheckersEngineLevel(id), null, id);
  }
});

test('players are offered levels 1 to 7; level 8 stays a known id but is not playable', () => {
  assert.deepEqual(
    [...game.CHINESE_CHECKERS_PLAYABLE_ENGINE_IDS],
    [1, 2, 3, 4, 5, 6, 7].map((level) => `chinese-checkers-level-${level}`),
  );
  assert.equal(game.isChineseCheckersPlayableEngineId('chinese-checkers-level-7'), true);
  assert.equal(game.isChineseCheckersPlayableEngineId('chinese-checkers-level-8'), false);
  // A game recorded against level 8 still names a known engine.
  assert.equal(game.isChineseCheckersEngineId('chinese-checkers-level-8'), true);
  for (const id of game.CHINESE_CHECKERS_PLAYABLE_ENGINE_IDS)
    assert.equal(game.isChineseCheckersEngineId(id), true, id);
});

test('a bot game played through the room wrapper ends with a kernel result', () => {
  let room = game.createChineseCheckersRoomState('ccx_bot', game.CHINESE_CHECKERS_DEFAULT_RULES);
  for (let i = 0; i < 400 && room.status.type === 'playing'; i += 1) {
    const choice = game.chooseChineseCheckersMove(game.chineseCheckersKernelState(room), {
      level: 2,
      seed: i,
    });
    assert.ok(choice);
    const next = game.applyChineseCheckersRoomMove(room, choice.move);
    assert.ok(next.ok);
    room = next.state;
  }
  assert.equal(room.status.type, 'finished');
});
