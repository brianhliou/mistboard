// The Chinese checkers share card (#1232): a finished game's final position on
// the review board's diamond, both names and the Red/Blue result. The variant is
// launched, so the card route follows the public spec: a warmed PNG keeps
// serving from the cache whatever the flag. The flag stays a kill switch on the
// board data: flag off, no card is built and a cold cache redirects.
//
// Planted failures: a live game of the same room has no card, the same finished
// game with the flag off builds none, and with the spec hidden as before launch
// the warmed PNG is refused without loading the game, so a card route that
// ignores any of those gates fails here.
import assert from 'node:assert/strict';
import type { ServerResponse } from 'node:http';
import { after, before, test } from 'node:test';
import {
  CHINESE_CHECKERS_HOLE_COUNT,
  CHINESE_CHECKERS_SPEC_ID,
  chineseCheckersKernelState,
  gameSpecForId,
  getChineseCheckersLegalMoves,
} from '@mistboard/game';
import './chinese-checkers-registration.js';
import { type ChineseCheckersEvent, chineseCheckersTenant } from './chinese-checkers-tenant.js';
import {
  renderTenantGameCard,
  serveTenantGameOgImage,
  type TenantGameCardStore,
  tenantGameCard,
} from './og-game-tenant.js';
import { OG_HEIGHT, OG_WIDTH } from './og-primitives.js';
import { OG_CARD_ZOOM, pngSize } from './og-raster.js';
import type { GameRecord } from './persistence.js';
import {
  appendTenantRuntimeEvent,
  createTenantRuntimeRoomFromEvents,
} from './variant-tenant/runtime.js';

const FLAG = 'MISTBOARD_CHINESE_CHECKERS_ENABLED';
const originalFlag = process.env[FLAG];
before(() => {
  process.env[FLAG] = 'true';
});
after(() => {
  if (originalFlag === undefined) delete process.env[FLAG];
  else process.env[FLAG] = originalFlag;
});

/** Six moves between two people, then Blue resigns (Red wins), unless `live`. */
function gameEvents(roomId: string, live = false): ChineseCheckersEvent[] {
  const events: ChineseCheckersEvent[] = [
    {
      type: 'room-created',
      at: 1_000,
      roomId,
      gameSpecId: CHINESE_CHECKERS_SPEC_ID,
      creatorPreference: 'red',
      rated: false,
      timeControl: { initialMs: 300_000, incrementMs: 5_000 },
    },
    { type: 'seat-assigned', at: 2_000, roomId, clientId: 'c-red', seat: 'red' },
    { type: 'seat-assigned', at: 3_000, roomId, clientId: 'c-blue', seat: 'blue' },
  ];
  const created = createTenantRuntimeRoomFromEvents(chineseCheckersTenant, events);
  assert.ok(created.ok);
  const room = created.room;
  let at = 4_000;
  for (let ply = 0; ply < 6; ply += 1) {
    const color = ply % 2 === 0 ? 'red' : 'blue';
    const [move] = getChineseCheckersLegalMoves(chineseCheckersKernelState(room.projection.state));
    assert.ok(move);
    appendTenantRuntimeEvent(chineseCheckersTenant, room, {
      type: 'move-played',
      at,
      roomId,
      color,
      move: { from: move.from, to: move.to },
    });
    at += 1_000;
  }
  if (!live)
    appendTenantRuntimeEvent(chineseCheckersTenant, room, {
      type: 'seat-resigned',
      at,
      roomId,
      color: 'blue',
    });
  assert.equal(room.projection.state.status.type, live ? 'playing' : 'finished');
  return room.events as ChineseCheckersEvent[];
}

function storeFor(roomId: string, events: readonly unknown[] | null = gameEvents(roomId)) {
  const loads = { events: 0 };
  const game: GameRecord = {
    roomId,
    variant: CHINESE_CHECKERS_SPEC_ID,
    mode: 'pvp',
    result: 'red-wins',
    termination: 'resignation',
    plyCount: 6,
    startedAt: new Date('2026-12-01T18:00:00Z'),
    endedAt: new Date('2026-12-01T18:10:00Z'),
    whiteName: null,
    blackName: null,
    corpusId: null,
    rated: false,
    visibility: 'public',
    participants: (['red', 'blue'] as const).map((color) => ({
      color,
      displayName: color === 'red' ? 'Ada' : 'Bea',
      subjectType: 'user',
      subjectId: color === 'red' ? 'user-ada' : 'user-bea',
      visibility: 'public',
    })),
  };
  const store: TenantGameCardStore = {
    summary: async () => game,
    events: async () => {
      loads.events += 1;
      return events as { type: string; roomId: string }[] | null;
    },
    analysis: async () => assert.fail('Chinese checkers has no stored analysis'),
  };
  return { store, loads };
}

