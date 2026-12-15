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
  // Clock and seat rules in scoring: the clock runs for the seat that owes an
  // answer (first the one who did not pass last), and both seats act.
  assert.equal(game.goRoomClockOwner(room), 'white');
  assert.ok(game.goRoomSeatMayAct(room, 'black') && game.goRoomSeatMayAct(room, 'white'));
  // A placement in scoring is refused until someone resumes.
  assert.equal(game.canonicalGoRoomMove(room, { type: 'place', point: at(4, 4) }, 'black'), null);

  const accepted = play(room, [[{ type: 'accept' }, 'black']]).room;
  assert.deepEqual(accepted.scoring?.accepted, { black: true, white: false });
  assert.equal(game.goRoomClockOwner(accepted), 'white');
  assert.equal(game.canonicalGoRoomMove(accepted, { type: 'accept' }, 'black'), null);
  // A toggle by either seat clears both acceptances.
  const toggledPoint = at(6, 6);
  const toggled = play(accepted, [[{ type: 'toggle-dead', point: toggledPoint }, 'white']]).room;
  assert.deepEqual(toggled.scoring?.accepted, { black: false, white: false });
  assert.equal(game.goRoomClockOwner(toggled), 'black', 'the other seat answers a new marking');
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
  // Play goes on, and a new pair of passes ends the game.
  const again = play(resumed, [
    [{ type: 'place', point: at(5, 5) }, resumed.go.turn],
    [{ type: 'pass' }, resumed.go.turn === 'black' ? 'white' : 'black'],
    [{ type: 'pass' }, resumed.go.turn],
  ]).room;
  assert.equal(again.go.phase, 'finished');
  assert.equal(again.status.type, 'finished');
});

test('a clock that runs out in scoring settles on the first marking, not the one on the table', () => {
  const { room } = play(game.createGoRoomState('go_settle'), [
    place(2, 2, 'black'),
    place(6, 6, 'white'),
    place(2, 6, 'black'),
    [{ type: 'pass' }, 'white'],
    [{ type: 'pass' }, 'black'],
  ]);
  const proposal = room.scoring!.dead;
  // Black marks White's living stone dead and waits.
  const marked = play(room, [[{ type: 'toggle-dead', point: at(6, 6) }, 'black']]).room;
  assert.notDeepEqual(marked.scoring?.dead, proposal);
  const expiry = game.goRoomClockExpiryMove(marked);
  assert.deepEqual(expiry, { type: 'settle' });
  const settled = game.applyGoRoomMove(marked, expiry!);
  assert.ok(settled.status.type === 'finished' && settled.status.reason === 'score');
  assert.deepEqual(settled.go.result?.dead, proposal);
  // In play a clock that runs out still loses, and no client message says settle.
  assert.equal(game.goRoomClockExpiryMove(game.createGoRoomState('go_settle_play')), null);
  assert.equal(
    game.canonicalGoRoomMove(game.createGoRoomState('go_settle_play'), { type: 'settle' }, 'black'),
    null,
  );
  assert.equal(game.goRoomMoveFromMessage({ action: 'settle' }), null);
});

// Planted: a player who marked and resumed without end kept the game from ever
// finishing, because every new stone bought another round of marking.
test('play resumes once: the next two passes end the game on the server count', () => {
  const pass: Move = { type: 'pass' };
  const first = play(game.createGoRoomState('go_resume_once'), [
    place(2, 2, 'black'),
    place(6, 6, 'white'),
    place(2, 6, 'black'),
    [pass, 'white'],
    [pass, 'black'],
    // White's living stone marked dead, and White disputes it.
    [{ type: 'toggle-dead', point: at(6, 6) }, 'black'],
    [{ type: 'resume' }, 'white'],
  ]).room;
  assert.equal(first.go.phase, 'play');
  for (const stones of [[], [place(6, 2, 'white'), place(5, 5, 'black')]]) {
    const { room, log } = play(first, [...stones, [pass, 'white'], [pass, 'black']]);
    assert.ok(room.status.type === 'finished' && room.status.reason === 'score');
    const ending = log.at(-1);
    assert.ok(ending?.type === 'pass' && ending.dead);
    assert.deepEqual(room.go.result?.dead, ending.dead, 'the server count, not the disputed one');
    for (const move of [{ type: 'resume' }, { type: 'toggle-dead', point: at(6, 6) }] as Move[])
      assert.equal(game.canonicalGoRoomMove(room, move, 'black'), null);
  }
});

