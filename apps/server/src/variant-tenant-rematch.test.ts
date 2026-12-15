/**
 * Rematch is on by default for every registered tenant (2026-10-14). This is
 * the conformance point: every registration is driven through the real ws
 * runtime and its own lobby factory, so a new tenant is covered the day it
 * registers, and one that cannot rematch has to say why (tenant.rematch.optOut).
 *
 * For each tenant that rematches: two players in a finished PvP room both
 * offer, both are redirected into one new live room with their seats swapped
 * (for banqi and flip jungle, where the first seat opens, that swaps who opens)
 * on the same clock, and take those seats with the redirect tokens. The new
 * room's payloads are the hidden-info regression: no deal on the wire, nothing
 * face-down or shrouded with an identity, and a fresh deal server-side.
 */

import assert from 'node:assert/strict';
import type { IncomingMessage } from 'node:http';
import test, { type TestContext } from 'node:test';
import { isRetiredGameSpec, type XmjPlayerView } from '@mistboard/game';
import type { WebSocket } from 'ws';
import { atomicXiangqiTenant } from './atomic-xiangqi-tenant.js';
import { banqiTenant } from './banqi-tenant.js';
import { chineseCheckersTenant } from './chinese-checkers-tenant.js';
import { crazyhouseXiangqiTenant } from './crazyhouse-xiangqi-tenant.js';
import { darkChessTenant } from './dark-chess-tenant.js';
import { darkXiangqiTenant } from './dark-xiangqi-tenant.js';
import { duckXiangqiTenant } from './duck-xiangqi-tenant.js';
import { ffqBanqiTenant } from './ffq-banqi-tenant.js';
import { fortressXiangqiTenant } from './fortress-xiangqi-tenant.js';
import { goTenant } from './go-tenant.js';
import { gomokuTenant } from './gomoku-tenant.js';
import { jieqiTenant } from './jieqi-tenant.js';
import { jungleFlipTenant } from './jungle-flip-tenant.js';
import { jungleTenant } from './jungle-tenant.js';
import { mahjongTenant } from './mahjong-tenant.js';
import { close, getPool, init } from './persistence-db.js';
import { isAllowlistedGameSpec } from './persistence-variant-access.js';
import { threeKingdomsBanqiTenant } from './three-kingdoms-banqi-tenant.js';
import './variant-tenant/register-tenants.js';
import { registeredVariantTenants } from './variant-tenant/registry.js';
import { tenantRoomOffersRematch, tenantSnapshotPayload } from './variant-tenant/runtime.js';
import type { XmjRuntimeRoom } from './xiangqi-mahjong-registration.js';
import { xiangqiMahjongTenant } from './xiangqi-mahjong-tenant.js';
import { xiangqiTenant } from './xiangqi-tenant.js';

for (const flag of [
  'BANQI',
  'CHINESE_CHECKERS',
  'CRAZYHOUSE_XIANGQI',
  'DARK_XIANGQI',
  'ATOMIC_XIANGQI',
  'DUCK_XIANGQI',
  'FORTRESS_XIANGQI',
  'GO',
  'GOMOKU',
  'JIEQI',
  'JUNGLE',
  'JUNGLE_FLIP',
  'MAHJONG',
  'XIANGQI',
  'XIANGQI_MAHJONG',
]) {
  process.env[`MISTBOARD_${flag}_ENABLED`] = 'true';
}

// Loose on purpose: the test drives each tenant through its registration and
// needs only these fields of the tenant itself.
type AnyTenant = {
  kind: string;
  colors: readonly string[];
  gameSpecId: string;
  rematch?: { optOut: string };
  rules: { finish(state: never, winner: string | null, reason: string): unknown };
};

// Every registered kind must appear here; a missing one fails below, so a new
// tenant cannot register without being held to the rematch contract.
const TENANTS: Record<string, AnyTenant> = Object.fromEntries(
  [
    atomicXiangqiTenant,
    banqiTenant,
    chineseCheckersTenant,
    crazyhouseXiangqiTenant,
    darkChessTenant,
    darkXiangqiTenant,
    duckXiangqiTenant,
    ffqBanqiTenant,
    fortressXiangqiTenant,
    goTenant,
    gomokuTenant,
    jieqiTenant,
    jungleFlipTenant,
    jungleTenant,
    mahjongTenant,
    threeKingdomsBanqiTenant,
    xiangqiMahjongTenant,
    xiangqiTenant,
  ].map((tenant) => [tenant.kind, tenant as unknown as AnyTenant]),
);

