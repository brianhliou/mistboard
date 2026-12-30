import assert from 'node:assert/strict';
import type { IncomingMessage, ServerResponse } from 'node:http';
import test from 'node:test';
import {
  applyDuckXiangqiTurn,
  createInitialDuckXiangqiState,
  DUCK_XIANGQI_SPEC_ID,
  type DuckXiangqiGameState,
  type DuckXiangqiTurn,
  getDuckXiangqiLegalTurns,
} from '@mistboard/game';
import {
  analyzeDuckXiangqiPostgame,
  type DuckXiangqiAnalysisCache,
  resolveDuckXiangqiAnalysis,
} from '../duck-xiangqi-analysis.js';
import { duckXiangqiAnalysisKeyInUse } from '../duck-xiangqi-engines.js';
import { type DuckXiangqiEvent, duckXiangqiTenant } from '../duck-xiangqi-tenant.js';
import { type SweepPlyEval, VacuousAnalysisError } from '../game-analysis-sweep.js';
import type { RecentEveGameRecord } from '../persistence.js';
import { clearTenantRuntimeTimers } from '../variant-tenant/lifecycle.js';
import { appendTenantRuntimeEvent, createTenantRuntimeRoom } from '../variant-tenant/runtime.js';
import {
  type DuckXiangqiPostgamePersistence,
  duckXiangqiPostgameForApi,
  tryHandle,
} from './duck-xiangqi-games.js';
import type { HttpApiContext } from './lib.js';

const ROOM_ID = 'dkx_postgame';
const MOVE_COUNT = 4;

function turnKey(turn: DuckXiangqiTurn): string {
  return `${turn.from}${turn.to}${turn.duckTo ?? ''}`;
}

// A deterministic scripted line: each side plays its first legal TURN (stable
// sort), then Red resigns -> Black wins. Turns come from the kernel, so the
// event log only ever holds legal ones and every ply after the first carries a
// duck square.
function finishedGameEvents(): DuckXiangqiEvent[] {
  const events: DuckXiangqiEvent[] = [
    { type: 'room-created', at: 1, roomId: ROOM_ID, gameSpecId: DUCK_XIANGQI_SPEC_ID },
    { type: 'seat-assigned', at: 2, roomId: ROOM_ID, clientId: 'r', seat: 'red' },
    { type: 'seat-assigned', at: 3, roomId: ROOM_ID, clientId: 'b', seat: 'black' },
  ];
  let state: DuckXiangqiGameState = createInitialDuckXiangqiState(ROOM_ID);
  let at = 4;
  for (let i = 0; i < MOVE_COUNT; i += 1) {
    if (state.status.type !== 'playing') break;
    const color = state.status.turn;
    const first = [...getDuckXiangqiLegalTurns(state)].sort((a, b) =>
      turnKey(a).localeCompare(turnKey(b)),
    )[0]!;
    events.push({ type: 'move-played', at: at++, roomId: ROOM_ID, color, move: first });
    state = applyDuckXiangqiTurn(state, first);
  }
  events.push({ type: 'seat-resigned', at, roomId: ROOM_ID, color: 'red' });
  return events;
}

function gameRecord(overrides: Partial<RecentEveGameRecord> = {}): RecentEveGameRecord {
  return {
    roomId: ROOM_ID,
    variant: DUCK_XIANGQI_SPEC_ID,
    mode: 'pvp',
    result: 'black-wins',
    termination: 'resignation',
    plyCount: MOVE_COUNT,
    startedAt: new Date(1),
    endedAt: new Date(100),
    whiteName: null,
    blackName: null,
    corpusId: null,
    rated: false,
    visibility: 'private',
    participants: [],
    jobId: null,
    gameIndex: null,
    whiteEngineId: null,
    blackEngineId: null,
    timeControl: null,
    initialMs: null,
    incrementMs: null,
    ...overrides,
  };
}

function deps(
  record: RecentEveGameRecord | null,
  events: DuckXiangqiEvent[] | null,
): DuckXiangqiPostgamePersistence {
  return {
    getGameSummary: async () => record,
    loadRoomEvents: async () => events,
  };
}

