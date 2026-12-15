import assert from 'node:assert/strict';
import test from 'node:test';
import {
  type DuckXiangqiTurn,
  getBanqiLegalMoves,
  getCrazyhouseXiangqiLegalMoves,
  getFFQBanqiLegalMoves,
  getFortressXiangqiLegalMoves,
  getGomokuLegalMoves,
  getJieqiLegalMoves,
  getJungleFlipLegalMoves,
  getJungleLegalMoves,
  getStandardXiangqiLegalMoves,
  getThreeKingdomsBanqiLegalMoves,
} from '@mistboard/game';
import { banqiTenant } from '../banqi-tenant.js';
import { crazyhouseXiangqiTenant } from '../crazyhouse-xiangqi-tenant.js';
import { darkChessTenant } from '../dark-chess-tenant.js';
import { duckXiangqiTenant } from '../duck-xiangqi-tenant.js';
import { ffqBanqiTenant } from '../ffq-banqi-tenant.js';
import { fortressXiangqiTenant } from '../fortress-xiangqi-tenant.js';
import { gomokuTenant } from '../gomoku-tenant.js';
import { jieqiTenant } from '../jieqi-tenant.js';
import { jungleFlipTenant } from '../jungle-flip-tenant.js';
import { jungleTenant } from '../jungle-tenant.js';
import { isKnownClientMessageType } from '../server-ws-messages.js';
import { threeKingdomsBanqiTenant } from '../three-kingdoms-banqi-tenant.js';
import { xiangqiTenant } from '../xiangqi-tenant.js';
import { buildTenantGameSummary } from './events.js';
import {
  appendTenantRuntimeEvent,
  applyTenantEvent,
  createTenantClock,
  createTenantRuntimeRoomFromEvents,
  freezeTenantClock,
  isTenantEvent,
  isTenantEventLog,
  replayTenantEvents,
  tenantSnapshotPayload,
} from './runtime.js';
import type {
  TenantGameStateLike,
  TenantRoomEvent,
  TenantSnapshotClient,
  VariantTenant,
} from './tenant.js';

// Two seats, returned in the order the opening moved them: whoever the dealt
// setup puts on move first (a Gomoku opening may hand the first move to white).
function capOpening<
  Kind extends string,
  C extends string,
  Move,
  State extends TenantGameStateLike<C>,
  View,
  Spec extends string,
>(
  tenant: VariantTenant<Kind, C, Move, State, View, Spec>,
  firstLegalMove: (state: State) => Move,
  roomId: string,
): { events: TenantRoomEvent<C, Move, Spec>[]; movers: [C, C] } {
  const [seatA, seatB] = tenant.colors;
  assert.ok(seatA && seatB && tenant.colors.length === 2);
  const events: TenantRoomEvent<C, Move, Spec>[] = [
    {
      type: 'room-created',
      at: 1_000,
      roomId,
      gameSpecId: tenant.gameSpecId,
      setup: tenant.rules.createSetup?.(),
    },
    { type: 'seat-assigned', at: 1_100, roomId, seat: seatA, clientId: `${seatA}-client` },
    { type: 'seat-assigned', at: 1_200, roomId, seat: seatB, clientId: `${seatB}-client` },
    {
      type: 'clock-started',
      at: 1_300,
      roomId,
      clock: createTenantClock(tenant, 60_000, 1_000),
    },
  ];
  const movers: C[] = [];
  for (const index of [0, 1]) {
    const state = replayTenantEvents(tenant, events).state;
    assert.equal(state.status.type, 'playing');
    const color = state.status.type === 'playing' ? state.status.turn : seatA;
    movers.push(color);
    const move = firstLegalMove(state);
    assert.ok(tenant.rules.isLegalMove(state, move));
    events.push({ type: 'move-played', at: 2_000 + index * 1_000, roomId, color, move });
  }
  const [first, second] = movers;
  assert.ok(first && second && first !== second);
  assert.equal(replayTenantEvents(tenant, events).state.status.type, 'playing');
  return { events, movers: [first, second] };
}

