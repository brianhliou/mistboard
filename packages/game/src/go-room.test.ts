import assert from 'node:assert/strict';
import test from 'node:test';
import * as game from './index.js';

type Room = game.GoRoomState;
type Move = game.GoRoomMove;

const at = (x: number, y: number) => y * 9 + x;

function play(room: Room, moves: readonly [Move, game.GoColor][]): { room: Room; log: Move[] } {
  const log: Move[] = [];
  let state = room;
  for (const [move, seat] of moves) {
    const canonical = game.canonicalGoRoomMove(state, move, seat);
    assert.ok(canonical, `refused ${JSON.stringify(move)} for ${seat}`);
    const next = game.applyGoRoomMove(state, canonical);
    assert.notEqual(next, state);
    log.push(canonical);
    state = next;
  }
  return { room: state, log };
}

const place = (x: number, y: number, seat: game.GoColor): [Move, game.GoColor] => [
  { type: 'place', point: at(x, y) },
  seat,
];

test('a ko retake is refused with its reason and never reaches the log', () => {
  const { room } = play(game.createGoRoomState('go_ko'), [
    place(2, 3, 'black'),
    place(3, 3, 'white'),
    place(1, 4, 'black'),
    place(4, 4, 'white'),
    place(2, 5, 'black'),
    place(3, 5, 'white'),
    place(3, 4, 'black'),
    place(2, 4, 'white'),
  ]);
  const retake: Move = { type: 'place', point: at(3, 4) };
  assert.equal(game.canonicalGoRoomMove(room, retake, 'black'), null);
  assert.deepEqual(game.goRoomRejection(room, retake), {
    type: 'forbidden',
    point: at(3, 4),
    reason: 'superko',
  });
  // The wire form rebuilds the history, so a client sees the same refusal.
  const view = game.getGoPlayerView(room, 'black');
  const rebuilt = game.goGameFromWire(JSON.parse(JSON.stringify(view.game)));
  assert.ok(rebuilt);
  assert.equal(game.checkGoMove(rebuilt, { type: 'place', point: at(3, 4) }).ok, false);
  assert.equal(view.legalPoints.includes(at(3, 4)), false);
});

test('suicide is refused, and only the seat to move may place', () => {
  const { room } = play(game.createGoRoomState('go_suicide'), [
    place(8, 8, 'black'),
    place(1, 0, 'white'),
    place(8, 7, 'black'),
    place(0, 1, 'white'),
  ]);
  const corner: Move = { type: 'place', point: at(0, 0) };
  assert.equal(game.canonicalGoRoomMove(room, corner, 'black'), null);
  assert.equal(game.goRoomRejection(room, corner)?.reason, 'suicide');
  assert.equal(game.canonicalGoRoomMove(room, { type: 'place', point: at(4, 4) }, 'white'), null);
});

test('two passes open scoring with a stamped proposal; toggle, accept and finish', () => {
  const opening = play(game.createGoRoomState('go_score'), [
    place(2, 2, 'black'),
    place(6, 6, 'white'),
    place(2, 6, 'black'),
    // A lone white stone deep in black's corner: the proposal should call it dead.
    place(1, 1, 'white'),
    place(6, 2, 'black'),
  ]);
  const passed = play(opening.room, [
    [{ type: 'pass' }, 'white'],
    [{ type: 'pass' }, 'black'],
  ]);
  const room = passed.room;
  assert.equal(room.go.phase, 'scoring');
  assert.equal(room.status.type, 'playing');
  const stamped = passed.log[1];
  assert.equal(stamped?.type, 'pass');
  assert.ok(stamped?.type === 'pass' && Array.isArray(stamped.dead));
  assert.deepEqual(room.scoring?.dead, stamped.type === 'pass' ? stamped.dead : null);
  // Clock and seat rules in scoring: nobody's clock, both seats act.
  assert.equal(game.goRoomClockOwner(room), null);
  assert.ok(game.goRoomSeatMayAct(room, 'black') && game.goRoomSeatMayAct(room, 'white'));
  // A placement in scoring is refused until someone resumes.
  assert.equal(game.canonicalGoRoomMove(room, { type: 'place', point: at(4, 4) }, 'black'), null);

  const accepted = play(room, [[{ type: 'accept' }, 'black']]).room;
  assert.deepEqual(accepted.scoring?.accepted, { black: true, white: false });
  assert.equal(game.canonicalGoRoomMove(accepted, { type: 'accept' }, 'black'), null);
  // A toggle by either seat clears both acceptances.
  const toggledPoint = at(6, 6);
  const toggled = play(accepted, [[{ type: 'toggle-dead', point: toggledPoint }, 'white']]).room;
  assert.deepEqual(toggled.scoring?.accepted, { black: false, white: false });
  assert.equal(
    toggled.scoring?.dead.includes(toggledPoint),
    !accepted.scoring?.dead.includes(toggledPoint),
  );
  const finished = play(toggled, [
    [{ type: 'accept' }, 'white'],
    [{ type: 'accept' }, 'black'],
  ]).room;
  assert.equal(finished.status.type, 'finished');
  assert.ok(finished.go.result);
  assert.deepEqual(finished.status, {
    type: 'finished',
    winner: finished.go.result.winner,
    reason: 'score',
  });
  assert.deepEqual(finished.go.result.dead, toggled.scoring?.dead);
  assert.deepEqual(game.getGoPlayerView(finished, 'white').score, finished.go.result);
});