// ── Happy path ──────────────────────────────────────────────────────────────
test('Duck Xiangqi postgame returns the finished-game envelope with a truth view', async () => {
  const payload = await duckXiangqiPostgameForApi(
    ROOM_ID,
    deps(gameRecord(), finishedGameEvents()),
  );
  assert.ok(payload);
  assert.equal(payload.game.roomId, ROOM_ID);
  assert.equal(payload.game.variant, DUCK_XIANGQI_SPEC_ID);
  assert.equal(payload.game.result, 'black-wins');
  assert.deepEqual(payload.state.status, {
    type: 'finished',
    winner: 'black',
    reason: 'resignation',
  });
  assert.equal(payload.timeline.filter((entry) => entry.type === 'move-played').length, MOVE_COUNT);
  // Open information: one view, from Red's perspective, and it IS `views.truth`.
  assert.equal(payload.view.perspective, 'red');
  assert.deepEqual(payload.views.truth, payload.view);
});

test('Duck Xiangqi postgame timeline carries the whole turn, duck square included', async () => {
  const payload = await duckXiangqiPostgameForApi(
    ROOM_ID,
    deps(gameRecord(), finishedGameEvents()),
  );
  assert.ok(payload);
  const moves = payload.timeline.filter(
    (entry): entry is typeof entry & { move: DuckXiangqiTurn } => entry.type === 'move-played',
  );
  for (const entry of moves) {
    assert.ok(entry.move.from && entry.move.to, 'a turn needs its piece move');
    // None of these scripted turns captures a general, so every one places the
    // duck. A `duckTo: null` here would mean the payload dropped the third
    // field of the turn, which is the whole variant.
    assert.notEqual(entry.move.duckTo, null);
  }
  // The terminal event is projected with a winner, not left raw.
  const resign = payload.timeline.find((entry) => entry.type === 'seat-resigned');
  assert.ok(resign);
  assert.equal(resign.winner, 'black');
});

test('Duck Xiangqi postgame history snapshots every ply, and ply 0 has no duck', async () => {
  const payload = await duckXiangqiPostgameForApi(
    ROOM_ID,
    deps(gameRecord(), finishedGameEvents()),
  );
  assert.ok(payload);
  const truth = payload.history.truth;
  assert.deepEqual(
    truth.map((snapshot) => snapshot.ply),
    Array.from({ length: MOVE_COUNT + 1 }, (_, i) => i),
  );
  // The duck is not on the board before Red's first turn. Every later snapshot
  // must carry it, or the replay board draws a game with no blocker in it.
  assert.equal(truth[0]?.view.duck, undefined);
  for (const snapshot of truth.slice(1)) {
    assert.ok(snapshot.view.duck, `ply ${snapshot.ply} lost the duck`);
  }
});

// ── Not-found paths ─────────────────────────────────────────────────────────
test('Duck Xiangqi postgame returns null for an unfinished game', async () => {
  const events = finishedGameEvents().slice(0, -1); // drop the resignation
  // The analysis route loads its game through this too, so a live game is a 404
  // there and no engine is ever asked about it.
  assert.equal(await duckXiangqiPostgameForApi(ROOM_ID, deps(gameRecord(), events)), null);
});

test('a game still being played has nothing for the analysis engine to read', async (t) => {
  const previous = process.env.MISTBOARD_DUCK_XIANGQI_ENABLED;
  process.env.MISTBOARD_DUCK_XIANGQI_ENABLED = 'true';
  t.after(() => {
    if (previous === undefined) delete process.env.MISTBOARD_DUCK_XIANGQI_ENABLED;
    else process.env.MISTBOARD_DUCK_XIANGQI_ENABLED = previous;
  });
  const created = createTenantRuntimeRoom(duckXiangqiTenant, 'dkx_live', { now: 1 });
  assert.ok(created.ok);
  const room = created.room as NonNullable<
    ReturnType<NonNullable<DuckXiangqiPostgamePersistence['getLiveRoom']>>
  >;
  t.after(() => clearTenantRuntimeTimers(room));
  const append = (event: DuckXiangqiEvent) =>
    appendTenantRuntimeEvent(duckXiangqiTenant, room, { ...event, roomId: room.id });
  // The room's own room-created event is already there; the rest of the scripted game follows.
  const [, ...rest] = finishedGameEvents();
  const live: DuckXiangqiPostgamePersistence = {
    getGameSummary: async () => null,
    loadRoomEvents: async () => null,
    getLiveRoom: () => room,
  };
  for (const event of rest.slice(0, -1)) append(event);
  assert.equal(room.projection.state.status.type, 'playing');
  assert.equal(await duckXiangqiPostgameForApi(room.id, live), null);
  // The same room is there to analyse once it is over.
  append(rest.at(-1)!);
  assert.ok(await duckXiangqiPostgameForApi(room.id, live));
});