const HIDDEN_INFO_KINDS = new Set(['jieqi', 'banqi', 'dark-xiangqi', 'jungle-flip']);
const DEALT_KINDS = new Set(['jieqi', 'banqi', 'jungle-flip']);
const TEN_PLUS_FIVE = { initialMs: 600_000, incrementMs: 5_000 };
const WS_CTX = { defaultRoomRegion: 'test', wsMessageLimit: 1_000, wsMessageWindowMs: 1_000 };

class FakeSocket {
  sent: Record<string, unknown>[] = [];
  private handlers = new Map<string, (arg: unknown) => void>();
  send(data: string): void {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }
  close(): void {}
  on(event: string, cb: (arg: unknown) => void): this {
    this.handlers.set(event, cb);
    return this;
  }
  receive(message: unknown): void {
    this.handlers.get('message')?.(JSON.stringify(message));
  }
  ofType(type: string): Record<string, unknown>[] {
    return this.sent.filter((payload) => payload.type === type);
  }
}

function request(clientId: string, seatToken?: string, userId?: string): IncomingMessage {
  const headers: Record<string, string> = { host: 'localhost' };
  if (seatToken) headers['sec-websocket-protocol'] = `mistboard-seat.${seatToken}`;
  if (userId) headers.cookie = `mistboard_session=${userId}.test-token`;
  return { url: `/?client=${clientId}`, headers } as unknown as IncomingMessage;
}

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

type Registration = ReturnType<typeof registeredVariantTenants>[number];
type LiveRoom = {
  id: string;
  events: readonly { type: string; setup?: unknown }[];
  rated: boolean;
  projection: { state: { status: { type: string } }; timeControl?: unknown };
};

async function connect(
  registration: Registration,
  room: LiveRoom,
  id: string,
  token?: string,
  userId?: string,
) {
  const socket = new FakeSocket();
  await registration.attachWebSocket(
    WS_CTX,
    socket as unknown as WebSocket,
    request(id, token, userId),
    room as never,
  );
  await settle();
  const hello = socket.ofType('hello')[0];
  assert.ok(hello, `${id} got a hello`);
  return { socket, seat: hello.seat as string, userId };
}

// Exercise the real session, grant and play-lock queries without a database.
// Unknown reads fail so a new access check cannot silently pass this fixture.
function accountDatabase(t: TestContext, registration: Registration) {
  const granted = new Set(['client-a', 'client-b']);
  const locked = new Set<string>();
  const previousRooms = new Set(registration.rooms.keys());
  init('postgres://mistboard@127.0.0.1:9/never');
  t.mock.method(getPool(), 'query', async (sql: string, values: unknown[] = []) => {
    const id = String(values[0]);
    let rows: unknown[];
    if (sql.includes('UPDATE account_sessions')) {
      rows = [{ id, handle: id, display_name: id, account_role: 'player', play_disabled_at: null }];
    } else if (sql.includes('AS locked')) {
      rows = [{ locked: locked.has(id) }];
    } else if (sql.includes('AS allowed')) {
      assert.equal(values[1], registration.gameSpecId);
      rows = [{ allowed: granted.has(id) }];
    } else if (sql.includes('SELECT 1 FROM variant_access_grants')) {
      assert.equal(values[1], registration.gameSpecId);
      rows = granted.has(id) ? [{}] : [];
    } else {
      assert.match(sql.trim(), /^(INSERT|UPDATE|DELETE)\b/, 'unexpected database read');
      rows = [];
    }
    return { rows, rowCount: rows.length };
  });
  t.after(async () => {
    for (const [id, room] of registration.rooms) {
      if (!previousRooms.has(id)) registration.clearRuntimeTimers(room);
    }
    await close();
  });
  return { granted, locked };
}