// Planted: an accept took whatever was marked when it arrived, so a marking
// switched just before the click was agreed to unseen.
test('an accept counts only for the marking it names', () => {
  const { room } = play(game.createGoRoomState('go_switch'), [
    place(2, 2, 'black'),
    place(6, 6, 'white'),
    [{ type: 'pass' }, 'black'],
    [{ type: 'pass' }, 'white'],
  ]);
  const seen = room.scoring!.dead;
  const switched = play(room, [
    [{ type: 'toggle-dead', point: at(6, 6) }, 'black'],
    [{ type: 'accept' }, 'black'],
  ]).room;
  assert.equal(game.canonicalGoRoomMove(switched, { type: 'accept', dead: seen }, 'white'), null);
  assert.equal(switched.status.type, 'playing');
  const now = [...switched.scoring!.dead].reverse();
  const agreed = game.canonicalGoRoomMove(switched, { type: 'accept', dead: now }, 'white');
  assert.ok(agreed && game.applyGoRoomMove(switched, agreed).status.type === 'finished');
  // An accept logged before markings were named still replays.
  const old = game.applyGoRoomMove(switched, { type: 'accept', by: 'white' });
  assert.equal(old.status.type, 'finished');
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
  assert.deepEqual(
    game.goRoomMoveFromMessage({ action: 'accept', dead: [3], by: 'white' } as never),
    { type: 'accept', dead: [3] },
  );
  // An accept that names no marking, or not a list of points, agrees to nothing.
  for (const dead of [undefined, 'D4', ['D4'], [1.5], Array(82).fill(0)])
    assert.equal(game.goRoomMoveFromMessage({ action: 'accept', dead }), null);
});

// A KataGo Level 7 versus Level 8 game (the rules page's sample, seed 1231)
// that ends with a Black group living by two eyes on the edge: E8-F8 and the
// edge point H9. KataGo's final read is White by about 51, all twelve
// Black stones outside that group dead. The proposal once marked all 28 Black
// stones dead (White by 88.5), because the playouts' eye test counted each
// off-board diagonal as an enemy one and so filled every edge and corner eye.
const EDGE_EYES_GAME =
  'F5 H9 D4 C6 D7 C4 A5 D5 C3 G1 B9 E4 D3 E5 H5 D6 F7 E3 A2 G2 G4 B4 G3 A3 F9 B3 F2 E2 H4 C7 ' +
  'D8 C8 J4 F1 C9 B8 G9 F6 B6 G6 A8 G7 G8 H3 H7 H6 H8 J6 E7 E6 C1 A7 D9 A9 G5 A8 J7 C2 H1 H2 ' +
  'E9 D2 J9 B2 J8 A1 pass pass';
const EDGE_EYES_LIVING_GROUP = 'D7 E7 F7 H7 J7 D8 G8 H8 J8 B9 C9 D9 E9 F9 G9 J9';
const EDGE_EYES_DEAD = 'C1 H1 F2 G3 G4 H4 J4 A5 F5 G5 H5 B6';

function edgeEyesFinal(): game.GoState {
  let state = game.createGoState({ size: 9, komi: 7.5 });
  for (const text of EDGE_EYES_GAME.split(' ')) {
    const move = game.parseGoMove(text, 9);
    assert.ok(move, text);
    const played = game.playGoMove(state, move);
    assert.ok(played.ok, text);
    state = played.state;
  }
  assert.equal(state.phase, 'scoring');
  return state;
}

const points = (names: string) =>
  names
    .split(' ')
    .map((name) => game.parseGoPoint(name, 9) as number)
    .sort((a, b) => a - b);