test('Duck Xiangqi postgame rejects a record from another variant', async () => {
  const payload = await duckXiangqiPostgameForApi(
    ROOM_ID,
    deps(gameRecord({ variant: 'fortress-xiangqi' }), finishedGameEvents()),
  );
  assert.equal(payload, null);
});

test('Duck Xiangqi postgame returns null when there is no game or event log', async () => {
  assert.equal(await duckXiangqiPostgameForApi(ROOM_ID, deps(null, finishedGameEvents())), null);
  assert.equal(await duckXiangqiPostgameForApi(ROOM_ID, deps(gameRecord(), null)), null);
});

test('Duck Xiangqi postgame rejects an event log belonging to another room', async () => {
  const foreign = finishedGameEvents().map((event) => ({ ...event, roomId: 'dkx_other' }));
  assert.equal(
    await duckXiangqiPostgameForApi(ROOM_ID, deps(gameRecord(), foreign as DuckXiangqiEvent[])),
    null,
  );
});

test('Duck Xiangqi postgame does not require the launch env flag', async () => {
  const previous = process.env.MISTBOARD_DUCK_XIANGQI_ENABLED;
  delete process.env.MISTBOARD_DUCK_XIANGQI_ENABLED;
  try {
    const payload = await duckXiangqiPostgameForApi(
      ROOM_ID,
      deps(gameRecord(), finishedGameEvents()),
    );
    assert.ok(payload);
    assert.equal(payload.game.variant, DUCK_XIANGQI_SPEC_ID);
  } finally {
    if (previous === undefined) delete process.env.MISTBOARD_DUCK_XIANGQI_ENABLED;
    else process.env.MISTBOARD_DUCK_XIANGQI_ENABLED = previous;
  }
});

// ── Computer analysis ───────────────────────────────────────────────────────
// The engine is injected, so these run without an engine process. The duck tokens
// the fake one answers with are the ones both real ones write. Which engine is
// asked, and what it is asked, is duck-xiangqi-analysis.test.ts.

function memoryCache(): DuckXiangqiAnalysisCache & { saved: number } {
  const store = new Map<string, SweepPlyEval[]>();
  const cache = {
    saved: 0,
    get: async (roomId: string, engineId: string, depth: number) =>
      store.get(`${roomId}:${engineId}:${depth}`) ?? null,
    save: async (roomId: string, engineId: string, depth: number, plies: SweepPlyEval[]) => {
      cache.saved += 1;
      store.set(`${roomId}:${engineId}:${depth}`, plies);
    },
  };
  return cache;
}

const scoredPlies = async (moves: string[]): Promise<SweepPlyEval[]> =>
  Array.from({ length: moves.length + 1 }, (_, ply) => ({ ply, cp: 10, mate: null, best: null }));

const oneTurnPayload = {
  timeline: [
    { type: 'move-played', move: { from: 'b3', to: 'e3', duckTo: 'h9' } as DuckXiangqiTurn },
  ],
};

