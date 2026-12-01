// The finished-game record and JSON export behind /chinese-checkers/game/:id
// (#1232). Flag off, both refuse before reading anything; flag on, the record's
// history steps from the start position to the final one and the export's
// "<from>-<to>" plies replay to the same board.
//
// Planted failures: a deps object that throws on any read proves the flag-off
// door reads nothing, and an unfinished log must not become a record.

import assert from 'node:assert/strict';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { after, before, test } from 'node:test';
import {
  applyChineseCheckersRoomMove,
  CHINESE_CHECKERS_SPEC_ID,
  chineseCheckersKernelState,
  createChineseCheckersRoomState,
  exportFormatsForVariant,
  formatChineseCheckersMove,
  getChineseCheckersLegalMoves,
  parseChineseCheckersMove,
} from '@mistboard/game';
import { chineseCheckersRooms } from '../chinese-checkers-registration.js';
import { type ChineseCheckersEvent, chineseCheckersTenant } from '../chinese-checkers-tenant.js';
import { resolveGameExport } from '../game-export-tenant.js';
import type { RecentEveGameRecord } from '../persistence.js';
import '../variant-tenant/register-tenants.js';
import {
  appendTenantRuntimeEvent,
  createTenantRuntimeRoomFromEvents,
} from '../variant-tenant/runtime.js';
import { chineseCheckersPostgameForApi, tryHandle } from './chinese-checkers-games.js';
import type { HttpApiContext } from './lib.js';

const ROOM_ID = 'ccp_replay';
const FLAG = 'MISTBOARD_CHINESE_CHECKERS_ENABLED';
const previousFlag = process.env[FLAG];
before(() => {
  process.env[FLAG] = 'true';
});
after(() => {
  if (previousFlag === undefined) delete process.env[FLAG];
  else process.env[FLAG] = previousFlag;
  chineseCheckersRooms.clear();
});

function withFlagOff(run: () => Promise<void> | void) {
  return async () => {
    process.env[FLAG] = 'false';
    try {
      await run();
    } finally {
      process.env[FLAG] = 'true';
    }
  };
}

/** Four moves, then Blue resigns: Red wins. */
function finishedRoom(finish = true) {
  const events: ChineseCheckersEvent[] = [
    {
      type: 'room-created',
      at: 1_000,
      roomId: ROOM_ID,
      gameSpecId: CHINESE_CHECKERS_SPEC_ID,
      creatorPreference: 'red',
      rated: false,
      pveBotId: 'chinese-checkers-level-3',
      timeControl: { initialMs: 300_000, incrementMs: 5_000 },
    },
    { type: 'seat-assigned', at: 1_100, roomId: ROOM_ID, clientId: 'c-red', seat: 'red' },
    {
      type: 'seat-assigned',
      at: 1_200,
      roomId: ROOM_ID,
      clientId: 'chinese-checkers-level-3',
      seat: 'blue',
    },
  ];
  const created = createTenantRuntimeRoomFromEvents(chineseCheckersTenant, events);
  assert.ok(created.ok);
  const room = created.room;
  let at = 2_000;
  for (const color of ['red', 'blue', 'red', 'blue'] as const) {
    const legal = getChineseCheckersLegalMoves(chineseCheckersKernelState(room.projection.state));
    // The last legal move, so the line differs from a "first move" default.
    const move = legal[legal.length - 1];
    assert.ok(move);
    assert.notEqual(
      appendTenantRuntimeEvent(chineseCheckersTenant, room, {
        type: 'move-played',
        at,
        roomId: ROOM_ID,
        color,
        move,
      }),
      -1,
    );
    at += 2_000;
  }
  if (finish)
    appendTenantRuntimeEvent(chineseCheckersTenant, room, {
      type: 'seat-resigned',
      at: 12_000,
      roomId: ROOM_ID,
      color: 'blue',
    });
  return room;
}

function gameRecord(): RecentEveGameRecord {
  return {
    roomId: ROOM_ID,
    variant: CHINESE_CHECKERS_SPEC_ID,
    mode: 'pve',
    result: 'red-wins',
    termination: 'resignation',
    plyCount: 4,
    startedAt: new Date(1_000),
    endedAt: new Date(12_000),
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
    initialMs: 300_000,
    incrementMs: 5_000,
  } as RecentEveGameRecord;
}

const deps = (events: readonly unknown[] | null, record: RecentEveGameRecord | null) => ({
  getGameSummary: async () => record,
  loadRoomEvents: async () => events,
});

