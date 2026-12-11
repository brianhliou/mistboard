import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyGoRoomMove,
  canonicalGoRoomMove,
  createGoRoomState,
  type GoColor,
  type GoRoomMove,
  type GoRoomState,
  goBotDisplayName,
  goBotEngineId,
  goBotLevelForEngineId,
} from '@mistboard/game';
import { goEveAdapter, goEveLegalMoves, goRoomMoveToUci } from './go-eve-adapter.js';
import { type GoEvent, goTenant } from './go-tenant.js';
import { goBotFallbackMove, goBotScoringMove } from './server-go-bots.js';
import {
  appendTenantRuntimeEvent,
  createTenantRuntimeRoom,
  tenantClockExpiryEventFor,
} from './variant-tenant/runtime.js';

const at = (x: number, y: number) => y * 9 + x;

function play(room: GoRoomState, moves: readonly [GoRoomMove, GoColor][]): GoRoomState {
  let state = room;
  for (const [move, seat] of moves) {
    const canonical = canonicalGoRoomMove(state, move, seat);
    assert.ok(canonical, `refused ${JSON.stringify(move)} for ${seat}`);
    state = applyGoRoomMove(state, canonical);
  }
  return state;
}

const place = (x: number, y: number, seat: GoColor): [GoRoomMove, GoColor] => [
  { type: 'place', point: at(x, y) },
  seat,
];

test('the bot has one name on every seat: Go Bot Level N, as the web menu shows it', () => {
  // Planted: the server once said "Go Bot Level 3" and the web "Go bot Level 3".
  assert.equal(goTenant.engine?.displayName('go-bot-level-3'), 'Go Bot Level 3');
  assert.equal(goTenant.engine?.displayName('go-bot-level-8'), goBotDisplayName(8));
  assert.throws(() => goTenant.engine?.displayName('go-bot-level-9'));
});

test('bot ids are exactly go-bot-level-1 to 8', () => {
  assert.equal(goBotEngineId(3), 'go-bot-level-3');
  assert.equal(goBotLevelForEngineId('go-bot-level-8'), 8);
  for (const id of [
    'go-bot-level-0',
    'go-bot-level-9',
    'go-bot-level-03',
    'gomoku-bot-1',
    undefined,
  ])
    assert.equal(goBotLevelForEngineId(id), null, String(id));
  assert.deepEqual(goEveAdapter.tierFor('go-bot-level-2'), {
    id: 'go-bot-level-2',
    movetimeMs: 2000,
  });
  assert.equal(goEveAdapter.tierFor('go-bot-level-9'), null);
});

test('a refused stone names its point and reason: ko and suicide', () => {
  const ko = play(createGoRoomState('go_ko'), [
    place(2, 3, 'black'),
    place(3, 3, 'white'),
    place(1, 4, 'black'),
    place(4, 4, 'white'),
    place(2, 5, 'black'),
    place(3, 5, 'white'),
    place(3, 4, 'black'),
    place(2, 4, 'white'),
  ]);
  const retake: GoRoomMove = { type: 'place', point: at(3, 4) };
  assert.equal(goTenant.rules.isLegalMove(ko, retake), false);
  assert.deepEqual(goTenant.wire?.rejectionFor?.(ko, retake, 'black'), {
    type: 'go-forbidden',
    point: 'D5',
    reason: 'ko',
  });

  const corner = play(createGoRoomState('go_suicide'), [
    place(8, 8, 'black'),
    place(1, 0, 'white'),
    place(8, 7, 'black'),
    place(0, 1, 'white'),
  ]);
  const suicide: GoRoomMove = { type: 'place', point: at(0, 0) };
  assert.deepEqual(goTenant.wire?.rejectionFor?.(corner, suicide, 'black'), {
    type: 'go-forbidden',
    point: 'A1',
    reason: 'suicide',
  });
});

test('the bot accepts its own count and resumes when its live stones are marked dead', () => {
  const scoring = play(createGoRoomState('go_score'), [
    place(2, 2, 'black'),
    place(6, 6, 'white'),
    [{ type: 'pass' }, 'black'],
    [{ type: 'pass' }, 'white'],
  ]);
  assert.equal(scoring.go.phase, 'scoring');
  const table = scoring.scoring!.dead;
  assert.deepEqual(goBotScoringMove(scoring, 'white'), {
    type: 'accept',
    by: 'white',
    dead: table,
  });
  assert.deepEqual(goEveLegalMoves(scoring), [{ type: 'accept', by: 'black' }]);

  const marked = applyGoRoomMove(scoring, { type: 'toggle-dead', point: at(6, 6), by: 'black' });
  assert.notEqual(marked, scoring);
  assert.deepEqual(goBotScoringMove(marked, 'white'), { type: 'resume', by: 'white' });
  // Marking the opponent's stone dead favours the bot, so it agrees.
  const generous = applyGoRoomMove(scoring, { type: 'toggle-dead', point: at(2, 2), by: 'black' });
  assert.deepEqual(goBotScoringMove(generous, 'white'), {
    type: 'accept',
    by: 'white',
    dead: generous.scoring!.dead,
  });

  // Disputed once, the next two passes end the game on the server's count, so
  // nobody can mark and resume against the bot for ever.
  const ended = play(marked, [
    [{ type: 'resume' }, 'white'],
    [{ type: 'pass' }, 'black'],
    [{ type: 'pass' }, 'white'],
  ]);
  assert.equal(ended.status.type, 'finished');
  assert.deepEqual(ended.go.result?.dead, table);
  assert.equal(goBotScoringMove(ended, 'white'), null);
});

