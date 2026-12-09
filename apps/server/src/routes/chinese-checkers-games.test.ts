// The finished-game record and JSON export behind /chinese-checkers/game/:id
// (#1232). Flag off, both refuse before reading anything; flag on, the record's
// moves replay from the start position to its final board, its history is one
// entry per ply of time and clocks only, its size grows linearly with the game,
// and the export's "<from>-<to>" plies replay to the same board.
//
// The stored analysis (its read, request and job poll) shares the flag and
// replays the record's own rules and moves.
//
// Planted failures: a deps object that throws on any read proves the flag-off
// door reads nothing, and an unfinished log must not become a record.

import assert from 'node:assert/strict';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { after, before, test } from 'node:test';
import {
  applyChineseCheckersRoomMove,
  CHINESE_CHECKERS_DEFAULT_RULES,
  CHINESE_CHECKERS_SPEC_ID,
  type ChineseCheckersBotLevelConfig,
  chineseCheckersKernelState,
  chooseChineseCheckersMove,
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
  createTenantClock,
  createTenantRuntimeRoomFromEvents,
} from '../variant-tenant/runtime.js';
import {
  chineseCheckersAnalysisInputs,
  chineseCheckersPostgameForApi,
  tryHandle,
} from './chinese-checkers-games.js';
import type { HttpApiContext } from './lib.js';

const ROOM_ID = 'ccp_replay';
const LONG_GAME_CONFIG: ChineseCheckersBotLevelConfig = {
  nodes: 2_000,
  maxDepth: 2,
  noise: 90,
  randomShare: 0,
};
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

  const history = payload.history.truth as Array<Record<string, unknown>>;
  assert.deepEqual(
    history.map((snapshot) => snapshot.ply),
    [0, 1, 2, 3, 4],
  );
  // Per ply only the time and the clocks: the position is the moves' replay.
  for (const snapshot of history) {
    assert.ok(
      Object.keys(snapshot).every((key) => ['at', 'clock', 'ply'].includes(key)),
      `ply ${snapshot.ply}: ${Object.keys(snapshot)}`,
    );
  }
  assert.equal(history.at(-1)!.at, 12_000, 'the resignation lands on the last ply');
  assert.equal(payload.views, undefined, 'the final view is served once');
  const moves = (payload.timeline as Array<{ type: string; move?: { from: number; to: number } }>)
    .filter((entry) => entry.type === 'move-played')
    .map((entry) => entry.move!);
  assert.equal(moves.length, 4);
  let state = createChineseCheckersRoomState(ROOM_ID, CHINESE_CHECKERS_DEFAULT_RULES);
  for (const move of moves) {
    const next = applyChineseCheckersRoomMove(state, move);
    assert.ok(next.ok);
    state = next.state;
  }
  assert.deepEqual(payload.view.board, state.board);
  assert.deepEqual(state.board, room.projection.state.board);
  assert.equal(
    payload.timeline.at(-1).type,
    'seat-resigned',
    'the resignation lands on the timeline',
  );
  // A spectator view: the final position carries no legal-move list.
  assert.deepEqual(payload.view.legalMoves, []);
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

/** A level 3 bot against itself (seed 1: a 135-ply race Red wins), played into
 *  a room through the runtime's own append path, one move-played per ply. */
function botGameRoom() {
  const events: ChineseCheckersEvent[] = [
    {
      type: 'room-created',
      at: 1_000,
      roomId: ROOM_ID,
      gameSpecId: CHINESE_CHECKERS_SPEC_ID,
      creatorPreference: 'red',
      rated: false,
      pveBotId: 'chinese-checkers-level-1',
      timeControl: { initialMs: 600_000, incrementMs: 5_000 },
    },
    // As the room factory starts a timed game, so every ply records its clocks.
    {
      type: 'clock-started',
      at: 1_000,
      roomId: ROOM_ID,
      clock: createTenantClock(chineseCheckersTenant, 600_000, 5_000),
    },
    { type: 'seat-assigned', at: 1_100, roomId: ROOM_ID, clientId: 'c-red', seat: 'red' },
    {
      type: 'seat-assigned',
      at: 1_200,
      roomId: ROOM_ID,
      clientId: 'chinese-checkers-level-1',
      seat: 'blue',
    },
  ];
  const created = createTenantRuntimeRoomFromEvents(chineseCheckersTenant, events);
  assert.ok(created.ok);
  const room = created.room;
  let at = 2_000;
  while (room.projection.state.status.type === 'playing') {
    const state = chineseCheckersKernelState(room.projection.state);
    // A shallow, noisy search (the level 3 of before the #1232 retune) plays
    // the long game this test needs; the shipped levels race home in ~70 plies.
    const chosen = chooseChineseCheckersMove(state, {
      level: 3,
      seed: 1 + state.ply,
      maxNodes: LONG_GAME_CONFIG.nodes,
      config: LONG_GAME_CONFIG,
    })?.move;
    assert.ok(chosen, `a move at ply ${state.ply}`);
    assert.notEqual(
      appendTenantRuntimeEvent(chineseCheckersTenant, room, {
        type: 'move-played',
        at,
        roomId: ROOM_ID,
        color: state.turn,
        move: chosen,
      }),
      -1,
    );
    at += 1_500;
  }
  return room;
}