function capTests<
  Kind extends string,
  C extends string,
  Move,
  State extends TenantGameStateLike<C>,
  View,
  Spec extends string,
>(
  tenant: VariantTenant<Kind, C, Move, State, View, Spec>,
  firstLegalMove: (state: State) => Move,
): void {
  type Event = TenantRoomEvent<C, Move, Spec>;
  const roomId = `${tenant.roomIdPrefix}tournament_cap`;
  const cap: Event = { type: 'game-tournament-capped', at: 5_000, roomId };

  const opened = () => capOpening(tenant, firstLegalMove, roomId);
  const opening = (): Event[] => opened().events;

  test(`${tenant.kind}: validates a server-authored cap event and its stored log`, () => {
    assert.ok(isTenantEvent(tenant, cap, roomId));
    assert.ok(isTenantEventLog(tenant, [...opening(), cap], roomId));
    assert.equal(isKnownClientMessageType(cap.type), false);
    for (const malformed of [
      { ...cap, at: undefined },
      { ...cap, at: '5000' },
      { ...cap, at: Number.NaN },
      { ...cap, at: Number.POSITIVE_INFINITY },
      { ...cap, roomId: undefined },
      { ...cap, roomId: 'another-room' },
    ]) {
      assert.equal(isTenantEvent(tenant, malformed, roomId), false);
      assert.equal(isTenantEventLog(tenant, [...opening(), malformed], roomId), false);
    }
  });

  test(`${tenant.kind}: cap append, JSON replay and hydration agree on a truncated draw`, () => {
    const {
      events,
      movers: [first, second],
    } = opened();
    const before = replayTenantEvents(tenant, events);
    assert.equal(before.clock?.activeColor, first);
    const hydrated = createTenantRuntimeRoomFromEvents(tenant, events);
    assert.ok(hydrated.ok);
    assert.equal(appendTenantRuntimeEvent(tenant, hydrated.room, cap), events.length);
    const final = hydrated.room.projection;
    assert.deepEqual(final.state, {
      ...before.state,
      status: { type: 'finished', winner: null, reason: 'tournament-cap' },
    });
    assert.deepEqual(final.clock, {
      ...before.clock,
      activeColor: null,
      runningSince: null,
      remainingMs: { [first]: 59_000, [second]: 61_000 },
    });
    const stored: unknown[] = JSON.parse(JSON.stringify(hydrated.room.events));
    assert.ok(isTenantEventLog(tenant, stored, roomId));
    assert.deepEqual(replayTenantEvents(tenant, stored), final);
    const reloaded = createTenantRuntimeRoomFromEvents(tenant, stored);
    assert.ok(reloaded.ok);
    assert.deepEqual(reloaded.room.projection, final);
    const summary = buildTenantGameSummary(tenant, reloaded.room);
    assert.ok(summary);
    assert.equal(summary.result, 'draw');
    assert.equal(summary.termination, 'truncated');
    assert.equal(summary.plyCount, 2);
    assert.equal(appendTenantRuntimeEvent(tenant, hydrated.room, cap), -1);
    assert.equal(hydrated.room.events.length, events.length + 1);
  });

  test(`${tenant.kind}: tenants without a cap callback reject it at every boundary`, () => {
    const unsupported = {
      ...tenant,
      rules: { ...tenant.rules, finishTournamentCap: undefined },
    };
    const events = opening();
    assert.equal(isTenantEvent(unsupported, cap, roomId), false);
    assert.equal(isTenantEventLog(unsupported, [...events, cap], roomId), false);
    assert.deepEqual(createTenantRuntimeRoomFromEvents(unsupported, [...events, cap]), {
      ok: false,
      error: 'invalid_event_log',
    });
    const hydrated = createTenantRuntimeRoomFromEvents(unsupported, events);
    assert.ok(hydrated.ok);
    const before = hydrated.room.projection;
    assert.strictEqual(applyTenantEvent(unsupported, before, cap), before);
    assert.equal(appendTenantRuntimeEvent(unsupported, hydrated.room, cap), -1);
    assert.equal(hydrated.room.events.length, events.length);
  });

  test(`${tenant.kind}: a late cap preserves finished wins, draws and aborts`, () => {
    const {
      events,
      movers: [first, second],
    } = opened();
    const endings: Event[][] = [
      [{ type: 'seat-resigned', at: 4_000, roomId, color: first }],
      [
        { type: 'draw-offered', at: 3_500, roomId, color: first },
        { type: 'draw-agreed', at: 4_000, roomId, color: second },
      ],
    ];
    for (const ending of endings) {
      const finalEvents = [...events, ...ending];
      const before = replayTenantEvents(tenant, finalEvents);
      assert.equal(before.state.status.type, 'finished');
      assert.strictEqual(applyTenantEvent(tenant, before, cap), before);
      assert.deepEqual(replayTenantEvents(tenant, [...finalEvents, cap]), before);
      const hydrated = createTenantRuntimeRoomFromEvents(tenant, finalEvents);
      assert.ok(hydrated.ok);
      assert.equal(appendTenantRuntimeEvent(tenant, hydrated.room, cap), -1);
    }
    const aborted: Event[] = [
      events[0]!,
      { type: 'game-aborted', at: 1_500, roomId, reason: 'user-abort' },
    ];
    const before = replayTenantEvents(tenant, aborted);
    assert.equal(before.state.status.type, 'aborted');
    assert.strictEqual(applyTenantEvent(tenant, before, cap), before);
    assert.deepEqual(replayTenantEvents(tenant, [...aborted, cap]), before);
  });

  test(`${tenant.kind}: cap ends a paused game and clears outstanding draw bookkeeping`, () => {
    const {
      events,
      movers: [first, second],
    } = opened();
    const before = replayTenantEvents(tenant, events);
    const paused = applyTenantEvent(tenant, before, {
      type: 'clock-paused',
      at: 4_000,
      roomId,
      reason: 'shutdown',
      activeColor: first,
      clock: freezeTenantClock(before.clock, 4_000)!,
    });
    const final = applyTenantEvent(
      tenant,
      {
        ...paused,
        drawOffer: { from: first },
        drawCooldown: { [second]: 2 } as Partial<Record<C, number>>,
      },
      cap,
    );
    assert.deepEqual(final.state.status, {
      type: 'finished',
      winner: null,
      reason: 'tournament-cap',
    });
    assert.equal(final.paused, undefined);
    assert.equal(final.drawOffer, undefined);
    assert.equal(final.drawCooldown, undefined);
    assert.deepEqual(final.clock, paused.clock);
  });
}