async function get(path: string, routeDeps: Parameters<typeof tryHandle>[5]) {
  let status = 0;
  let body = '';
  const handled = await tryHandle(
    {} as HttpApiContext,
    { method: 'GET' } as IncomingMessage,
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

test(
  'flag off: the record route answers 404 before any read, and the export is refused',
  withFlagOff(async () => {
    const room = finishedRoom();
    const refused = await get(`/api/chinese-checkers/games/${ROOM_ID}`, {
      getGameSummary: async () => {
        throw new Error('denied read');
      },
      loadRoomEvents: async () => {
        throw new Error('denied read');
      },
      getLiveRoom: () => {
        throw new Error('denied read');
      },
    });
    assert.equal(refused.handled, true);
    assert.equal(refused.status, 404);
    assert.deepEqual(JSON.parse(refused.body), { error: 'not_found' });
    assert.equal(
      await chineseCheckersPostgameForApi(ROOM_ID, deps(room.events, gameRecord())),
      null,
    );
    const exported = resolveGameExport({
      roomId: ROOM_ID,
      format: 'json',
      summary: gameRecord(),
      events: room.events,
    });
    assert.equal(exported.status, 403);
  }),
);

test('flag on: the record steps from the start position to the final board', async () => {
  const room = finishedRoom();
  const ok = await get(`/api/chinese-checkers/games/${ROOM_ID}`, deps(room.events, gameRecord()));
  assert.equal(ok.status, 200);
  const payload = JSON.parse(ok.body);
  assert.equal(payload.game.roomId, ROOM_ID);
  assert.equal(payload.game.variant, CHINESE_CHECKERS_SPEC_ID);
  assert.equal(payload.game.pveEngineId, 'chinese-checkers-level-3');
  assert.equal(payload.view.status.type, 'finished');
  assert.equal(payload.view.status.winner, 'red');
  assert.equal(payload.view.status.reason, 'resignation');

  const history = payload.history.truth as Array<{
    ply: number;
    view: { board: unknown[]; legalMoves: unknown[] };
  }>;
  assert.deepEqual(
    history.map((snapshot) => snapshot.ply),
    [0, 1, 2, 3, 4],
  );
  assert.deepEqual(history[0]!.view.board, createChineseCheckersRoomState('x').board);
  const moves = (payload.timeline as Array<{ type: string; move?: { from: number; to: number } }>)
    .filter((entry) => entry.type === 'move-played')
    .map((entry) => entry.move!);
  assert.equal(moves.length, 4);
  let state = createChineseCheckersRoomState(ROOM_ID);
  for (const [i, move] of moves.entries()) {
    const next = applyChineseCheckersRoomMove(state, move);
    assert.ok(next.ok);
    state = next.state;
    assert.deepEqual(history[i + 1]!.view.board, state.board, `ply ${i + 1}`);
  }
  assert.deepEqual(payload.view.board, state.board);
  assert.deepEqual(state.board, room.projection.state.board);
  assert.equal(
    payload.timeline.at(-1).type,
    'seat-resigned',
    'the resignation lands on the timeline',
  );
  // Spectator views: no snapshot carries a legal-move list.
  assert.ok(history.every((snapshot) => snapshot.view.legalMoves.length === 0));
});

test('flag on: an unfinished log, a wrong-variant record or a bad id is not a record', async () => {
  const live = finishedRoom(false);
  assert.equal(await chineseCheckersPostgameForApi(ROOM_ID, deps(live.events, gameRecord())), null);
  const room = finishedRoom();
  assert.equal(
    await chineseCheckersPostgameForApi(
      ROOM_ID,
      deps(room.events, { ...gameRecord(), variant: 'gomoku' }),
    ),
    null,
  );
  const bad = await get('/api/chinese-checkers/games/%E0%A4%A', deps(room.events, gameRecord()));
  assert.equal(bad.status, 404);
});

test('export: JSON only, each ply its two hole names, replaying to the final board', () => {
  assert.deepEqual(exportFormatsForVariant(CHINESE_CHECKERS_SPEC_ID), ['json']);
  const room = finishedRoom();
  const resolved = resolveGameExport({
    roomId: ROOM_ID,
    format: 'json',
    summary: gameRecord(),
    events: room.events,
  });
  assert.equal(resolved.status, 200);
  if (resolved.status !== 200) throw new Error('missing JSON export');
  const payload = JSON.parse(resolved.body);
  assert.equal(payload.source.game_url, `https://mistboard.com/chinese-checkers/game/${ROOM_ID}`);
  assert.equal(payload.ply_count, 4);
  let state = createChineseCheckersRoomState(ROOM_ID);
  for (const ply of payload.plies as Array<{ uci: string; mover: string }>) {
    assert.match(ply.uci, /^[a-q]\d{1,2}-[a-q]\d{1,2}$/);
    assert.equal(state.status.type === 'playing' && state.status.turn, ply.mover);
    const move = parseChineseCheckersMove(ply.uci);
    assert.ok(move);
    assert.equal(formatChineseCheckersMove(move), ply.uci);
    const next = applyChineseCheckersRoomMove(state, move);
    assert.ok(next.ok);
    state = next.state;
  }
  assert.deepEqual(state.board, room.projection.state.board);
  assert.equal(
    resolveGameExport({
      roomId: ROOM_ID,
      format: 'pgn',
      summary: gameRecord(),
      events: room.events,
    }).status,
    501,
    'no PGN: there is no notation standard to write it in',
  );
  // An unfinished log exports nothing.
  const live = finishedRoom(false);
  assert.notEqual(
    resolveGameExport({
      roomId: ROOM_ID,
      format: 'json',
      summary: gameRecord(),
      events: live.events,
    }).status,
    200,
  );
});
