// Go 9x9 between two people (#1231): an admin room shared by its invite link,
// played over the real Go WebSocket runtime with two seated sockets. The
// server owns scoring: after the first pass it reads the position a pass back
// would close (KataGo, here a test double speaking GTP), the pass that ends
// play stamps that read, each seat accepts, and the room finishes on the
// score. Resume hands the move to the passer's opponent and drops the
// proposal. Every step is an event, so a room rebuilt from the log matches.
//
// Planted failures: the double marks a stone the estimate keeps alive, so a
// stamp that skipped the engine read fails (a); a turn after resume that went
// to the last passer, or a proposal that survived it, fails (b); a non-admin
// reaching the room's socket fails (c).
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { IncomingMessage } from 'node:http';
import test, { type TestContext } from 'node:test';
import {
  formatGoPoint,
  GO_ROOM_SIZE,
  type GoColor,
  type GoRoomState,
  playGoMove,
  proposeGoDeadStones,
} from '@mistboard/game';
import type { WebSocket } from 'ws';
import { forgetGoDeadRead } from './go-dead-stones.js';
import { GoKatagoProvider, type GtpSpawner } from './go-katago-engine.js';
import { createGoRoom, goRooms } from './go-registration.js';
import { goTenant } from './go-tenant.js';
import type { UserAccount } from './persistence.js';
import { scheduleGoBotMove } from './server-go-bots.js';
import { resolveWebSocketLiveRuntime } from './server-ws-connection.js';
import './variant-tenant/register-tenants.js';
import { registeredVariantTenants } from './variant-tenant/registry.js';
import { createTenantRuntimeRoomFromEvents, replayTenantEvents } from './variant-tenant/runtime.js';
import { mintTenantSeatToken } from './variant-tenant/seat-session.js';
import { clearTenantRuntimeTimers, createTenantWsRuntime } from './variant-tenant/ws.js';

const RULES_OK =
  '{"friendlyPassOk":true,"hasButton":false,"ko":"POSITIONAL","scoring":"AREA","suicide":false,"tax":"NONE","whiteHandicapBonus":"N"}';
const at = (x: number, y: number) => y * 9 + x;
const C3 = at(2, 2);
const G7 = at(6, 6);
const BLITZ = { initialMs: 300_000, incrementMs: 5_000 };

function account(id: string, accountRole: UserAccount['accountRole']): UserAccount {
  return { id, handle: id, displayName: id, accountRole, playDisabledAt: null } as UserAccount;
}
const ADMIN_A = account('admin-a', 'admin');
const ADMIN_B = account('admin-b', 'admin');
const PLAYER = account('player-1', 'player');

/** A GTP child that marks `dead` on every `final_status_list dead`. */
function fakeKatago(dead: string) {
  let reads = 0;
  const spawner: GtpSpawner = (_net, handlers) => {
    let alive = true;
    const emit = (text: string) =>
      setImmediate(() => {
        if (alive) handlers.onData(text);
      });
    return {
      write(text) {
        for (const command of text.split('\n').filter(Boolean)) {
          if (!alive) return;
          if (command === 'kata-get-rules') emit(`= ${RULES_OK}\n\n`);
          else if (command === 'final_status_list dead') {
            reads += 1;
            emit(`= ${dead}\n\n`);
          } else emit('= \n\n');
        }
      },
      kill() {
        alive = false;
        setImmediate(() => handlers.onExit('killed'));
      },
      setActive() {},
    };
  };
  return {
    provider: new GoKatagoProvider(new Set(['small', 'large']), spawner),
    get reads() {
      return reads;
    },
  };
}

class Socket extends EventEmitter {
  sent: Record<string, unknown>[] = [];
  closed?: { code?: number; reason?: string };
  send(payload: string) {
    this.sent.push(JSON.parse(payload));
  }
  close(code?: number, reason?: string) {
    this.closed = { code, reason };
  }
}

type Live = NonNullable<ReturnType<typeof goRooms.get>>;

/** A room between two admins on the Go WebSocket runtime, with the engine
 * double injected where the registration's runtime would use the real one. */