capTests(xiangqiTenant, (state) => getStandardXiangqiLegalMoves(state)[0]!);
capTests(fortressXiangqiTenant, (state) => getFortressXiangqiLegalMoves(state)[0]!);
capTests(
  duckXiangqiTenant,
  (state): DuckXiangqiTurn =>
    state.status.type === 'playing' && state.status.turn === 'red'
      ? { from: 'h3', to: 'e3', duckTo: 'e5' }
      : { from: 'h8', to: 'e8', duckTo: 'd5' },
);
capTests(crazyhouseXiangqiTenant, (state) => getCrazyhouseXiangqiLegalMoves(state)[0]!);
capTests(jieqiTenant, (state) => getJieqiLegalMoves(state)[0]!);
capTests(banqiTenant, (state) => getBanqiLegalMoves(state)[0]!);
capTests(jungleTenant, (state) => getJungleLegalMoves(state)[0]!);
capTests(jungleFlipTenant, (state) => getJungleFlipLegalMoves(state)[0]!);
capTests(threeKingdomsBanqiTenant, (state) => getThreeKingdomsBanqiLegalMoves(state)[0]!);
capTests(ffqBanqiTenant, (state) => getFFQBanqiLegalMoves(state as never)[0]!);
capTests(gomokuTenant, (state) => getGomokuLegalMoves(state as never)[0]!);

