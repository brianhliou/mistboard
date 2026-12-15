import assert from 'node:assert/strict';
import test from 'node:test';
import { xiangqiMoveToPikafishUci } from '@mistboard/game';
import { type XiangqiPostgamePersistence, xiangqiPostgameForApi } from './routes/xiangqi-games.js';
import { playVariantEngineGame } from './variant-eve.js';
import { replayTenantEvents } from './variant-tenant/runtime.js';
import { playXiangqiEngineGame, type XiangqiGameMoveProvider } from './xiangqi-engine-game.js';
import { xiangqiEveAdapter } from './xiangqi-eve-adapter.js';
import type { XiangqiEvent } from './xiangqi-runtime.js';
import { xiangqiTenant } from './xiangqi-tenant.js';

test('plays a kernel-validated standard-Xiangqi engine game to its ply cap', async () => {
  const seen: Array<{ engineId: string; historyLength: number }> = [];
  const result = await playXiangqiEngineGame({
    roomId: 'eve_xiangqi_test',
    redEngineId: 'pikafish-xiangqi-level-1',
    blackEngineId: 'pikafish-xiangqi-level-2',
    maxPlies: 4,
    startedAt: 1_000,
    moveProvider: async ({ engineId, history, legalMoves }) => {
      seen.push({ engineId, historyLength: history.length });
      return xiangqiMoveToPikafishUci(legalMoves[0]!);
    },
  });

  assert.equal(result.status, 'completed');
  assert.equal(result.result, 'draw');
  assert.equal(result.termination, 'truncated');
  assert.equal(result.plyCount, 4);
  assert.deepEqual(seen, [
    { engineId: 'pikafish-xiangqi-level-1', historyLength: 0 },
    { engineId: 'pikafish-xiangqi-level-2', historyLength: 1 },
    { engineId: 'pikafish-xiangqi-level-1', historyLength: 2 },
    { engineId: 'pikafish-xiangqi-level-2', historyLength: 3 },
  ]);
  assert.equal(result.events.filter((event) => event.type === 'move-played').length, 4);
});

test('fails closed when an engine returns a non-kernel-legal move', async () => {
  const result = await playXiangqiEngineGame({
    roomId: 'eve_xiangqi_bad_move',
    redEngineId: 'pikafish-xiangqi-level-1',
    blackEngineId: 'pikafish-xiangqi-level-2',
    maxPlies: 4,
    moveProvider: async () => 'a0a0',
  });

  assert.equal(result.status, 'aborted');
  assert.equal(result.result, null);
  assert.equal(result.termination, 'engine-failure');
  assert.equal(result.plyCount, 0);
});

test('accepts Fairy-Stockfish and mixed-family standard-Xiangqi profiles', async () => {
  const seen: string[] = [];
  const result = await playXiangqiEngineGame({
    roomId: 'eve_xiangqi_mixed_engines',
    redEngineId: 'fairy-stockfish-xiangqi-level-4',
    blackEngineId: 'pikafish-xiangqi-level-1',
    maxPlies: 2,
    moveProvider: async ({ engineId, legalMoves }) => {
      seen.push(engineId);
      return xiangqiMoveToPikafishUci(legalMoves[0]!);
    },
  });

  assert.equal(result.status, 'completed');
  assert.deepEqual(seen, ['fairy-stockfish-xiangqi-level-4', 'pikafish-xiangqi-level-1']);
});

test('paired opening seeds produce the same prefix across swapped engines', async () => {
  const play = (redEngineId: string, blackEngineId: string) =>
    playXiangqiEngineGame({
      roomId: `eve_${redEngineId}`,
      redEngineId,
      blackEngineId,
      maxPlies: 6,
      openingPolicy: { kind: 'random_first_n_plies', n: 6, seed: '20260710' },
      moveProvider: async () => {
        throw new Error('the engine must not be called inside the forced opening');
      },
    });
  const [first, swapped] = await Promise.all([
    play('pikafish-xiangqi-level-1', 'pikafish-xiangqi-level-3'),
    play('pikafish-xiangqi-level-3', 'pikafish-xiangqi-level-1'),
  ]);
  const uci = (result: Awaited<ReturnType<typeof play>>) =>
    result.events
      .filter((event) => event.type === 'move-played')
      .map((event) => xiangqiMoveToPikafishUci(event.move));
  assert.deepEqual(uci(first), uci(swapped));
});