test('the proposal keeps a group with two edge eyes alive and kills the rest (#1231)', () => {
  const final = edgeEyesFinal();
  const living = points(EDGE_EYES_LIVING_GROUP);
  for (const id of ['go_a', 'go_b', 'go_c', 'go_d', 'go_e', 'go_f']) {
    const dead = game.proposeGoDeadStones(id, final);
    for (const point of living) assert.equal(dead.includes(point), false, `${id}: ${point}`);
    assert.deepEqual(dead, points(EDGE_EYES_DEAD), id);
    const scored = game.scoreGo(final, dead);
    assert.ok(scored.ok);
    assert.equal(scored.score.winner, 'white');
    assert.equal(scored.score.margin, 50.5);
  }
});

test('an engine read is stamped on the pass that ends play only when the board holds it', () => {
  const before = play(game.createGoRoomState('go_engine_dead'), [
    place(2, 2, 'black'),
    place(6, 6, 'white'),
    [{ type: 'pass' }, 'black'],
  ]).room;
  const ended = game.playGoMove(before.go, { type: 'pass' });
  assert.ok(ended.ok);
  const estimate = game.proposeGoDeadStones(before.id, ended.state);
  assert.ok(!estimate.includes(at(6, 6)), 'the estimate keeps G7 alive');
  const stamp = (read: readonly number[] | null) =>
    game.canonicalGoRoomMove(before, { type: 'pass' }, 'white', { engineDead: () => read });
  // A good read is stamped, deduplicated and sorted.
  assert.deepEqual(stamp([at(6, 6), at(2, 2), at(6, 6)]), {
    type: 'pass',
    dead: [at(2, 2), at(6, 6)],
  });
  assert.deepEqual(stamp([]), { type: 'pass', dead: [] });
  // Planted: each bad read names G7 too, so stamping it would show.
  for (const bad of [
    [at(6, 6), at(4, 4)], // a point with no stone
    [at(6, 6), 81], // off the board
    [at(6, 6), -1],
    [at(6, 6), 1.5],
    null,
  ]) {
    assert.deepEqual(stamp(bad), { type: 'pass', dead: estimate }, JSON.stringify(bad));
  }
  // A pass that does not end play never asks.
  let asked = 0;
  const opening = game.canonicalGoRoomMove(
    game.createGoRoomState('go_no_ask'),
    { type: 'pass' },
    'black',
    {
      engineDead: () => {
        asked += 1;
        return [];
      },
    },
  );
  assert.deepEqual(opening, { type: 'pass' });
  assert.equal(asked, 0);
});

test('a logged proposal that differs from the estimate replays to the logged list', () => {
  const { room, log } = play(game.createGoRoomState('go_replay_engine'), [
    place(2, 2, 'black'),
    place(6, 6, 'white'),
    [{ type: 'pass' }, 'black'],
  ]);
  const ended = game.canonicalGoRoomMove(room, { type: 'pass' }, 'white', {
    engineDead: () => [at(6, 6)],
  });
  assert.ok(ended);
  log.push(ended);
  const stored = JSON.parse(JSON.stringify(log)) as unknown[];
  let replayed = game.createGoRoomState('go_replay_engine');
  for (const move of stored) {
    assert.ok(game.isGoRoomMove(move));
    replayed = game.applyGoRoomMove(replayed, move);
  }
  assert.deepEqual(replayed.scoring?.dead, [at(6, 6)]);
  assert.notDeepEqual(game.proposeGoDeadStones(replayed.id, replayed.go), [at(6, 6)]);
});