// Hidden-information tenants: a capped game must serve every recipient exactly
// what an agreed draw at the same position serves (the vetted finished-draw
// policy), plus the bare cap event. No deal, no face-down identity, nothing a
// live payload would hide.
function capPrivacyTest<
  Kind extends string,
  C extends string,
  Move,
  State extends TenantGameStateLike<C>,
  View,
  Spec extends string,
>(
  tenant: VariantTenant<Kind, C, Move, State, View, Spec>,
  firstLegalMove: (state: State) => Move,
): void {
  test(`${tenant.kind}: a capped game's serialized payload reveals nothing an agreed draw hides`, () => {
    type Event = TenantRoomEvent<C, Move, Spec>;
    const roomId = `${tenant.roomIdPrefix}tournament_cap_privacy`;
    const {
      events,
      movers: [first, second],
    } = capOpening(tenant, firstLegalMove, roomId);
    const setup = events[0]!.type === 'room-created' ? events[0]!.setup : undefined;
    assert.ok(setup, 'a hidden-information tenant deals a secret setup');
    const cappedResult = createTenantRuntimeRoomFromEvents(tenant, events);
    const drawnResult = createTenantRuntimeRoomFromEvents(tenant, events);
    assert.ok(cappedResult.ok);
    assert.ok(drawnResult.ok);
    const capped = cappedResult.room;
    const drawn = drawnResult.room;
    const live = { ...capped, events: [...capped.events] };
    const cap: Event = { type: 'game-tournament-capped', at: 5_000, roomId };
    assert.equal(appendTenantRuntimeEvent(tenant, capped, cap), events.length);
    assert.notEqual(
      appendTenantRuntimeEvent(tenant, drawn, {
        type: 'draw-offered',
        at: 4_500,
        roomId,
        color: first,
      }),
      -1,
    );
    assert.notEqual(
      appendTenantRuntimeEvent(tenant, drawn, {
        type: 'draw-agreed',
        at: 5_000,
        roomId,
        color: second,
      }),
      -1,
    );
    assert.equal(capped.projection.state.status.type, 'finished');
    assert.equal(drawn.projection.state.status.type, 'finished');
    const secret = JSON.stringify(setup);
    for (const seat of [...tenant.colors, 'spectator' as const]) {
      const client: TenantSnapshotClient<C> = { id: `${seat}-client`, seat, solo: false };
      const payload = tenantSnapshotPayload(tenant, capped, client);
      const serialized = JSON.stringify(payload);
      assert.equal(serialized.includes('"setup"'), false, `${seat}: setup on the wire`);
      assert.equal(serialized.includes(secret), false, `${seat}: deal on the wire`);
      const drawnPayload = tenantSnapshotPayload(tenant, drawn, client);
      assert.equal(
        JSON.stringify(payload.state).replaceAll('"tournament-cap"', '"agreement"'),
        JSON.stringify(drawnPayload.state),
        `${seat}: capped view differs from an agreed draw's`,
      );
      const livePayload = tenantSnapshotPayload(tenant, live, client);
      assert.deepEqual(payload.events, [...livePayload.events, cap], `${seat}: event log`);
    }
  });
}

capPrivacyTest(jieqiTenant, (state) => getJieqiLegalMoves(state)[0]!);
capPrivacyTest(banqiTenant, (state) => getBanqiLegalMoves(state)[0]!);
capPrivacyTest(jungleFlipTenant, (state) => getJungleFlipLegalMoves(state)[0]!);
capPrivacyTest(threeKingdomsBanqiTenant, (state) => getThreeKingdomsBanqiLegalMoves(state)[0]!);
capPrivacyTest(ffqBanqiTenant, (state) => getFFQBanqiLegalMoves(state as never)[0]!);

test('other registered tenants do not acquire tournament-cap support', () => {
  assert.equal(
    isTenantEvent(darkChessTenant, {
      type: 'game-tournament-capped',
      at: 5_000,
      roomId: 'unsupported-dark-chess',
    }),
    false,
  );
});