// The record grew with the square of the game (481 KB for 133 moves on the
// star board): every per-ply snapshot carried the whole move list so far. The
// served record must grow linearly: the move list once, and per ply only what
// a replay of the moves cannot rebuild (the time and the clocks). This game
// measured 433,869 bytes with per-ply views and 38,365 without.
test('the served record grows linearly with the game', async () => {
  const room = botGameRoom();
  assert.equal(room.projection.state.status.type, 'finished');
  const plies = room.projection.state.ply;
  assert.ok(plies >= 100, `a long game (${plies} plies)`);
  const record = { ...gameRecord(), termination: 'race', plyCount: plies } as RecentEveGameRecord;
  const ok = await get(`/api/chinese-checkers/games/${ROOM_ID}`, deps(room.events, record));
  assert.equal(ok.status, 200);
  const payload = JSON.parse(ok.body);
  assert.equal(payload.history.truth.length, plies + 1);
  assert.ok(payload.history.truth.every((snapshot: { clock?: unknown }) => snapshot.clock));
  const bytes = Buffer.byteLength(ok.body);
  const bound = 400 * plies + 6_000;
  assert.ok(bytes < bound, `${bytes} bytes for ${plies} plies (bound ${bound})`);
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
  let state = createChineseCheckersRoomState(ROOM_ID, CHINESE_CHECKERS_DEFAULT_RULES);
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

async function call(method: string, path: string, routeDeps: Parameters<typeof tryHandle>[5]) {
  let status = 0;
  let body = '';
  const handled = await tryHandle(
    {} as HttpApiContext,
    { method, headers: {}, socket: {} } as unknown as IncomingMessage,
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

const STORED = {
  engineId: 'cc-analysis@3+cc-alphabeta-progress@1+n400000',
  depth: 0,
  plies: [0, 1, 2, 3, 4].map((ply) => ({ ply, cp: ply * 10, mate: null, best: null })),
};

test(
  'flag off: the stored analysis, its request and its job poll answer 404 before any read',
  withFlagOff(async () => {
    const denied = (): never => {
      throw new Error('denied read');
    };
    const refusing = {
      getGameSummary: async () => denied(),
      loadRoomEvents: async () => denied(),
      getLiveRoom: () => denied(),
      currentAccountUser: async () => denied(),
      resolveAnalysis: async () => denied(),
    } as Parameters<typeof tryHandle>[5];
    for (const [method, path] of [
      ['GET', `/api/chinese-checkers/games/${ROOM_ID}/analysis`],
      ['POST', `/api/chinese-checkers/games/${ROOM_ID}/analysis`],
      ['GET', `/api/chinese-checkers/games/${ROOM_ID}/analysis/jobs/job-1`],
    ] as const) {
      const refused = await call(method, path, refusing);
      assert.equal(refused.handled, true, `${method} ${path}`);
      assert.equal(refused.status, 404, `${method} ${path}`);
      assert.deepEqual(JSON.parse(refused.body), { error: 'not_found' });
    }
  }),
);

test('flag on: the stored analysis is served from the record, a miss is 204, a request needs an account', async () => {
  const room = finishedRoom();
  const seen: unknown[] = [];
  const stored = {
    ...deps(room.events, gameRecord()),
    currentAccountUser: async () => null,
    resolveAnalysis: async (_roomId: string, inputs: unknown) => {
      seen.push(inputs);
      return STORED;
    },
  } as Parameters<typeof tryHandle>[5];
  const ok = await call('GET', `/api/chinese-checkers/games/${ROOM_ID}/analysis`, stored);
  assert.equal(ok.status, 200);
  assert.deepEqual(JSON.parse(ok.body), STORED);
  // The analysis replays the record's own rules and moves.
  const [inputs] = seen as Array<{ rules: unknown; moves: unknown[] }>;
  assert.deepEqual(inputs?.rules, room.projection.state.rules);
  assert.equal(inputs?.moves.length, 4);
  assert.deepEqual(
    inputs,
    await chineseCheckersAnalysisInputs(ROOM_ID, deps(room.events, gameRecord())),
  );

  const missing = {
    ...deps(room.events, gameRecord()),
    currentAccountUser: async () => null,
    resolveAnalysis: async () => null,
  } as Parameters<typeof tryHandle>[5];
  const miss = await call('GET', `/api/chinese-checkers/games/${ROOM_ID}/analysis`, missing);
  assert.equal(miss.status, 204);
  const unsigned = await call('POST', `/api/chinese-checkers/games/${ROOM_ID}/analysis`, missing);
  assert.equal(unsigned.status, 401);

  // An unfinished game has no record, so no analysis; a bad escape is refused.
  const live = finishedRoom(false);
  const unfinished = await call('GET', `/api/chinese-checkers/games/${ROOM_ID}/analysis`, {
    ...deps(live.events, gameRecord()),
    resolveAnalysis: async () => STORED,
  } as Parameters<typeof tryHandle>[5]);
  assert.equal(unfinished.status, 404);
  const bad = await call('GET', '/api/chinese-checkers/games/%E0%A4%A/analysis', stored);
  assert.equal(bad.status, 404);
});