test('a finished room writes its SGF result from the stored ending (#1231)', () => {
  const room = play(game.createGoRoomState('go_sgf_result'), [place(4, 4, 'black')]).room;
  const ended = (
    winner: game.GoColor | null,
    reason: 'score' | 'timeout' | 'resignation' | 'abandonment',
  ): Room => ({ ...room, status: { type: 'finished', winner, reason } });
  assert.equal(game.goRoomSgfResult(room), null, 'a game still in play has no result');
  assert.equal(game.goRoomSgfResult(ended('white', 'resignation')), 'W+R');
  assert.equal(game.goRoomSgfResult(ended('black', 'timeout')), 'B+T');
  assert.equal(game.goRoomSgfResult(ended('white', 'abandonment')), 'W+F');
  assert.equal(game.goRoomSgfResult(ended(null, 'timeout')), '0');
  // A scored ending reads the kernel's finalized result, never a recount: the
  // stored margin wins even over the board in front of it.
  const scored = game.scoreGo(room.go, []);
  assert.ok(scored.ok);
  const stored: game.GoScore = {
    ...scored.score,
    winner: 'black',
    margin: 12.5,
  };
  assert.equal(
    game.goRoomSgfResult({ ...ended('black', 'score'), go: { ...room.go, result: stored } }),
    'B+12.5',
  );
});

// Two walls: Black owns 44 points, White 37. Black's wall bends one point
// left on the fifth row so the counts land seven apart.
function jigoWalls(): [Move, game.GoColor][] {
  const moves: [Move, game.GoColor][] = [];
  for (let y = 0; y < 9; y += 1) {
    const bend = y === 4 ? 1 : 0;
    moves.push(place(4 - bend, y, 'black'), place(5 - bend, y, 'white'));
  }
  return moves;
}

test('a room at komi 7 ends a seven-point Black lead as a draw, and its SGF reads RE[0] KM[7] (#1231)', () => {
  const fresh = game.createGoRoomState('go_jigo');
  assert.equal(fresh.go.rules.komi, 7);
  const passed = play(fresh, [
    ...jigoWalls(),
    [{ type: 'pass' }, 'black'],
    [{ type: 'pass' }, 'white'],
  ]);
  assert.deepEqual(passed.room.scoring?.dead, [], 'both walls are alive');
  const finished = play(passed.room, [
    [{ type: 'accept' }, 'black'],
    [{ type: 'accept' }, 'white'],
  ]).room;
  assert.deepEqual(finished.status, { type: 'finished', winner: null, reason: 'score' });
  const result = finished.go.result;
  assert.ok(result);
  assert.deepEqual([result.black, result.white, result.komi, result.margin], [44, 37, 7, 0]);
  assert.equal(game.goRoomSgfResult(finished), '0');
  const sgf = game.goToSgf(finished.go, { result: game.goRoomSgfResult(finished) });
  assert.match(sgf, /KM\[7\]/);
  assert.match(sgf, /RE\[0\]/);
});

test('a room created without a setup replays at the old 7.5 komi; a new room records 7', () => {
  assert.deepEqual(game.goRoomSetup(), { komi: 7 });
  assert.equal(game.goRoomKomiFromSetup(game.goRoomSetup()), 7);
  assert.equal(game.goRoomKomiFromSetup(undefined), game.GO_ROOM_LEGACY_KOMI);
  assert.equal(game.GO_ROOM_LEGACY_KOMI, 7.5);
  for (const bad of [null, {}, { komi: '7' }, { komi: 7.3 }, { komi: Number.NaN }]) {
    assert.throws(() => game.goRoomKomiFromSetup(bad), /invalid room setup/);
  }
  // The same walls at the old komi are White's by half a point.
  const old = game.createGoRoomState('go_jigo_old', game.goRoomKomiFromSetup(undefined));
  const passed = play(old, [
    ...jigoWalls(),
    [{ type: 'pass' }, 'black'],
    [{ type: 'pass' }, 'white'],
  ]);
  const finished = play(passed.room, [
    [{ type: 'accept' }, 'black'],
    [{ type: 'accept' }, 'white'],
  ]).room;
  assert.deepEqual(finished.status, { type: 'finished', winner: 'white', reason: 'score' });
  assert.equal(game.goRoomSgfResult(finished), 'W+0.5');
  assert.match(game.goToSgf(finished.go), /KM\[7\.5\]/);
});