// Planted: 50 rounds of marking and unmarking on 1+5 took both clocks from
// about 1:10 to 4:30, and a resume left whatever the marking had used up.
test('marking earns no time, and a resume gives back the clocks play stopped with', () => {
  for (const [name, timeControl] of [
    ['live', { initialMs: 60_000, incrementMs: 5_000 }],
    ['days', { initialMs: 259_200_000, incrementMs: 0, daysPerMove: 3 }],
  ] as const) {
    const roomId = `go_tenant_farm_${name}`;
    const created = createTenantRuntimeRoom(goTenant, roomId, { now: 1_000, timeControl });
    assert.ok(created.ok);
    const live = created.room;
    for (const seat of goTenant.colors)
      appendTenantRuntimeEvent(goTenant, live, {
        type: 'seat-assigned',
        at: 1_100,
        roomId,
        seat,
        clientId: `client-${seat}`,
      });
    let time = 2_000;
    const send = (move: GoRoomMove, color: GoColor) => {
      time += 1_000;
      const canonical = canonicalGoRoomMove(live.projection.state, move, color);
      assert.ok(canonical, `refused ${JSON.stringify(move)} for ${color}`);
      appendTenantRuntimeEvent(goTenant, live, {
        type: 'move-played',
        at: time,
        roomId,
        color,
        move: canonical,
      });
      return live.projection.clock!;
    };
    send(place(2, 2, 'black')[0], 'black');
    send(place(6, 6, 'white')[0], 'white');
    send({ type: 'pass' }, 'black');
    const stopped = send({ type: 'pass' }, 'white').remainingMs;
    let last = stopped;
    for (let i = 0; i < 10; i += 1)
      for (const seat of ['black', 'white'] as const) {
        const now = send({ type: 'toggle-dead', point: at(6, 6) }, seat).remainingMs;
        assert.equal(now[seat], last[seat] - 1_000, `${name}: ${seat} pays for the answer`);
        last = now;
      }
    const resumed = send({ type: 'resume' }, 'black');
    assert.deepEqual(resumed.remainingMs, stopped, name);
    assert.equal('heldMs' in resumed, false);
    // Play earns time again.
    const moved = send({ type: 'pass' }, 'black').remainingMs.black;
    assert.equal(moved, name === 'days' ? 259_200_000 : stopped.black - 1_000 + 5_000, name);
  }
});

// Planted: no clock ran in scoring, so a losing player could leave the panel
// open and the game never ended.
test('a live clock runs in scoring and running out ends the game on the first marking', () => {
  const roomId = 'go_tenant_stall';
  const created = createTenantRuntimeRoom(goTenant, roomId, {
    now: 1_000,
    timeControl: { initialMs: 60_000, incrementMs: 0 },
  });
  assert.ok(created.ok);
  const live = created.room;
  for (const seat of goTenant.colors)
    appendTenantRuntimeEvent(goTenant, live, {
      type: 'seat-assigned',
      at: 1_100,
      roomId,
      seat,
      clientId: `client-${seat}`,
    });
  const send = (move: GoRoomMove, color: GoColor, time: number) => {
    const canonical = canonicalGoRoomMove(live.projection.state, move, color);
    assert.ok(canonical, `refused ${JSON.stringify(move)} for ${color}`);
    appendTenantRuntimeEvent(goTenant, live, {
      type: 'move-played',
      at: time,
      roomId,
      color,
      move: canonical,
    });
  };
  send({ type: 'place', point: at(2, 2) }, 'black', 2_000);
  send({ type: 'place', point: at(6, 6) }, 'white', 3_000);
  send({ type: 'pass' }, 'black', 4_000);
  send({ type: 'pass' }, 'white', 5_000);
  const proposal = live.projection.state.scoring!.dead;
  assert.equal(live.projection.clock?.activeColor, 'black');
  // Black marks White's living stone dead; now White owes the answer.
  send({ type: 'toggle-dead', point: at(6, 6) }, 'black', 6_000);
  const clock = live.projection.clock!;
  assert.equal(clock.activeColor, 'white');
  const expiry = (time: number) =>
    tenantClockExpiryEventFor(goTenant, live.projection, {
      type: 'clock-expired',
      at: time,
      roomId,
      color: 'white',
      clock,
    });
  assert.equal(expiry(6_000 + clock.remainingMs.white - 1), null);
  const event = expiry(6_000 + clock.remainingMs.white);
  assert.ok(event?.type === 'move-played' && event.move.type === 'settle');
  appendTenantRuntimeEvent(goTenant, live, event);
  const { status, go } = live.projection.state;
  assert.ok(status.type === 'finished' && status.reason === 'score');
  assert.deepEqual(go.result?.dead, proposal);
});

