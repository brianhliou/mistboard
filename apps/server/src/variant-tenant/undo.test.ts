/**
 * Undo against a bot (undo.ts): the player gets their turn back on the position
 * they had, the log keeps what was played under another type, and nothing sent
 * to a client says a move was ever taken back or what it showed.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import type { RoomTimeControl } from '@mistboard/game';
import { fortressXiangqiTenant } from '../fortress-xiangqi-tenant.js';
import { JIEQI_DEFAULT_ENGINE_ID } from '../jieqi-engine.js';
import { jieqiLiveCheckMarks, jieqiTenant } from '../jieqi-tenant.js';
import { XIANGQI_DEFAULT_ENGINE_ID } from '../xiangqi-engine-catalog.js';
import { xiangqiTenant } from '../xiangqi-tenant.js';
import { appendTenantEvent, undoTenantMove } from './events.js';
import { clearTenantRuntimeTimers } from './lifecycle.js';
import {
  createTenantClock,
  createTenantRuntimeRoomFromEvents,
  isTenantEventLog,
  replayTenantEvents,
  tenantLiveHistoryExtras,
  tenantSnapshotPayload,
} from './runtime.js';
import type { TenantGameStateLike, TenantRuntimeRoom, VariantTenant } from './tenant.js';
import { tenantUndoFor } from './undo.js';

process.env.MISTBOARD_JIEQI_ENABLED = 'true';
process.env.MISTBOARD_FORTRESS_XIANGQI_ENABLED = 'true';

const TC: RoomTimeControl = { initialMs: 600_000, incrementMs: 0 };

// biome-ignore lint/suspicious/noExplicitAny: one harness over tenants of different shapes.
type AnyTenant = VariantTenant<any, any, any, any, any, any>;
// biome-ignore lint/suspicious/noExplicitAny: as above.
type AnyRoom = TenantRuntimeRoom<any, any, any, any, any>;

function roomFor(
  tenant: AnyTenant,
  opts: { black?: string; rated?: boolean; id?: string } = {},
): AnyRoom {
  const roomId = opts.id ?? 'undo-room';
  const setup = tenant.rules.createSetup?.();
  const made = createTenantRuntimeRoomFromEvents(tenant, [
    {
      type: 'room-created',
      at: 1_000,
      roomId,
      gameSpecId: tenant.gameSpecId,
      timeControl: TC,
      ...(opts.rated ? { rated: true } : {}),
      ...(setup === undefined ? {} : { setup }),
    },
    { type: 'seat-assigned', at: 2_000, roomId, clientId: 'person', seat: 'red' },
    { type: 'seat-assigned', at: 3_000, roomId, clientId: opts.black ?? 'other', seat: 'black' },
    {
      type: 'clock-started',
      at: 3_000,
      roomId,
      clock: createTenantClock(tenant, TC.initialMs, TC.incrementMs),
    },
  ]);
  assert.ok(made.ok);
  return made.room as AnyRoom;
}

const memory = { scheduleEngineMove: () => {} } as never;

/** Plays the first legal move, or the first that satisfies `want`. */
async function play(
  tenant: AnyTenant,
  room: AnyRoom,
  at: number,
  want: (move: { from: string; to: string }) => boolean = () => true,
): Promise<void> {
  const state = room.projection.state as TenantGameStateLike<string>;
  assert.equal(state.status.type, 'playing');
  const color = (state.status as { turn: string }).turn;
  const view = tenant.visibility.viewForClient(
    room.projection.state,
    { id: 'x', seat: color, solo: false },
    room.events,
  ) as { legalMoves: { from: string; to: string }[] };
  const move = view.legalMoves.find(want);
  assert.ok(move, 'a legal move to play');
  const seq = await appendTenantEvent(
    tenant,
    room,
    { type: 'move-played', at, roomId: room.id, color, move } as never,
    memory,
  );
  assert.ok(seq > 0);
}