async function table(t: TestContext, provider: GoKatagoProvider | null) {
  const created = await createGoRoom(BLITZ, 'black');
  assert.ok(created.ok, JSON.stringify(created));
  const live = created.room as Live;
  let read: Promise<void> | null = null;
  const ws = createTenantWsRuntime(goTenant, {
    scheduleEngineMove: (ctx, room) => {
      read = scheduleGoBotMove(ctx, room, { provider }) ?? read;
    },
  });
  t.after(() => {
    clearTenantRuntimeTimers(live as never);
    goRooms.delete(live.id);
    forgetGoDeadRead(live.id);
    provider?.close();
  });
  const ctx = { wsMessageLimit: 100, wsMessageWindowMs: 1_000 };
  const seat = async (color: GoColor, user: UserAccount) => {
    const { rawToken } = mintTenantSeatToken(live, color, {
      userId: null,
      userHandle: user.handle,
      userDisplayName: user.displayName,
    });
    const socket = new Socket();
    await ws.handleConnection(
      ctx,
      socket as unknown as WebSocket,
      {
        url: `/?client=${user.id}`,
        headers: { host: 'localhost', 'sec-websocket-protocol': `mistboard-seat.${rawToken}` },
      } as IncomingMessage,
      live as never,
    );
    assert.equal(socket.sent[0]?.seat, color, JSON.stringify(socket.sent[0]));
    return socket;
  };
  const black = await seat('black', ADMIN_A);
  const white = await seat('white', ADMIN_B);
  const send = async (socket: Socket, message: Record<string, unknown>) => {
    socket.emit('message', JSON.stringify({ type: 'move', ...message }));
    await live.pendingWrites;
  };
  return {
    live,
    black,
    white,
    send,
    place: (socket: Socket, point: number) =>
      send(socket, { to: formatGoPoint(point, GO_ROOM_SIZE) }),
    /** The engine read the last scheduler call started, if any. */
    takeRead: () => {
      const pending = read;
      read = null;
      return pending;
    },
    state: (): GoRoomState => live.projection.state,
  };
}

/** The estimate for the position two passes from `state` end in. */
function estimateAfterPasses(state: GoRoomState): number[] {
  let go = state.go;
  while (go.phase === 'play') {
    const played = playGoMove(go, { type: 'pass' });
    assert.ok(played.ok);
    go = played.state;
  }
  return proposeGoDeadStones(state.id, go);
}

function assertReplays(live: Live) {
  assert.deepEqual(replayTenantEvents(goTenant, live.events).state, live.projection.state);
  const rebuilt = createTenantRuntimeRoomFromEvents(
    goTenant,
    JSON.parse(JSON.stringify(live.events)),
  );
  assert.ok(rebuilt.ok);
  assert.deepEqual(rebuilt.room.projection.state, live.projection.state);
}

test('(a) two passes stamp the engine read; both accept and the game ends on the score', async (t) => {
  const fake = fakeKatago('G7');
  const room = await table(t, fake.provider);
  await room.place(room.black, C3);
  await room.place(room.white, G7);
  assert.equal(room.takeRead(), null, 'no read before a pass');
  const estimate = estimateAfterPasses(room.state());
  assert.ok(!estimate.includes(G7), 'planted: the estimate keeps G7 alive');

  await room.send(room.black, { action: 'pass' });
  const read = room.takeRead();
  assert.ok(read, 'the first pass starts the pass-back read');
  await read;
  // One read is two engine calls (both nets must agree), all before the pass back.
  const reads = fake.reads;
  assert.ok(reads > 0);

  await room.send(room.white, { action: 'pass' });
  const state = room.state();
  assert.equal(state.go.phase, 'scoring');
  assert.equal(state.status.type, 'playing', 'scoring is not the end');
  assert.deepEqual(state.scoring, {
    dead: [G7],
    accepted: { black: false, white: false },
    proposal: [G7],
  });
  const ending = room.live.events.at(-1);
  assert.ok(ending?.type === 'move-played');
  assert.deepEqual(ending.move, { type: 'pass', dead: [G7] }, 'the proposal is in the log');
  // The pass back waited on nothing, and nothing reads again in scoring.
  assert.equal(room.takeRead(), null);
  assert.equal(fake.reads, reads);

  // Both seats see the marks and the score.
  for (const socket of [room.black, room.white]) {
    const view = socket.sent.at(-1)?.state as
      | { scoring?: { dead: number[] }; score?: unknown }
      | undefined;
    assert.ok(view, JSON.stringify(socket.sent.at(-1)));
    assert.deepEqual(view.scoring?.dead, [G7]);
    assert.ok(view.score, 'the score is shown');
  }

  await room.send(room.black, { action: 'accept', dead: [G7] });
  assert.equal(room.state().status.type, 'playing', 'one acceptance is not enough');
  assert.deepEqual(room.state().scoring?.accepted, { black: true, white: false });
  // Planted: Black switches the marking just before White's click lands. White
  // agreed to [G7], so nothing is agreed; nor does an accept naming nothing count.
  await room.send(room.black, { action: 'toggle-dead', to: 'C3' });
  await room.send(room.black, { action: 'accept', dead: room.state().scoring!.dead });
  const switched = room.state();
  await room.send(room.white, { action: 'accept', dead: [G7] });
  await room.send(room.white, { action: 'accept' });
  assert.equal(room.state(), switched);
  // White unmarks it, and both agree to the marking they see.
  await room.send(room.white, { action: 'toggle-dead', to: 'C3' });
  await room.send(room.black, { action: 'accept', dead: [G7] });
  await room.send(room.white, { action: 'accept', dead: [G7] });
  assert.deepEqual(room.state().status, { type: 'finished', winner: 'black', reason: 'score' });
  assertReplays(room.live);
});