test('analyzeDuckXiangqiPostgame sends FSF duck tokens and stores review keys', async () => {
  const payload = await duckXiangqiPostgameForApi(
    ROOM_ID,
    deps(gameRecord(), finishedGameEvents()),
  );
  assert.ok(payload);
  const turns = payload.timeline.flatMap((entry) =>
    entry.type === 'move-played' && entry.move ? [entry.move] : [],
  );
  let seen: string[] = [];
  const key = duckXiangqiAnalysisKeyInUse();
  const result = await analyzeDuckXiangqiPostgame(payload, key, async (moves) => {
    seen = moves;
    return moves.map((_, ply) => ({
      ply,
      cp: 0,
      mate: null,
      // Answer with the move actually played, in FSF's own spelling.
      best: moves[ply] ?? null,
      pv: moves.slice(ply, ply + 2),
    }));
  });
  // The engine is handed `from to , to duck`; the resign event is not a move.
  assert.deepEqual(
    seen,
    turns.map((turn) => `${turn.from}${turn.to},${turn.to}${turn.duckTo}`),
  );
  assert.equal(result.depth, key.depth);
  assert.equal(result.engineId, key.engineId);
  // And what comes back is keyed as the review tree keys a turn.
  assert.deepEqual(
    result.plies.map((entry) => entry.best),
    turns.map((turn) => `${turn.from}${turn.to}@${turn.duckTo}`),
  );
  assert.deepEqual(result.plies[0]?.pv, [
    `${turns[0]!.from}${turns[0]!.to}@${turns[0]!.duckTo}`,
    `${turns[1]!.from}${turns[1]!.to}@${turns[1]!.duckTo}`,
  ]);
});

test('resolveDuckXiangqiAnalysis computes once, then serves the cache', async () => {
  const cache = memoryCache();
  let calls = 0;
  const counted = async (moves: string[]) => {
    calls += 1;
    return scoredPlies(moves);
  };
  const first = await resolveDuckXiangqiAnalysis('dkx-miss', oneTurnPayload, {
    cache,
    analyze: counted,
  });
  assert.equal(first?.plies.length, 2);
  assert.equal(cache.saved, 1);
  const again = await resolveDuckXiangqiAnalysis('dkx-miss', oneTurnPayload, {
    cache,
    analyze: counted,
  });
  assert.deepEqual(again?.plies, first?.plies);
  assert.equal(calls, 1);
});

test('resolveDuckXiangqiAnalysis with computeIfMissing=false never starts the engine', async () => {
  const cache = memoryCache();
  const miss = await resolveDuckXiangqiAnalysis('dkx-ro', oneTurnPayload, {
    cache,
    analyze: async () => assert.fail('a cache read must not search'),
    computeIfMissing: false,
  });
  assert.equal(miss, null);
});

test('resolveDuckXiangqiAnalysis never caches a scoreless sweep', async () => {
  const cache = memoryCache();
  const vacuous = async (moves: string[]): Promise<SweepPlyEval[]> =>
    Array.from({ length: moves.length + 1 }, (_, ply) => ({
      ply,
      cp: null,
      mate: null,
      best: null,
    }));
  await assert.rejects(
    resolveDuckXiangqiAnalysis('dkx-vacuous', oneTurnPayload, { cache, analyze: vacuous }),
    VacuousAnalysisError,
  );
  assert.equal(cache.saved, 0);
});

test('Duck Xiangqi analysis endpoints are routed and gated like the other variants', async () => {
  const previous = process.env.MISTBOARD_DUCK_XIANGQI_ENABLED;
  const path = '/api/duck-xiangqi/games/dkx_missing/analysis';
  async function call(method: string): Promise<number> {
    let status = 0;
    const response = {
      writeHead(code: number) {
        status = code;
        return this;
      },
      end() {},
      setHeader() {},
    } as unknown as ServerResponse;
    const handled = await tryHandle(
      {} as HttpApiContext,
      { method, headers: {}, socket: { remoteAddress: '127.0.0.1' } } as unknown as IncomingMessage,
      response,
      path,
      new URL(path, 'http://localhost'),
    );
    assert.equal(handled, true, `${method} ${path} is handled`);
    return status;
  }
  try {
    process.env.MISTBOARD_DUCK_XIANGQI_ENABLED = 'true';
    assert.equal(await call('GET'), 404, 'an unknown game has no analysis');
    assert.equal(await call('DELETE'), 405);
    delete process.env.MISTBOARD_DUCK_XIANGQI_ENABLED;
    assert.equal(await call('GET'), 404, 'off with the launch flag');
  } finally {
    if (previous === undefined) delete process.env.MISTBOARD_DUCK_XIANGQI_ENABLED;
    else process.env.MISTBOARD_DUCK_XIANGQI_ENABLED = previous;
  }
});