function assertXmjWire(socket: FakeSocket, seat: string): void {
  const wire = JSON.stringify(socket.sent);
  for (const secret of ['setup', 'walls', 'wall', 'firstDealer', 'handCopy']) {
    assert.ok(!wire.includes(`"${secret}":`), `${seat} received ${secret}`);
  }
  for (const payload of JSON.parse(wire) as Array<{
    state?: XmjPlayerView;
    liveHistory?: Array<{ view: XmjPlayerView }>;
  }>) {
    for (const view of [payload.state, ...(payload.liveHistory ?? []).map((entry) => entry.view)]) {
      if (!view) continue;
      for (const other of ['east', 'west'] as const) {
        if (other === seat) assert.ok(view.hands[other], 'own hand is visible');
        else assert.equal(view.hands[other], null, `${seat} received ${other}'s hand`);
      }
      if (view.phase.type === 'discard' && view.turn !== seat) {
        assert.equal(view.phase.drawn, null, `${seat} received the drawn tile`);
      }
    }
  }
}

// Every object on the wire that hides a piece must hide its identity. Returns
// how many hidden entries it checked, so a test can prove it checked some.
function assertNoHiddenIdentity(kind: string, label: string, value: unknown): number {
  if (Array.isArray(value)) {
    return value.reduce<number>((n, item) => n + assertNoHiddenIdentity(kind, label, item), 0);
  }
  if (typeof value !== 'object' || value === null) return 0;
  const entry = value as Record<string, unknown>;
  let hidden = entry.faceDown === true || entry.shrouded === true ? 1 : 0;
  if (entry.faceDown === true) {
    assert.ok(!('role' in entry), `${kind} ${label}: a face-down entry carries its role`);
  }
  if (entry.shrouded === true) {
    assert.ok(!('piece' in entry), `${kind} ${label}: a shrouded entry carries its piece`);
    assert.ok(!('role' in entry), `${kind} ${label}: a shrouded entry carries its role`);
  }
  for (const child of Object.values(entry)) hidden += assertNoHiddenIdentity(kind, label, child);
  return hidden;
}

test('every registered tenant is held to the rematch contract', () => {
  const registrations = registeredVariantTenants();
  assert.ok(registrations.length >= 12, 'register-tenants loaded every registration');
  for (const registration of registrations) {
    const tenant = TENANTS[registration.kind];
    assert.ok(tenant, `${registration.kind} is missing from this test's tenant table`);
    if (tenant.rematch) {
      assert.ok(tenant.rematch.optOut.trim().length > 0, `${tenant.kind} opts out with a reason`);
      continue;
    }
    // On by default: the rematch room comes from the lobby factory, or for an
    // invite-only tenant its own rematch room factory.
    assert.ok(
      registration.lobby ?? registration.rematchRoom,
      `${tenant.kind} rematches but has no lobby or rematch room factory`,
    );
    assert.equal(tenant.colors.length, 2, `${tenant.kind} rematch swaps exactly two seats`);
  }
  assert.ok(TENANTS.mahjong?.rematch, 'mahjong (four seats) opts out');
  assert.ok(TENANTS['dark-chess']?.rematch, 'dark chess (correspondence only, #531) opts out');
  assert.ok(TENANTS['ffq-banqi']?.rematch, 'FFQ requires creation through the admin gate');
});

test('a retired variant offers no rematch: it opens no new rooms', async () => {
  const retired = registeredVariantTenants().filter((registration) =>
    isRetiredGameSpec(registration.gameSpecId),
  );
  assert.ok(retired.length > 0, 'no retired tenant to check: this test asserted nothing');
  for (const registration of retired) {
    const tenant = TENANTS[registration.kind]!;
    const room = {
      id: `${registration.roomIdPrefix}retired`,
      events: [],
      rated: false,
      clients: new Set(),
      seatTokens: new Map(),
      rematch: { offers: {} },
      projection: {
        state: { status: { type: 'finished', winner: tenant.colors[0], reason: 'resignation' } },
        timeControl: TEN_PLUS_FIVE,
      },
    };
    assert.equal(tenantRoomOffersRematch(tenant as never, room as never), false, tenant.kind);
  }
});