// Scoring actions (accept, toggle-dead, resume) are logged as move-played
// events but are not plies. Counting them pushed the stones and passes after a
// resumed scoring past the board's ply count, so the move list dropped them
// and showed an empty row in their place.
test('wire plies count stones and passes only, so a resumed scoring keeps the move list whole', () => {
  const moves: [GoRoomMove, GoColor][] = [
    place(2, 2, 'black'),
    place(6, 6, 'white'),
    [{ type: 'pass' }, 'black'],
    [{ type: 'pass' }, 'white'],
    [{ type: 'accept' }, 'white'],
    [{ type: 'resume' }, 'black'],
    place(4, 4, 'black'),
    [{ type: 'pass' }, 'white'],
    [{ type: 'pass' }, 'black'],
  ];
  let state = createGoRoomState('go_plies');
  const events: GoEvent[] = [];
  for (const [move, seat] of moves) {
    const canonical = canonicalGoRoomMove(state, move, seat);
    assert.ok(canonical, `refused ${JSON.stringify(move)} for ${seat}`);
    state = applyGoRoomMove(state, canonical);
    events.push({
      type: 'move-played',
      at: events.length,
      roomId: 'go_plies',
      color: seat,
      move: canonical,
    });
  }
  // The runtime hands each event its count of move-played events so far
  // (tenantPlyAtEventIndex), on the live and the snapshot path alike.
  const wire = events.map((event, index) =>
    goTenant.visibility.clientEventFor(event, 'black', index + 1, events),
  );
  const plies = wire.flatMap((event) =>
    event?.type === 'move-played' && (event.move.type === 'place' || event.move.type === 'pass')
      ? [event.ply]
      : [],
  );
  assert.equal(state.go.moves.length, 7);
  assert.deepEqual(plies, [1, 2, 3, 4, 5, 6, 7]);
});

test('the synchronous fallback plays a legal move for the seat to move only', () => {
  const room = play(createGoRoomState('go_fallback'), [place(4, 4, 'black')]);
  assert.equal(goBotFallbackMove(room, 'black'), null);
  const move = goBotFallbackMove(room, 'white');
  assert.ok(move);
  assert.equal(goTenant.rules.isLegalMove(room, move), true);
  assert.match(goRoomMoveToUci(move), /^([A-HJ][1-9]|pass)$/i);
});

test('a tie at komi 7 is stored as a draw on points (#1231)', () => {
  const roomId = 'go_tenant_jigo';
  const created = createTenantRuntimeRoom(goTenant, roomId, {
    now: 1_000,
    timeControl: { initialMs: 600_000, incrementMs: 5_000 },
  });
  assert.ok(created.ok);
  const live = created.room;
  for (const seat of goTenant.colors)
    appendTenantRuntimeEvent(goTenant, live, {
      type: 'seat-assigned',
      at: 1_100,
      roomId,
      seat,
      clientId: `${seat}-player`,
    });
  // Black's wall bends one point left on row 5: Black 44, White 37 + 7 = 44.
  const steps: [GoRoomMove, GoColor][] = [
    ...Array.from({ length: 9 }, (_, y) => {
      const bend = y === 4 ? 1 : 0;
      return [place(4 - bend, y, 'black'), place(5 - bend, y, 'white')];
    }).flat(),
    [{ type: 'pass' }, 'black'],
    [{ type: 'pass' }, 'white'],
    [{ type: 'accept' }, 'black'],
    [{ type: 'accept' }, 'white'],
  ];
  let at_ = 2_000;
  let state = live.projection.state as GoRoomState;
  for (const [move, color] of steps) {
    const canonical = canonicalGoRoomMove(state, move, color);
    assert.ok(canonical, JSON.stringify(move));
    at_ += 1_000;
    assert.notEqual(
      appendTenantRuntimeEvent(goTenant, live, {
        type: 'move-played',
        at: at_,
        roomId,
        color,
        move: canonical,
      }),
      -1,
    );
    state = live.projection.state as GoRoomState;
  }
  assert.deepEqual(state.status, { type: 'finished', winner: null, reason: 'score' });
  assert.equal(state.go.rules.komi, 7);
  const summary = goTenant.persistence.buildGameSummary!(live);
  assert.equal(summary.result, 'draw');
  assert.equal(summary.termination, goTenant.persistence.termination('score'));
});