test('resume returns to play with the kernel turn and no scoring state', () => {
  const { room } = play(game.createGoRoomState('go_resume'), [
    place(4, 4, 'black'),
    [{ type: 'pass' }, 'white'],
    [{ type: 'pass' }, 'black'],
  ]);
  const resumed = play(room, [[{ type: 'resume' }, 'black']]).room;
  assert.equal(resumed.go.phase, 'play');
  assert.equal(resumed.scoring, null);
  assert.deepEqual(resumed.status, { type: 'playing', turn: resumed.go.turn });
  assert.equal(game.goRoomClockOwner(resumed), resumed.go.turn);
  // Play goes on, and a new pair of passes opens a fresh scoring phase.
  const again = play(resumed, [
    [{ type: 'place', point: at(5, 5) }, resumed.go.turn],
    [{ type: 'pass' }, resumed.go.turn === 'black' ? 'white' : 'black'],
    [{ type: 'pass' }, resumed.go.turn],
  ]).room;
  assert.equal(again.go.phase, 'scoring');
  assert.deepEqual(again.scoring?.accepted, { black: false, white: false });
});

test('a logged game replays to the same state from JSON', () => {
  const { room, log } = play(game.createGoRoomState('go_replay'), [
    place(2, 2, 'black'),
    place(6, 6, 'white'),
    [{ type: 'pass' }, 'black'],
    [{ type: 'pass' }, 'white'],
    [{ type: 'toggle-dead', point: at(6, 6) }, 'black'],
    [{ type: 'accept' }, 'white'],
    [{ type: 'accept' }, 'black'],
  ]);
  const stored = JSON.parse(JSON.stringify(log)) as unknown[];
  let replayed = game.createGoRoomState('go_replay');
  for (const move of stored) {
    assert.ok(game.isGoRoomMove(move));
    replayed = game.applyGoRoomMove(replayed, move);
  }
  assert.deepEqual(replayed.status, room.status);
  assert.deepEqual(replayed.go.result, room.go.result);
  // A pass that ends play without a proposal is refused on replay.
  const bare = game.applyGoRoomMove(
    play(game.createGoRoomState('go_bare'), [[{ type: 'pass' }, 'black']]).room,
    { type: 'pass' },
  );
  assert.equal(bare.go.phase, 'play');
});

test('wire parsing reads points and actions and nothing else', () => {
  assert.deepEqual(game.goRoomMoveFromMessage({ to: 'D4' }), { type: 'place', point: at(3, 3) });
  assert.deepEqual(game.goRoomMoveFromMessage({ action: 'pass' }), { type: 'pass' });
  assert.deepEqual(game.goRoomMoveFromMessage({ action: 'toggle-dead', to: 'J9' }), {
    type: 'toggle-dead',
    point: at(8, 8),
  });
  assert.equal(game.goRoomMoveFromMessage({ to: 'T19' }), null);
  assert.equal(game.goRoomMoveFromMessage({ action: 'toggle-dead' }), null);
  assert.equal(game.goRoomMoveFromMessage({ action: 'resign' }), null);
  // A client cannot stamp its own proposal or another seat.
  assert.deepEqual(game.goRoomMoveFromMessage({ action: 'accept', by: 'white' } as never), {
    type: 'accept',
  });
});