// #1109: a capped game used to stop with its last move, so its stored log
// replayed to a playing game and the postgame route 404'd it. The runner now
// closes it with the server-authored tournament-cap draw before returning.
function persistedStore() {
  const persisted: Array<{ seq: number; event: XiangqiEvent }> = [];
  return {
    persisted,
    onEvent: async (event: XiangqiEvent, seq: number) => {
      persisted.push({ seq, event });
    },
  };
}

const firstLegal: XiangqiGameMoveProvider = async ({ legalMoves }) =>
  xiangqiMoveToPikafishUci(legalMoves[0]!);

test('a small-cap game is persisted as a tournament-cap draw the game API can read', async () => {
  const roomId = 'eve_xiangqi_small_cap';
  const store = persistedStore();
  const result = await playXiangqiEngineGame({
    roomId,
    redEngineId: 'pikafish-xiangqi-level-1',
    blackEngineId: 'pikafish-xiangqi-level-2',
    maxPlies: 4,
    startedAt: 1_000,
    moveProvider: firstLegal,
    onEvent: store.onEvent,
  });

  assert.equal(result.status, 'completed');
  assert.equal(result.result, 'draw');
  assert.equal(result.termination, 'truncated');
  assert.equal(xiangqiTenant.persistence.termination('tournament-cap'), 'truncated');
  assert.equal(result.plyCount, 4);
  const last = result.events.at(-1)!;
  assert.deepEqual(last, { type: 'game-tournament-capped', at: last.at, roomId });
  assert.deepEqual(
    store.persisted.map(({ event }) => event),
    result.events,
  );
  const stored = store.persisted.map(({ event }) => event);
  assert.deepEqual(replayTenantEvents(xiangqiTenant, stored).state.status, {
    type: 'finished',
    winner: null,
    reason: 'tournament-cap',
  });

  const payload = await xiangqiPostgameForApi(roomId, {
    isPersistenceEnabled: () => true,
    getGameSummary: async () => eveGameRecord(roomId, result.plyCount),
    loadRoomEvents: async () => stored,
  });
  assert.ok(payload, 'the capped game is readable through the xiangqi game API');
  assert.deepEqual(payload.state.status, {
    type: 'finished',
    winner: null,
    reason: 'tournament-cap',
  });
  assert.equal(payload.game.termination, 'truncated');
  assert.equal(payload.timeline.filter((entry) => entry.type === 'move-played').length, 4);
  assert.equal(payload.history.truth.length, 5);
});

test('a zero cap closes the game before any engine is asked', async () => {
  const store = persistedStore();
  const result = await playXiangqiEngineGame({
    roomId: 'eve_xiangqi_zero_cap',
    redEngineId: 'pikafish-xiangqi-level-1',
    blackEngineId: 'pikafish-xiangqi-level-2',
    maxPlies: 0,
    moveProvider: async () => {
      throw new Error('no move is asked for at a zero ply cap');
    },
    onEvent: store.onEvent,
  });
  assert.equal(result.status, 'completed');
  assert.equal(result.termination, 'truncated');
  assert.equal(result.plyCount, 0);
  assert.deepEqual(
    result.events.map((event) => event.type),
    ['room-created', 'seat-assigned', 'seat-assigned', 'game-tournament-capped'],
  );
  assert.deepEqual(
    store.persisted.map(({ seq }) => seq),
    [0, 1, 2, 3],
  );
});