function responseProbe() {
  const result: { status: number; headers: Record<string, string>; body: Buffer } = {
    status: 0,
    headers: {},
    body: Buffer.alloc(0),
  };
  const response = {
    writeHead(status: number, headers: Record<string, string>) {
      result.status = status;
      result.headers = headers;
    },
    end(body?: Buffer) {
      result.body = body ?? Buffer.alloc(0);
    },
  } as unknown as ServerResponse;
  return { result, response };
}

const count = (svg: string, pattern: RegExp) => (svg.match(pattern) ?? []).length;

test('chinese checkers card: the final position, 10 pieces a side, names and the result', async () => {
  const roomId = 'ccp_card_win';
  const { store } = storeFor(roomId);
  const entry = await tenantGameCard(roomId, store);
  assert.ok(entry, 'a finished game has a card while the flag is on');
  assert.equal(entry.card.layout, 'chinese-checkers');
  const svg = await renderTenantGameCard(entry, store);
  // The review board's renderer: the 49-hole diamond, every piece of both sides.
  assert.equal(count(svg, /data-hole="/g), CHINESE_CHECKERS_HOLE_COUNT);
  assert.equal(CHINESE_CHECKERS_HOLE_COUNT, 49);
  assert.equal(count(svg, /class="cc-piece cc-piece--red"/g), 10);
  assert.equal(count(svg, /class="cc-piece cc-piece--blue"/g), 10);
  // Six moves were played: a piece of each side has left its home.
  assert.match(svg, /class="cc-last-from"/);
  assert.match(svg, /class="cc-last-to"/);
  // resvg reads no CSS custom property or color-mix.
  assert.doesNotMatch(svg, /var\(|color-mix\(/);
  assert.match(svg, />Ada<\/text>/);
  assert.match(svg, />Bea<\/text>/);
  assert.match(svg, />1<\/text>/);
  assert.match(svg, />0<\/text>/);
  // The English name alone; a card cannot know its reader's language.
  assert.match(svg, />Chinese Checkers</);
  assert.doesNotMatch(svg, /中国跳棋|中國跳棋/);
  const { response, result } = responseProbe();
  await serveTenantGameOgImage(roomId, response, store);
  assert.equal(result.status, 200);
  assert.equal(result.headers['content-type'], 'image/png');
  assert.deepEqual(pngSize(result.body), {
    width: OG_WIDTH * OG_CARD_ZOOM,
    height: OG_HEIGHT * OG_CARD_ZOOM,
  });
});

test('chinese checkers card: a live game of the room has none (planted)', async () => {
  const roomId = 'ccp_card_live';
  const { store } = storeFor(roomId, gameEvents(roomId, true));
  assert.equal(await tenantGameCard(roomId, store), null);
  const { response, result } = responseProbe();
  await serveTenantGameOgImage(roomId, response, store);
  assert.equal(result.status, 302);
});

test('chinese checkers card: flag off, no card is built; a warmed PNG still serves', async () => {
  const roomId = 'ccp_card_flag';
  const finished = gameEvents(roomId);
  const { store, loads } = storeFor(roomId, finished);
  const warm = responseProbe();
  await serveTenantGameOgImage(roomId, warm.response, store);
  assert.equal(warm.result.status, 200, 'the flag on serves a real PNG');
  const spec = gameSpecForId(CHINESE_CHECKERS_SPEC_ID) as { publicSurface: string };
  const surface = spec.publicSurface;
  assert.equal(surface, 'casual', 'launched');
  try {
    for (const flag of [undefined, 'false']) {
      if (flag === undefined) delete process.env[FLAG];
      else process.env[FLAG] = flag;
      assert.equal(await tenantGameCard(roomId, store), null, 'no card is built');
      const registration = await import('./variant-tenant/registry.js');
      const card = registration.variantTenantForRoomId(roomId)?.card;
      assert.equal(card?.layout, 'chinese-checkers');
      if (card?.layout === 'chinese-checkers')
        assert.equal(card.finalPosition(finished, roomId), null, 'no board data');
      // A cold room redirects.
      const cold = responseProbe();
      await serveTenantGameOgImage('ccp_card_cold', cold.response, storeFor('ccp_card_cold').store);
      assert.equal(cold.result.status, 302, 'a cold card is not built');
      // Launched: the public card route serves the PNG it already made.
      const hit = responseProbe();
      await serveTenantGameOgImage(roomId, hit.response, store);
      assert.equal(hit.result.status, 200);
      assert.equal(hit.result.headers['x-og-cache'], 'HIT');

      // Planted: hidden, as before launch, the same warmed PNG is refused
      // before the cache and the event log is never loaded.
      spec.publicSurface = 'hidden';
      const before = loads.events;
      const refused = responseProbe();
      await serveTenantGameOgImage(roomId, refused.response, store);
      assert.equal(refused.result.status, 302, 'planted: hidden refuses the cached PNG');
      assert.equal(refused.result.body.length, 0);
      assert.equal(loads.events, before, 'planted: the event log is never loaded');
      spec.publicSurface = surface;
    }
  } finally {
    spec.publicSurface = surface;
    process.env[FLAG] = 'true';
  }
});