test('(b) resume discards the proposal and hands the move to the last passer’s opponent', async (t) => {
  const room = await table(t, null);
  await room.place(room.black, C3);
  await room.place(room.white, G7);
  await room.place(room.black, at(4, 4));
  // White passes first, then black passes back: black passed last.
  await room.send(room.white, { action: 'pass' });
  await room.send(room.black, { action: 'pass' });
  assert.equal(room.state().go.phase, 'scoring');
  assert.ok(room.state().scoring);
  // With no engine the estimate is stamped, so a server with no binary still scores.
  const beforePassBack = replayTenantEvents(goTenant, room.live.events.slice(0, -1)).state;
  assert.deepEqual(room.state().scoring?.dead, estimateAfterPasses(beforePassBack));

  // White rejects the proposal by resuming.
  await room.send(room.white, { action: 'resume' });
  const resumed = room.state();
  assert.equal(resumed.go.phase, 'play');
  assert.equal(resumed.scoring, null, 'the proposal is gone');
  assert.deepEqual(resumed.status, { type: 'playing', turn: 'white' }, 'black passed last');
  assert.equal(resumed.go.consecutivePasses, 0);

  // Black may not move out of turn; white may.
  await room.place(room.black, at(0, 8));
  assert.equal(room.state(), resumed);
  await room.place(room.white, at(0, 8));
  assert.equal(room.state().go.board[at(0, 8)], 'white');

  // An accept after resume belongs to no proposal and is refused.
  const before = room.state();
  await room.send(room.black, { action: 'accept', dead: [] });
  assert.equal(room.state(), before);

  // Play resumed once, so the next two passes end the game.
  await room.send(room.black, { action: 'pass' });
  await room.send(room.white, { action: 'pass' });
  const ended = room.state();
  assert.ok(ended.status.type === 'finished' && ended.status.reason === 'score');
  assertReplays(room.live);
});

test('(c) a live room between people refuses a non-admin and a guest socket', async (t) => {
  const reg = registeredVariantTenants().find((entry) => entry.gameSpecId === goTenant.gameSpecId);
  assert.ok(reg);
  const created = await createGoRoom(BLITZ, 'random');
  assert.ok(created.ok);
  t.after(() => {
    clearTenantRuntimeTimers(created.room as never);
    goRooms.delete(created.room.id);
  });
  const before = process.env.MISTBOARD_GO_ENABLED;
  delete process.env.MISTBOARD_GO_ENABLED;
  try {
    const refused = { kind: 'variant-tenant-unavailable', reason: 'game spec disabled' };
    for (const user of [null, PLAYER]) {
      assert.deepEqual(
        await resolveWebSocketLiveRuntime([reg], created.room.id, async () => user),
        refused,
        `${user?.accountRole ?? 'guest'} must not take a seat`,
      );
    }
    const admitted = await resolveWebSocketLiveRuntime([reg], created.room.id, async () => ADMIN_B);
    assert.equal(admitted.kind, 'variant-tenant', 'planted: the second admin is let in');
  } finally {
    if (before !== undefined) process.env.MISTBOARD_GO_ENABLED = before;
  }
});