const played = (room: AnyRoom) => room.events.filter(({ type }) => type === 'move-played').length;
const seen = (tenant: AnyTenant, room: AnyRoom, seat: string) => ({
  ...tenantSnapshotPayload(tenant, room, { id: seat, seat, solo: false } as never),
  ...tenantLiveHistoryExtras(tenant, room, { id: seat, seat, solo: false } as never),
  serverAt: 0,
  clock: undefined,
  // The ids of what may be done now, not what has been.
  canUndo: undefined,
  usedUndo: undefined,
  abortDeadline: undefined,
});

for (const [name, tenant, engine] of [
  ['xiangqi', xiangqiTenant as AnyTenant, XIANGQI_DEFAULT_ENGINE_ID],
  ['jieqi', jieqiTenant as AnyTenant, JIEQI_DEFAULT_ENGINE_ID],
] as const) {
  test(`${name}: undo gives back the turn, the position and the clock`, async (t) => {
    const room = roomFor(tenant, { black: engine });
    t.after(() => clearTenantRuntimeTimers(room));
    await play(tenant, room, 4_000);
    await play(tenant, room, 5_000);
    await play(tenant, room, 9_000);
    await play(tenant, room, 12_000);
    const before = structuredClone(room.projection.state);
    const clockBefore = structuredClone(room.projection.clock)!;
    const views = ['red', 'black', 'spectator'].map((seat) => seen(tenant, room, seat));
    const marks = tenant === jieqiTenant ? [...jieqiLiveCheckMarks(room as never)] : null;

    await play(tenant, room, 30_000, ({ from }) => from !== 'e1');
    await play(tenant, room, 45_000);
    if (marks) assert.equal(jieqiLiveCheckMarks(room as never).length, 6);
    assert.deepEqual(tenantUndoFor(tenant, room, 'red')?.seqs, [8, 9]);
    const now = Date.now();
    assert.equal(await undoTenantMove(tenant, room, 'red', memory), true);

    assert.deepEqual(room.projection.state, before);
    assert.equal(played(room), 4);
    const clock = room.projection.clock!;
    assert.deepEqual(clock.remainingMs, clockBefore.remainingMs, 'time comes back too');
    assert.equal(clock.activeColor, 'red');
    assert.ok(clock.runningSince! >= now, 'and runs from the undo');

    // What was played is still there, in place, under its own type.
    assert.deepEqual(
      room.events.slice(-3).map(({ type }) => type),
      ['move-undone', 'move-undone', 'position-restored'],
    );
    assert.ok(isTenantEventLog(tenant, structuredClone(room.events), room.id));
    assert.deepEqual(replayTenantEvents(tenant, room.events), room.projection);

    // Every client is served exactly what it was served before the moves.
    assert.deepEqual(
      ['red', 'black', 'spectator'].map((seat) => seen(tenant, room, seat)),
      views,
    );
    if (marks) assert.deepEqual(jieqiLiveCheckMarks(room as never), marks);

    // The game goes on from there, and can be taken back again.
    await play(tenant, room, Date.now());
    await play(tenant, room, Date.now());
    assert.equal(played(room), 6);
    assert.deepEqual(replayTenantEvents(tenant, room.events), room.projection);
    assert.equal(await undoTenantMove(tenant, room, 'red', memory), true);
    assert.deepEqual(room.projection.state, before);
  });

  test(`${name}: undo is only for the person on move in an unrated bot game`, async (t) => {
    const room = roomFor(tenant, { black: engine });
    t.after(() => clearTenantRuntimeTimers(room));
    assert.equal(tenantUndoFor(tenant, room, 'red'), null, 'nothing played yet');
    await play(tenant, room, 4_000);
    assert.equal(tenantUndoFor(tenant, room, 'red'), null, "the bot's turn");
    assert.equal(tenantUndoFor(tenant, room, 'black'), null, 'the bot itself');
    await play(tenant, room, 5_000);
    assert.ok(tenantUndoFor(tenant, room, 'red'));
    room.projection = { ...room.projection, paused: { at: 6_000, activeColor: 'red' } };
    assert.equal(tenantUndoFor(tenant, room, 'red'), null, 'paused');
    const { paused: _paused, ...running } = room.projection;
    room.projection = running;
    await appendTenantEvent(
      tenant,
      room,
      { type: 'seat-resigned', at: 7_000, roomId: room.id, color: 'red' },
      memory,
    );
    assert.equal(tenantUndoFor(tenant, room, 'red'), null, 'over');
    assert.equal(await undoTenantMove(tenant, room, 'red', memory), false);

    for (const opts of [{}, { rated: true }]) {
      const people = roomFor(tenant, opts);
      t.after(() => clearTenantRuntimeTimers(people));
      await play(tenant, people, 4_000);
      await play(tenant, people, 5_000);
      assert.equal(tenantUndoFor(tenant, people, 'red'), null, 'two people');
    }
  });
}

