// Abandoned-invite-link reaping, over a REAL booted server with real
// WebSockets — the unit coverage in variant-tenant/reaper-coverage.test.ts
// calls the scheduler directly, which proves the logic but NOT that production
// ever invokes it. The whole bug was a room nothing ever acted on, so "is the
// scheduler wired to the connect/disconnect path" is the load-bearing question
// and it can only be answered by the real ws runtime.
//
// A room whose seats are not all filled used to be claimed by nothing: the
// pregame window never opened (nobody owes a move), the forfeit window needs
// moveNumber >= 2, and the durable guest-prestart sweep skips any room with a
// `clock-started` event, which a timed tenant room emits at creation. It sat in
// `playing` until the process restarted, counting toward "games in play".

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FRIEND_FIRST_MOVE_SILENT_WINDOW_MS, JOIN_WINDOW_MS } from '../src/lifecycle-windows.js';
import { registeredVariantTenants } from '../src/variant-tenant/registry.js';
import { connectClient, startTestServer, type TestServer, waitUntil } from './harness.js';

const jungleKey = 'MISTBOARD_JUNGLE_ENABLED';

function jungleRoom(roomId: string) {
  for (const registration of registeredVariantTenants()) {
    if (registration.gameSpecId !== 'jungle') continue;
    const room = registration.rooms.get(roomId);
    if (room)
      return room as unknown as {
        abortPhase: string | null;
        abortDeadline: number | null;
        silentAbortDeadline?: number | null;
      };
  }
  throw new Error(`jungle room ${roomId} not found in the tenant registry`);
}

// The server processes its own socket 'close' asynchronously, after the client
// side resolves, so poll rather than asserting on the next tick.
async function waitForAbortPhase(roomId: string, expected: string | null, timeoutMs = 2_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const room = jungleRoom(roomId);
    if (room.abortPhase === expected) return room;
    if (Date.now() > deadline) return room;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function createJungleRoom(server: TestServer): Promise<string> {
  const response = await fetch(`http://127.0.0.1:${server.port}/api/rooms`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      mode: 'pvp',
      gameSpecId: 'jungle',
      preferredColor: 'red',
      timeControl: { initialMs: 180_000, incrementMs: 2_000 },
    }),
  });
  assert.equal(response.status, 201);
  return ((await response.json()) as { roomId: string }).roomId;
}

test('an invite link nobody joined is claimed once its creator leaves', async () => {
  const before = process.env[jungleKey];
  process.env[jungleKey] = 'true';
  const server = await startTestServer();
  try {
    const roomId = await createJungleRoom(server);

    // Creator opens the page and takes a seat. The opponent seat is still open,
    // so the room is 'unjoined' — but somebody is sitting in it, and a player
    // waiting for a friend must NEVER have the room aborted under them.
    const red = await connectClient({ url: server.url, room: roomId, gameSpecId: 'jungle' });
    assert.equal(red.seat, 'red');
    assert.equal(
      jungleRoom(roomId).abortPhase,
      null,
      'a room someone is sitting in is not pending abort',
    );
    assert.equal(jungleRoom(roomId).abortDeadline, null);

    // Creator closes the tab. Nobody is left and the opponent never came: this
    // is the abandoned invite link, and the join window must now be running.
    const closedAt = Date.now();
    await red.disconnect();

    const room = await waitForAbortPhase(roomId, 'unjoined');
    assert.equal(room.abortPhase, 'unjoined', 'an empty unjoined room must be pending abort');
    assert.notEqual(room.abortDeadline, null);
    const deadline = room.abortDeadline as number;
    assert.ok(
      deadline >= closedAt && deadline <= Date.now() + JOIN_WINDOW_MS + 1_000,
      `join deadline ${deadline} should be ~JOIN_WINDOW_MS out, not ${deadline - closedAt}ms`,
    );
  } finally {
    restoreEnv(jungleKey, before);
    await server.close();
  }
});

