import assert from 'node:assert/strict';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { after, test } from 'node:test';
import { GO_SPEC_ID, type GoColor, type GoRoomMove } from '@mistboard/game';
import { goRooms } from '../go-registration.js';
import { goTenant } from '../go-tenant.js';
import type { RecentEveGameRecord, UserAccount } from '../persistence.js';
import { variantTenantForSpecId } from '../variant-tenant/registry.js';
import { appendTenantRuntimeEvent, createTenantRuntimeRoom } from '../variant-tenant/runtime.js';
import { goPostgameForApi, tryHandle } from './go-games.js';
import type { HttpApiContext } from './lib.js';

const ROOM_ID = 'go_review';
const TC = { initialMs: 60_000, incrementMs: 1_000 };
const ADMIN = { id: 'admin', accountRole: 'admin' } as UserAccount;
const MEMBER = { id: 'member', accountRole: 'player' } as UserAccount;

after(() => goRooms.clear());

function room() {
  const created = createTenantRuntimeRoom(goTenant, ROOM_ID, { now: 1_000, timeControl: TC });
  assert.ok(created.ok);
  const live = created.room;
  for (const seat of goTenant.colors) {
    appendTenantRuntimeEvent(goTenant, live, {
      type: 'seat-assigned',
      at: 1_100,
      roomId: ROOM_ID,
      seat,
      clientId: `${seat}-player`,
    });
  }
  return live;
}

let at = 2_000;
function play(live: ReturnType<typeof room>, color: GoColor, move: GoRoomMove) {
  at += 1_000;
  const appended = appendTenantRuntimeEvent(goTenant, live, {
    type: 'move-played',
    at,
    roomId: ROOM_ID,
    color,
    move,
  });
  assert.notEqual(appended, -1, JSON.stringify(move));
}

// E5, D5, then both pass; D5 is marked dead, unmarked, marked again, and both
// accept. Four plies; the three scoring actions and both accepts are not moves.
function scoredGame() {
  const live = room();
  play(live, 'black', { type: 'place', point: 40 });
  play(live, 'white', { type: 'place', point: 39 });
  play(live, 'black', { type: 'pass' });
  play(live, 'white', { type: 'pass', dead: [] });
  play(live, 'black', { type: 'toggle-dead', point: 39, by: 'black' });
  play(live, 'black', { type: 'accept', by: 'black' });
  play(live, 'white', { type: 'accept', by: 'white' });
  assert.equal(live.projection.state.status.type, 'finished');
  return live;
}

function resignedGame() {
  const live = room();
  play(live, 'black', { type: 'place', point: 40 });
  play(live, 'white', { type: 'place', point: 39 });
  appendTenantRuntimeEvent(goTenant, live, {
    type: 'seat-resigned',
    at: at + 1_000,
    roomId: ROOM_ID,
    color: 'white',
  });
  return live;
}

function record(overrides: Partial<RecentEveGameRecord> = {}): RecentEveGameRecord {
  return {
    roomId: ROOM_ID,
    variant: GO_SPEC_ID,
    mode: 'pve',
    result: 'black-wins',
    termination: 'points',
    plyCount: 7,
    startedAt: new Date(1_000),
    endedAt: new Date(9_000),
    whiteName: null,
    blackName: null,
    corpusId: null,
    rated: false,
    visibility: 'public',
    participants: [],
    jobId: null,
    gameIndex: null,
    whiteEngineId: null,
    blackEngineId: null,
    timeControl: null,
    initialMs: TC.initialMs,
    incrementMs: TC.incrementMs,
    ...overrides,
  };
}

function deps(events: readonly unknown[] | null, row: RecentEveGameRecord | null = record()) {
  return { getGameSummary: async () => row, loadRoomEvents: async () => events };
}

async function call(
  method: string,
  path: string,
  routeDeps: Parameters<typeof tryHandle>[5],
): Promise<{ handled: boolean; status: number; body: string }> {
  let status = 0;
  let body = '';
  const handled = await tryHandle(
    {} as HttpApiContext,
    { method, headers: {} } as IncomingMessage,
    {
      setHeader() {},
      writeHead(value: number) {
        status = value;
        return this;
      },
      end(value = '') {
        body = value;
      },
    } as unknown as ServerResponse,
    path,
    new URL(path, 'http://localhost'),
    routeDeps,
  );
  return { handled, status, body };
}