test('a forced opening that reaches the cap is closed by the cap event', async () => {
  const store = persistedStore();
  const result = await playXiangqiEngineGame({
    roomId: 'eve_xiangqi_opening_cap',
    redEngineId: 'pikafish-xiangqi-level-1',
    blackEngineId: 'pikafish-xiangqi-level-3',
    maxPlies: 4,
    openingPolicy: { kind: 'random_first_n_plies', n: 6, seed: '20260710' },
    moveProvider: async () => {
      throw new Error('the engine must not be called inside the forced opening');
    },
    onEvent: store.onEvent,
  });
  assert.equal(result.status, 'completed');
  assert.equal(result.plyCount, 4);
  assert.deepEqual(
    result.events.slice(3).map((event) => event.type),
    ['move-played', 'move-played', 'move-played', 'move-played', 'game-tournament-capped'],
  );
  assert.equal(store.persisted.length, result.events.length);
});

test('the cap event is persisted last, in order, before the game result returns', async () => {
  const log: string[] = [];
  let release!: () => void;
  const capWritten = new Promise<void>((resolve) => {
    release = resolve;
  });
  const game = playXiangqiEngineGame({
    roomId: 'eve_xiangqi_cap_order',
    redEngineId: 'pikafish-xiangqi-level-1',
    blackEngineId: 'pikafish-xiangqi-level-2',
    maxPlies: 2,
    moveProvider: firstLegal,
    onEvent: async (event, seq) => {
      log.push(`${seq}:${event.type}`);
      if (event.type === 'game-tournament-capped') await capWritten;
    },
  }).then((result) => {
    log.push('returned');
    return result;
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(log.at(-1), '5:game-tournament-capped', 'the result waits on the cap write');
  release();
  const result = await game;
  assert.deepEqual(log, [
    '0:room-created',
    '1:seat-assigned',
    '2:seat-assigned',
    '3:move-played',
    '4:move-played',
    '5:game-tournament-capped',
    'returned',
  ]);
  assert.equal(result.events.length, 6);
});

test('an engine failure aborts without a cap event, even on the last allowed ply', async () => {
  for (const failAt of [0, 3]) {
    const store = persistedStore();
    const result = await playXiangqiEngineGame({
      roomId: `eve_xiangqi_cap_failure_${failAt}`,
      redEngineId: 'pikafish-xiangqi-level-1',
      blackEngineId: 'pikafish-xiangqi-level-2',
      maxPlies: 4,
      moveProvider: async (request) =>
        request.history.length === failAt ? null : firstLegal(request),
      onEvent: store.onEvent,
    });
    assert.equal(result.status, 'aborted');
    assert.equal(result.termination, 'engine-failure');
    assert.equal(result.plyCount, failAt);
    assert.ok(result.events.every((event) => event.type !== 'game-tournament-capped'));
    assert.ok(store.persisted.every(({ event }) => event.type !== 'game-tournament-capped'));
  }
});

test('a tenant without a tournament-cap ending keeps the bare truncated log', async () => {
  const { finishTournamentCap: _cap, ...rules } = xiangqiTenant.rules;
  const result = await playVariantEngineGame(
    { ...xiangqiEveAdapter, tenant: { ...xiangqiTenant, rules } },
    {
      roomId: 'eve_xiangqi_no_cap_support',
      firstEngineId: 'pikafish-xiangqi-level-1',
      secondEngineId: 'pikafish-xiangqi-level-2',
      maxPlies: 2,
      moveProvider: firstLegal,
    },
  );
  assert.equal(result.termination, 'truncated');
  assert.equal(result.events.at(-1)?.type, 'move-played');
});

function eveGameRecord(roomId: string, plyCount: number) {
  return {
    roomId,
    variant: 'xiangqi',
    mode: 'eve',
    result: 'draw',
    termination: 'truncated',
    plyCount,
    startedAt: new Date(1_000),
    endedAt: new Date(2_000),
    rated: false,
    visibility: 'link',
    initialMs: null,
    incrementMs: null,
    participants: [],
    whiteName: 'Pikafish L1',
    blackName: 'Pikafish L2',
  } as unknown as Awaited<ReturnType<XiangqiPostgamePersistence['getGameSummary']>>;
}