test('jieqi: no payload tells what a taken-back flip showed', async (t) => {
  const tenant = jieqiTenant as AnyTenant;
  const room = roomFor(tenant, { black: JIEQI_DEFAULT_ENGINE_ID });
  t.after(() => clearTenantRuntimeTimers(room));
  await play(tenant, room, 4_000, ({ from }) => from === 'a4');
  await play(tenant, room, 5_000);
  const flipped = (room.projection.state as { board: Record<string, unknown> }).board;
  assert.ok(flipped, 'the board has the flipped piece');
  await undoTenantMove(tenant, room, 'red', memory);
  for (const seat of ['red', 'black', 'spectator']) {
    const wire = JSON.stringify({
      ...tenantSnapshotPayload(tenant, room, { id: seat, seat, solo: false } as never),
      ...tenantLiveHistoryExtras(tenant, room, { id: seat, seat, solo: false } as never),
    });
    assert.doesNotMatch(wire, /undone|restored|"setup"|move-played/, seat);
    const fresh = roomFor(tenant, { black: JIEQI_DEFAULT_ENGINE_ID });
    const view = (r: AnyRoom) =>
      tenant.visibility.viewForClient(
        r.projection.state,
        { id: seat, seat, solo: false } as never,
        r.events,
      ) as { board: unknown };
    // Two different deals look the same before a move, and so does this one.
    assert.deepEqual(view(room).board, view(fresh).board, seat);
  }
});

test('undo: two at once take back one move each, and a crossing move is safe', async (t) => {
  const tenant = xiangqiTenant as AnyTenant;
  const room = roomFor(tenant, { black: XIANGQI_DEFAULT_ENGINE_ID });
  t.after(() => clearTenantRuntimeTimers(room));
  for (const at of [4_000, 5_000, 6_000, 7_000]) await play(tenant, room, at);
  const both = await Promise.all([
    undoTenantMove(tenant, room, 'red', memory),
    undoTenantMove(tenant, room, 'red', memory),
    undoTenantMove(tenant, room, 'red', memory),
  ]);
  assert.deepEqual(both, [true, true, false]);
  assert.equal(played(room), 0);
  assert.equal(room.projection.state.moveNumber, 0 + roomFor(tenant).projection.state.moveNumber);
});

test('undo drops the bot decisions of the moves it takes back', async (t) => {
  const tenant = xiangqiTenant as AnyTenant;
  const room = roomFor(tenant, { black: XIANGQI_DEFAULT_ENGINE_ID });
  t.after(() => clearTenantRuntimeTimers(room));
  for (const at of [4_000, 5_000, 6_000, 7_000]) await play(tenant, room, at);
  const decision = (ply: number) => ({ gameId: room.id, ply, payload: { ply } }) as never;
  room.pendingDebugArtifacts = [decision(1), decision(3)];
  await undoTenantMove(tenant, room, 'red', memory);
  assert.deepEqual(
    room.pendingDebugArtifacts?.map(({ ply }) => ply),
    [1],
  );
});

test('a game without undo refuses it, and refuses a log that claims one', () => {
  const tenant = fortressXiangqiTenant as AnyTenant;
  assert.equal(tenant.rules.undoAgainstBot, undefined);
  const room = roomFor(tenant);
  const restored = {
    type: 'position-restored',
    at: 4_000,
    roomId: room.id,
    color: 'red',
    plies: 2,
  };
  assert.equal(isTenantEventLog(tenant, [...room.events, restored], room.id), false);
});