for (const registration of registeredVariantTenants()) {
  const tenant = TENANTS[registration.kind];
  const createRoom = registration.lobby
    ? registration.lobby.createRoom
    : registration.rematchRoom
      ? (timeControl: typeof TEN_PLUS_FIVE, _rated: boolean) =>
          registration.rematchRoom!.createRoom(timeControl)
      : null;
  if (!tenant || !createRoom) continue;
  // XMJ's regression must run even if its old opt-out is reintroduced.
  if (tenant.rematch && tenant.kind !== 'xiangqi-mahjong') continue;
  if (isRetiredGameSpec(registration.gameSpecId)) continue;
  const [first, second] = tenant.colors as [string, string];

  test(`${tenant.kind} rematch: mutual offers open one new room, seats swapped, same clock`, async (t) => {
    const accounts = isAllowlistedGameSpec(tenant.gameSpecId);
    if (accounts) accountDatabase(t, registration);
    const originalRoomCount = registration.rooms.size;
    const created = await createRoom(TEN_PLUS_FIVE, false);
    const room = registration.rooms.get(created.id) as unknown as LiveRoom | undefined;
    assert.ok(room, 'the lobby room is live');
    const a = await connect(
      registration,
      room,
      'client-a',
      undefined,
      accounts ? 'client-a' : undefined,
    );
    const b = await connect(
      registration,
      room,
      'client-b',
      undefined,
      accounts ? 'client-b' : undefined,
    );
    assert.deepEqual(new Set([a.seat, b.seat]), new Set([first, second]));
    const firstSeat = a.seat === first ? a : b;
    const secondSeat = a.seat === first ? b : a;
    // Title and flair travel with each player into the swapped seat (#1085).
    // Only the second player is decorated, so a swap that dropped or crossed
    // them would show.
    const seatTokensOf = (live: LiveRoom) =>
      (live as unknown as { seatTokens: Record<string, Record<string, unknown> | undefined> })
        .seatTokens;
    Object.assign(seatTokensOf(room)[second] ?? {}, {
      userTitle: 'xim',
      userFlair: 'variant-jieqi',
    });

    // A live room offers nothing: the snapshot carries no rematch block and an
    // offer is ignored.
    a.socket.receive({ type: 'rematch:offer' });
    await settle();
    assert.equal(a.socket.ofType('rematch:state').length, 0, 'no rematch while live');

    room.projection = {
      ...room.projection,
      state: tenant.rules.finish(room.projection.state as never, first, 'resignation') as never,
    };
    const finishedSnapshot = tenantSnapshotPayload(
      tenant as never,
      room as never,
      {
        seat: first,
      } as never,
    ) as Record<string, unknown>;
    assert.deepEqual(finishedSnapshot.rematch, {
      offers: { [first]: false, [second]: false },
      finalizedRoomId: null,
    });

    firstSeat.socket.receive({ type: 'rematch:offer' });
    await settle();
    secondSeat.socket.receive({ type: 'rematch:offer' });
    secondSeat.socket.receive({ type: 'rematch:offer' });
    firstSeat.socket.receive({ type: 'rematch:offer' });
    await settle();

    const firstRedirect = firstSeat.socket.ofType('rematch:redirect')[0];
    const secondRedirect = secondSeat.socket.ofType('rematch:redirect')[0];
    assert.ok(firstRedirect && secondRedirect, 'both players are redirected');
    assert.equal(firstSeat.socket.ofType('rematch:redirect').length, 1);
    assert.equal(secondSeat.socket.ofType('rematch:redirect').length, 1);
    assert.equal(registration.rooms.size, originalRoomCount + 2, 'exactly one rematch room');
    assert.equal(firstRedirect.roomId, secondRedirect.roomId, 'into one room');
    assert.equal(firstRedirect.seat, second, `the ${first} player plays ${second} next`);
    assert.equal(secondRedirect.seat, first, `the ${second} player plays ${first} next`);

    const next = registration.rooms.get(firstRedirect.roomId as string) as unknown as
      | LiveRoom
      | undefined;
    assert.ok(next, 'the new room is live');
    assert.notEqual(next.id, room.id);
    assert.equal(seatTokensOf(next)[first]?.userTitle, 'xim', 'title follows the player');
    assert.equal(seatTokensOf(next)[first]?.userFlair, 'variant-jieqi', 'flair follows the player');
    assert.equal('userTitle' in (seatTokensOf(next)[second] ?? {}), false);
    assert.equal('userFlair' in (seatTokensOf(next)[second] ?? {}), false);
    assert.deepEqual(next.projection.timeControl, TEN_PLUS_FIVE, 'same clock');
    assert.equal(next.rated, false, 'a casual game rematches casual');
    if (DEALT_KINDS.has(tenant.kind) || tenant.kind === 'xiangqi-mahjong') {
      assert.ok(next.events[0]?.setup, 'the new room holds a deal server-side');
      assert.notDeepEqual(next.events[0]?.setup, room.events[0]?.setup, 'fresh deal');
    }

    const nowFirst = await connect(
      registration,
      next,
      'client-b-next',
      secondRedirect.seatToken as string,
      secondSeat.userId,
    );
    const nowSecond = await connect(
      registration,
      next,
      'client-a-next',
      firstRedirect.seatToken as string,
      firstSeat.userId,
    );
    assert.equal(nowFirst.seat, first);
    assert.equal(nowSecond.seat, second);
    const watcher = await connect(registration, next, 'client-watch');
    assert.equal(watcher.seat, 'spectator', 'no token, no seat');

    if (tenant.kind === 'xiangqi-mahjong') {
      for (const client of [nowFirst, nowSecond, watcher])
        assertXmjWire(client.socket, client.seat);
      const nextXmj = next as XmjRuntimeRoom;
      assert.equal(nextXmj.seatTokens.east?.userId ?? null, secondSeat.userId ?? null);
      assert.equal(nextXmj.seatTokens.west?.userId ?? null, firstSeat.userId ?? null);
    }

    if (HIDDEN_INFO_KINDS.has(tenant.kind)) {
      for (const client of [nowFirst, nowSecond, watcher]) {
        const wire = JSON.stringify(client.socket.sent);
        assert.ok(!wire.includes('"setup"'), `${client.seat} received the deal`);
        const hidden = assertNoHiddenIdentity(tenant.kind, client.seat, client.socket.sent);
        if (client !== watcher || tenant.kind !== 'dark-xiangqi') {
          // A Fog spectator sees an empty board live; everyone else is shown
          // hidden pieces, so the check above saw some.
          assert.ok(hidden > 0, `${tenant.kind} ${client.seat}: no hidden entry was checked`);
        }
      }
    }
    assert.ok(!('rematch' in (nowFirst.socket.ofType('hello')[0] ?? {})), 'live room: no offers');
    registration.clearRuntimeTimers(room as never);
    registration.clearRuntimeTimers(next as never);
  });
}