test('the join window is cancelled when the opponent actually arrives', async () => {
  const before = process.env[jungleKey];
  process.env[jungleKey] = 'true';
  const server = await startTestServer();
  try {
    const roomId = await createJungleRoom(server);
    const red = await connectClient({ url: server.url, room: roomId, gameSpecId: 'jungle' });
    await red.disconnect();
    assert.equal(
      (await waitForAbortPhase(roomId, 'unjoined')).abortPhase,
      'unjoined',
      'precondition: join window armed',
    );

    // The opponent arrives and takes the open seat. Both seats are now filled,
    // so the room leaves 'unjoined' and falls back to the friend-link first-move
    // window (#1436): five minutes, kept off abortDeadline so no countdown shows.
    // The phase CHANGE is what forces the deadline to be recomputed: without it
    // the room would keep counting down the long join window while two players
    // sat at the board.
    const opponent = await connectClient({ url: server.url, room: roomId, gameSpecId: 'jungle' });
    assert.notEqual(opponent.seat, 'spectator', 'the arriving player must get the open seat');

    const room = jungleRoom(roomId);
    assert.notEqual(room.abortPhase, 'unjoined');
    assert.equal(room.abortDeadline, null, 'a friend-link first move shows no countdown');
    const remaining = (room.silentAbortDeadline ?? 0) - Date.now();
    assert.ok(
      remaining > 0 && remaining <= FRIEND_FIRST_MOVE_SILENT_WINDOW_MS,
      `a seated room must fall back to the first-move window, got ${remaining}ms`,
    );

    await opponent.disconnect();
  } finally {
    restoreEnv(jungleKey, before);
    await server.close();
  }
});

// ── Legacy stack (Fog Chess) ────────────────────────────────────────────────
// dark-chess still runs on the legacy room-manager map, NOT a variant tenant
// (game-specs.ts declares legacyLiveRoom for it), and it had the identical leak
// by a different route: a legacy room has NO clock until startLiveClockIfReady
// fires, which needs both seats, so the abort scheduler's untimed-room guard
// skipped exactly the rooms that needed claiming.

async function createFogChessRoom(server: TestServer): Promise<string> {
  const response = await fetch(`http://127.0.0.1:${server.port}/api/rooms`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      mode: 'pvp',
      gameSpecId: 'dark-chess',
      timeControl: { initialMs: 180_000, incrementMs: 2_000 },
    }),
  });
  assert.equal(response.status, 201);
  return ((await response.json()) as { roomId: string }).roomId;
}

test('Fog Chess: an invite link nobody joined is claimed once its creator leaves', async () => {
  const server = await startTestServer();
  try {
    const roomId = await createFogChessRoom(server);
    const legacyRoom = () =>
      server.rooms.get(roomId) as unknown as {
        abortPhase: string | null;
        abortDeadline: number | null;
        projection: { state: { clock: unknown } };
      };
    assert.ok(legacyRoom(), 'dark-chess must still be served by the legacy room map');

    const white = await connectClient({ url: server.url, room: roomId });
    assert.equal(white.seat, 'white');
    // The room genuinely has no clock yet: that is what made the old untimed
    // guard skip it, so the fix must not depend on a clock existing.
    assert.equal(legacyRoom().projection.state.clock, undefined);
    assert.equal(legacyRoom().abortPhase, null, 'never abort a room someone is sitting in');

    await white.disconnect();
    await waitUntil(() => legacyRoom().abortPhase === 'unjoined', 2_000);
    assert.equal(legacyRoom().abortPhase, 'unjoined');
    assert.notEqual(legacyRoom().abortDeadline, null);
  } finally {
    await server.close();
  }
});

test('Fog Chess: a fully seated room uses the first-move window, not the join window', async () => {
  const server = await startTestServer();
  try {
    const roomId = await createFogChessRoom(server);
    const legacyRoom = () =>
      server.rooms.get(roomId) as unknown as {
        abortPhase: string | null;
        abortDeadline: number | null;
        silentAbortDeadline?: number | null;
      };

    const white = await connectClient({ url: server.url, room: roomId });
    const black = await connectClient({ url: server.url, room: roomId });
    assert.equal(black.seat, 'black');

    // Both seats filled: the room leaves 'unjoined' and owes a first move, so
    // the window must be the friend-link first-move one (#1436), five minutes
    // and silent. If 'unjoined' leaked through here, two players sitting at a
    // board would be on a 15-minute timer.
    await waitUntil(() => legacyRoom().abortPhase === 'white-1', 2_000);
    assert.equal(legacyRoom().abortDeadline, null, 'a friend-link first move shows no countdown');
    const remaining = (legacyRoom().silentAbortDeadline ?? 0) - Date.now();
    assert.ok(
      remaining > 0 && remaining <= FRIEND_FIRST_MOVE_SILENT_WINDOW_MS,
      `expected the first-move window, got ${remaining}ms`,
    );

    await white.disconnect();
    await black.disconnect();
  } finally {
    await server.close();
  }
});

function restoreEnv(key: string, value: string | undefined): void {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}