test('Go review: a signed-out visitor or a member gets not_found on every path, before any read', async () => {
  const denied = async () => {
    throw new Error('denied read');
  };
  for (const user of [null, MEMBER]) {
    for (const [method, suffix] of [
      ['GET', ''],
      ['GET', '/analysis'],
      ['POST', '/analysis'],
      ['GET', '/analysis/jobs/private'],
    ] as const) {
      const result = await call(method, `/api/go/games/${ROOM_ID}${suffix}`, {
        getGameSummary: denied,
        loadRoomEvents: denied,
        getLiveRoom: () => assert.fail('denied live read'),
        currentAccountUser: async () => user,
        resolveAnalysis: async () => assert.fail('denied analysis'),
      });
      assert.equal(result.handled, true, suffix);
      assert.equal(result.status, 404, `${method} ${suffix}`);
      assert.deepEqual(JSON.parse(result.body), { error: 'not_found' });
    }
  }
  assert.equal(await goPostgameForApi(ROOM_ID, deps(scoredGame().events), MEMBER), null);
});

test('Go review: a scored game carries its stones and passes, the accepted dead stones and the count', async () => {
  const payload = await goPostgameForApi(ROOM_ID, deps(scoredGame().events), ADMIN);
  assert.ok(payload);
  assert.deepEqual(
    payload.go.moves.map((m) => (m.type === 'place' ? m.point : 'pass')),
    [40, 39, 'pass', 'pass'],
  );
  assert.equal(payload.game.plyCount, 4, 'scoring actions are not plies');
  assert.equal(payload.history.truth.length, 5);
  assert.deepEqual(
    payload.timeline.map((entry) => entry.type === 'move-played' && entry.ply),
    [1, 2, 3, 4],
  );
  assert.equal(payload.go.reason, 'score');
  assert.deepEqual(payload.go.dead, [39]);
  assert.equal(payload.go.komi, 7);
  // White's D5 is dead: Black owns the whole board, White has only komi.
  assert.equal(payload.go.score?.winner, 'black');
  assert.equal(payload.go.score?.black, 81);
  assert.equal(payload.go.score?.white, 0);
  assert.equal(payload.go.score?.margin, 74);
  assert.equal(payload.go.winner, 'black');
  assert.ok(!('ownership' in (payload.go.score ?? {})), 'only the count, not the ownership map');
});

/** The same log as a room opened before 2026-12-09 stored it: no setup on
 *  room-created, so it replays at the 7.5 komi it was played at. */
function legacyLog(events: readonly unknown[]) {
  return events.map((event) => {
    const e = event as { type: string; setup?: unknown };
    if (e.type !== 'room-created') return event;
    const { setup: _setup, ...rest } = e;
    return rest;
  });
}

test('Go review: a game logged at the old 7.5 komi reviews, counts and analyses at 7.5', async () => {
  const events = scoredGame().events;
  const created = events.find((event) => event.type === 'room-created') as { setup?: unknown };
  assert.deepEqual(created.setup, { komi: 7 }, 'a new room records its komi');
  const payload = await goPostgameForApi(ROOM_ID, deps(legacyLog(events)), ADMIN);
  assert.ok(payload);
  assert.equal(payload.go.komi, 7.5);
  assert.equal(payload.go.score?.komi, 7.5);
  assert.equal(payload.go.score?.margin, 73.5);
  const result = await call('GET', `/api/go/games/${ROOM_ID}/analysis`, {
    ...deps(legacyLog(events)),
    currentAccountUser: async () => ADMIN,
    analysisEngineId: () => 'katago-go-analysis@1+net+v100+threads2',
    resolveAnalysis: async (_roomId, inputs) => {
      assert.equal(inputs.komi, 7.5, 'KataGo analyses the game at its own komi');
      return { engineId: 'katago-go-analysis@1+net+v100+threads2', depth: 0, plies: [] };
    },
  });
  assert.equal(result.status, 200);
});