for (const revokedSeat of ['east', 'west'] as const) {
  // XMJ is public, so no grant gates it; a play lock is the account check left.
  test(`xiangqi-mahjong rematch: a locked ${revokedSeat} account refuses a new room`, async (t) => {
    const registration = registeredVariantTenants().find(
      (entry) => entry.kind === 'xiangqi-mahjong',
    );
    assert.ok(registration?.lobby);
    const { locked } = accountDatabase(t, registration);
    const created = await registration.lobby.createRoom(TEN_PLUS_FIVE, false);
    const room = registration.rooms.get(created.id) as XmjRuntimeRoom;
    const a = await connect(registration, room, 'client-a', undefined, 'client-a');
    const b = await connect(registration, room, 'client-b', undefined, 'client-b');
    room.projection.state = xiangqiMahjongTenant.rules.finish(
      room.projection.state,
      'east',
      'resignation',
    );
    a.socket.receive({ type: 'rematch:offer' });
    await settle();
    assert.ok(room.rematch.offers[a.seat as 'east' | 'west'], 'the first offer is active');
    locked.add(room.seatTokens[revokedSeat]!.userId!);
    const roomCount = registration.rooms.size;
    b.socket.receive({ type: 'rematch:offer' });
    await settle();
    assert.equal(registration.rooms.size, roomCount, 'no room created after the lock');
    assert.equal(room.rematch.finalizedRoomId, undefined);
    assert.deepEqual(room.rematch.offers, {}, 'offers are cleared');
    for (const player of [a, b]) {
      assert.equal(player.socket.ofType('rematch:redirect').length, 0, 'no redirect issued');
      assert.deepEqual(player.socket.ofType('rematch:state').at(-1)?.offers, {
        east: false,
        west: false,
      });
    }
  });
}