test('Go review: a resigned game has the recorded result and no count', async () => {
  const payload = await goPostgameForApi(
    ROOM_ID,
    deps(resignedGame().events, record({ termination: 'resignation' })),
    ADMIN,
  );
  assert.ok(payload);
  assert.equal(payload.go.reason, 'resignation');
  assert.equal(payload.go.winner, 'black');
  assert.equal(payload.go.dead, null);
  assert.equal(payload.go.score, null);
  assert.deepEqual(payload.timeline.at(-1), {
    type: 'seat-resigned',
    at: payload.timeline.at(-1)?.at,
    color: 'white',
    winner: 'black',
  });
});

test('Go review: unfinished, foreign and mismatched logs and records are not found', async () => {
  const unfinished = room();
  play(unfinished, 'black', { type: 'place', point: 40 });
  play(unfinished, 'white', { type: 'pass' });
  play(unfinished, 'black', { type: 'pass', dead: [] });
  // In scoring: not over, so no review.
  assert.equal(await goPostgameForApi(ROOM_ID, deps(unfinished.events), ADMIN), null);
  const events = scoredGame().events;
  assert.equal(
    await goPostgameForApi(ROOM_ID, deps(events, record({ variant: 'gomoku' })), ADMIN),
    null,
  );
  assert.equal(await goPostgameForApi(ROOM_ID, deps(events, record({ rated: true })), ADMIN), null);
  assert.equal(await goPostgameForApi('go_other', deps(events, null), ADMIN), null);
  assert.equal(await goPostgameForApi(ROOM_ID, deps([{ type: 'nonsense' }]), ADMIN), null);
});

test('Go review: a memory-only finished room reads its own log once its writes settle', async () => {
  const live = scoredGame();
  const payload = await goPostgameForApi(
    ROOM_ID,
    { ...deps(null, null), isPersistenceEnabled: () => false, getLiveRoom: () => live },
    ADMIN,
  );
  assert.equal(payload?.go.reason, 'score');
  assert.equal(payload?.game.mode, 'pvp');
});

test('Go review analysis: an admin reads the cached series from the record, never computing on GET', async () => {
  const plies = [{ ply: 0, cp: 100, mate: null, best: 'E5', scoreLead: 0.6 }];
  const result = await call('GET', `/api/go/games/${ROOM_ID}/analysis`, {
    ...deps(scoredGame().events),
    currentAccountUser: async () => ADMIN,
    analysisEngineId: () => 'katago-go-analysis@1+net+v100+threads2',
    resolveAnalysis: async (roomId, inputs, _cache, _analyze, compute) => {
      assert.equal(roomId, ROOM_ID);
      assert.deepEqual(inputs, {
        size: 9,
        komi: 7,
        moves: [
          { type: 'place', point: 40, color: 'black' },
          { type: 'place', point: 39, color: 'white' },
          { type: 'pass', color: 'black' },
          { type: 'pass', color: 'white' },
        ],
      });
      assert.equal(compute, false);
      return { engineId: 'katago-go-analysis@1+net+v100+threads2', depth: 0, plies };
    },
  });
  assert.equal(result.status, 200);
  assert.deepEqual(JSON.parse(result.body).plies, plies);
});

test('Go review analysis: without KataGo a request is refused and nothing runs', async () => {
  const result = await call('POST', `/api/go/games/${ROOM_ID}/analysis`, {
    ...deps(scoredGame().events),
    currentAccountUser: async () => ADMIN,
    analysisEngineId: () => null,
    resolveAnalysis: async () => assert.fail('analysis ran without KataGo'),
  });
  assert.equal(result.status, 503);
});

test('Go review: the tenant links a finished game to /go/game, with its export and card', () => {
  const registration = variantTenantForSpecId(GO_SPEC_ID);
  assert.equal(registration?.reviewRouteBase, '/go/game');
  assert.equal(registration?.finishedGameOpensRoom, undefined);
  assert.equal(registration?.export?.gameRouteBase, '/go/game');
  assert.equal(registration?.card?.layout, 'go');
});
