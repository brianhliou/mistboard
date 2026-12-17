import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import {
  createFFQBanqiSetup,
  FFQ_BANQI_LADDER,
  ffqBanqiSeatToMove,
  getFFQBanqiLegalMoves,
} from '@mistboard/game';
import { knownEngineIds, loadEngine } from './engine-registry.js';
import { FFQ_BANQI_RESEARCH_NODES } from './ffq-banqi-analysis.js';
import * as engine from './ffq-banqi-engine.js';
import { ffqBanqiEveAdapter } from './ffq-banqi-eve-adapter.js';
import { type FFQBanqiEvent, ffqBanqiTenant } from './ffq-banqi-tenant.js';
import { seededUnitRng } from './jieqi-eve-adapter.js';
import * as live from './server-ffq-banqi-engine.js';
import { playVariantEngineGame } from './variant-eve.js';
import { eveAdapterFor } from './variant-eve-registry.js';
import { applyTenantEvent, createTenantRuntimeRoomFromEvents } from './variant-tenant/runtime.js';

const L1 = 'misty-ffq-banqi-level-1';
const L2 = 'misty-ffq-banqi-level-2';
const REAL_ENGINE = process.env.MISTBOARD_FFQ_BANQI_ENGINE_PATH;
function roomFor(engineId = L2) {
  const events: FFQBanqiEvent[] = [
    {
      type: 'room-created',
      at: 1,
      roomId: 'ffq_ladder',
      gameSpecId: 'ffq-banqi',
      setup: createFFQBanqiSetup(seededUnitRng(809n)),
    },
    { type: 'seat-assigned', at: 2, roomId: 'ffq_ladder', clientId: engineId, seat: 'red' },
    { type: 'seat-assigned', at: 3, roomId: 'ffq_ladder', clientId: 'human', seat: 'black' },
  ];
  const created = createTenantRuntimeRoomFromEvents(ffqBanqiTenant, events);
  assert.ok(created.ok);
  return created.room as live.FFQBanqiEngineRoom;
}
function contextFor(room: live.FFQBanqiEngineRoom) {
  return {
    appendEvent: async (_room: live.FFQBanqiEngineRoom, event: FFQBanqiEvent) => {
      room.projection = applyTenantEvent(ffqBanqiTenant, room.projection, event);
      room.events.push(event);
      return room.events.length;
    },
    broadcastEventAppended: () => {},
  } as unknown as Parameters<typeof live.playFFQBanqiEngineMoveIfReady>[0];
}

test('FFQ provisional tiers are registered and rateable; unknown IDs fail closed', () => {
  // Seven classical levels; L7 is the full 1M-node search (decided 2026-12-03).
  assert.deepEqual(
    engine.FFQ_BANQI_PLAYABLE_ENGINES.map((t) => [t.id, t.level, t.nodes, t.movetimeCapMs]),
    [
      ['misty-ffq-banqi-level-1', 1, 0, 3000],
      ['misty-ffq-banqi-level-2', 2, 128, 3000],
      ['misty-ffq-banqi-level-3', 3, 512, 3000],
      ['misty-ffq-banqi-level-4', 4, 2000, 3000],
      ['misty-ffq-banqi-classical-level-5', 5, 6000, 3000],
      ['misty-ffq-banqi-classical-level-6', 6, 18000, 3000],
      ['misty-ffq-banqi-classical-level-7', 7, 1000000, 8000],
    ],
  );
  assert.deepEqual(
    engine.FFQ_BANQI_PLAYABLE_ENGINES.map((t) => t.id),
    FFQ_BANQI_LADDER.map((rung) => rung.id),
  );
  assert.equal(engine.FFQ_BANQI_STRONGEST_ENGINE_ID, 'misty-ffq-banqi-classical-level-7');
  assert.ok(engine.FFQ_BANQI_PLAYABLE_ENGINES.every((t) => t.level <= 7 && !t.retired));
  assert.equal(eveAdapterFor('ffq-banqi'), ffqBanqiEveAdapter);
  assert.equal(ffqBanqiEveAdapter.randomEngineId, L1);
  for (const tier of engine.FFQ_BANQI_PLAYABLE_ENGINES) {
    assert.ok(knownEngineIds().includes(tier.id));
    assert.equal(loadEngine(tier.id).gameSpecId, 'ffq-banqi');
    assert.ok(ffqBanqiEveAdapter.tierFor(tier.id));
    assert.equal(
      engine.ffqBanqiEngineVersion(tier.id),
      tier.level === 7 ? '0.1.0 · full-20261217' : '0.1.0',
    );
  }
  assert.equal(engine.ffqBanqiEngineTierFor('misty-three-kingdoms-banqi-level-4'), null);
  assert.equal(ffqBanqiEveAdapter.tierFor('unknown'), null);
  assert.equal(engine.ffqBanqiEngineAvailable('unknown'), false);
});

test('FFQ level 7 runs the analysis re-search at full strength, with a backstop that lets it finish', async () => {
  const l7 = engine.ffqBanqiEngineTierFor('misty-ffq-banqi-classical-level-7')!;
  // The review's deeper search: 1M nodes, about 1.3 s on a Mac.
  assert.equal(l7.nodes, FFQ_BANQI_RESEARCH_NODES);
  assert.equal(l7.movetimeCapMs, 8000);
  assert.equal(ffqBanqiEveAdapter.tierFor(l7.id)?.movetimeMs, 8000);
  assert.equal(
    loadEngine(l7.id).playSignature,
    'misty-ffq-banqi-classical-level-7-0.1.0-nodes-1000000-ms-8000',
  );
  // Every lower rung keeps its 3 s cap.
  for (const tier of engine.FFQ_BANQI_PLAYABLE_ENGINES.slice(0, -1))
    assert.equal(tier.movetimeCapMs, 3000, tier.id);
  // An untimed live move hands the engine the tier's backstop, not the shared 3 s.
  const room = roomFor(l7.id);
  let sent: { nodes: number; movetimeCapMs: number } | null = null;
  await live.playFFQBanqiEngineMoveIfReady(contextFor(room), room, async (request) => {
    sent = { nodes: request.nodes, movetimeCapMs: request.movetimeCapMs };
    return {
      protocolVersion: '1',
      gameId: request.gameId,
      sessionId: request.sessionId,
      move: request.legalMoves[0]!,
    };
  });
  assert.deepEqual(sent, { nodes: 1_000_000, movetimeCapMs: 8000 });
});

test('FFQ levels 7, 6 and 5 may think past their caps only when the clock asks; lower rungs never do', () => {
  const state = roomFor('misty-ffq-banqi-classical-level-7').projection.state;
  // A long-clock budget of 10 s reaches level 7 (the top rung, 3x its 8 s cap, held to 10 s) ...
  const top = live.ffqBanqiTierRequestFor(state, 'misty-ffq-banqi-classical-level-7', 10_000);
  assert.deepEqual([top.nodes, top.movetimeCapMs], [1_000_000, 10_000]);
  // ... level 6 reaches 2x its 3 s cap and level 5 1.5x, with their node budgets unchanged ...
  const sixth = live.ffqBanqiTierRequestFor(state, 'misty-ffq-banqi-classical-level-6', 10_000);
  const fifth = live.ffqBanqiTierRequestFor(state, 'misty-ffq-banqi-classical-level-5', 10_000);
  assert.equal(sixth.movetimeCapMs, 6000);
  assert.equal(fifth.movetimeCapMs, 4500);
  assert.equal(
    sixth.nodes,
    live.ffqBanqiTierRequestFor(state, 'misty-ffq-banqi-classical-level-6', 1000).nodes,
  );
  // ... while level 4 and the retired level 8 stay clamped to their 3 s cap.
  for (const id of ['misty-ffq-banqi-level-4', 'misty-ffq-banqi-level-8']) {
    assert.equal(live.ffqBanqiTierRequestFor(state, id, 10_000).movetimeCapMs, 3000, id);
  }
});

test('FFQ retired eight-level rungs still resolve at the level and search they were played at', () => {
  // Engine-version rows, participant rows and live rooms name these ids; none
  // may change meaning, and no id is reused with a new node count.
  assert.deepEqual(
    engine.FFQ_BANQI_RETIRED_ENGINES.map((t) => [t.id, t.level, t.nodes, t.evaluation]),
    [
      ['misty-ffq-banqi-level-5', 5, 5000, 'classical'],
      ['misty-ffq-banqi-level-6', 6, 10000, 'classical'],
      ['misty-ffq-banqi-level-7', 7, 25000, 'classical'],
      ['misty-ffq-banqi-level-8', 8, 50000, 'classical'],
    ],
  );
  const playableIds = new Set(engine.FFQ_BANQI_PLAYABLE_ENGINES.map((t) => t.id));
  for (const tier of engine.FFQ_BANQI_RETIRED_ENGINES) {
    assert.ok(!playableIds.has(tier.id), tier.id);
    assert.equal(engine.ffqBanqiEngineTierFor(tier.id), tier);
    assert.equal(engine.isFFQBanqiEngineClientId(tier.id), true);
    assert.equal(engine.isFFQBanqiLadderEngineId(tier.id), false);
    assert.equal(engine.ffqBanqiEngineDisplayName(tier.id), `Misty Level ${tier.level}`);
    assert.equal(engine.ffqBanqiEngineVersion(tier.id), '0.1.0');
    assert.ok(ffqBanqiEveAdapter.tierFor(tier.id));
    // The registry signature is unchanged, so existing engine-version rows still match.
    const def = loadEngine(tier.id);
    assert.equal(def.gameSpecId, 'ffq-banqi');
    assert.equal(def.configHash, `${tier.id}-0.1.0-nodes-${tier.nodes}-ms-3000`);
    // A room seated before the re-level keeps searching at its old budget.
    const request = live.ffqBanqiTierRequestFor(roomFor(tier.id).projection.state, tier.id, 50);
    assert.equal(request.nodes, tier.nodes);
  }
  const old8 = roomFor('misty-ffq-banqi-level-8');
  assert.equal(live.ffqBanqiEngineSeatFor(old8), 'red');
  for (const tier of engine.FFQ_BANQI_PLAYABLE_ENGINES) {
    assert.equal(engine.isFFQBanqiLadderEngineId(tier.id), true);
  }
  assert.equal(engine.isFFQBanqiLadderEngineId('misty-ffq-banqi-classical-level-8'), false);
  assert.equal(engine.ffqBanqiEngineTierFor('misty-ffq-banqi-classical-level-8'), null);
});

test('FFQ an in-progress game against old level 8 keeps playing after the re-level', async () => {
  const room = roomFor('misty-ffq-banqi-level-8');
  let nodes = 0;
  await live.playFFQBanqiEngineMoveIfReady(contextFor(room), room, async (request) => {
    nodes = request.nodes;
    return {
      protocolVersion: '1',
      gameId: request.gameId,
      sessionId: request.sessionId,
      move: request.legalMoves[0]!,
    };
  });
  assert.equal(nodes, 50000);
  assert.equal(room.projection.state.ply, 1);
  assert.equal(room.projection.state.status.type, 'playing');
});

test('FFQ UCI mapping uses four files and zero-based ranks, including every flip', () => {
  for (let from = 0; from < 32; from++)
    for (let to = 0; to < 32; to++) {
      const move = { from, to };
      assert.deepEqual(engine.uciToFFQBanqiMove(engine.ffqBanqiMoveToUci(move)), move);
    }
  assert.equal(engine.ffqBanqiMoveToUci({ from: 6, to: 6 }), 'c1c1');
  for (const invalid of ['a1e1', 'a0a8', 'a0a0extra', '(none)'])
    assert.equal(engine.uciToFFQBanqiMove(invalid), null);
});

test('FFQ binary resolution rejects missing, non-executable, directory and unknown paths; L1 needs no binary', async () => {
  const dir = mkdtempSync('/tmp/ffq-availability-');
  const saved = process.env.MISTBOARD_FFQ_BANQI_ENGINE_PATH;
  try {
    const file = join(dir, 'not-executable');
    writeFileSync(file, 'fixture');
    chmodSync(file, 0o600);
    for (const path of [join(dir, 'missing'), dir, file]) {
      process.env.MISTBOARD_FFQ_BANQI_ENGINE_PATH = path;
      assert.equal(engine.ffqBanqiEnginePath(), null);
      assert.equal(engine.ffqBanqiEngineAvailable(L2), false);
      assert.equal(ffqBanqiEveAdapter.available?.(), false);
      assert.equal(engine.ffqBanqiEngineAvailable(L1), true);
    }
    const room = roomFor(L1);
    await live.playFFQBanqiEngineMoveIfReady(
      contextFor(room),
      room,
      async () => assert.fail('L1 spawned a process'),
      () => 0,
    );
    assert.equal(room.projection.state.ply, 1);
    await assert.rejects(
      engine.ffqBanqiLiveEngineMove(
        live.ffqBanqiTierRequestFor(roomFor().projection.state, L2, 50),
      ),
      /FFQ banqi engine unavailable/,
    );
    const failed = roomFor();
    await live.playFFQBanqiEngineMoveIfReady(contextFor(failed), failed);
    assert.deepEqual(failed.projection.state.status, {
      type: 'finished',
      winner: 'black',
      reason: 'resignation',
    });
  } finally {
    if (saved === undefined) delete process.env.MISTBOARD_FFQ_BANQI_ENGINE_PATH;
    else process.env.MISTBOARD_FFQ_BANQI_ENGINE_PATH = saved;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('FFQ rejects illegal/correlation-mismatched responses and discards stale searches', async () => {
  for (const wrongId of [false, true]) {
    const room = roomFor();
    let calls = 0;
    await live.playFFQBanqiEngineMoveIfReady(contextFor(room), room, async (request) => {
      calls++;
      return {
        protocolVersion: '1',
        gameId: wrongId ? 'other-game' : request.gameId,
        sessionId: request.sessionId,
        move: wrongId ? request.legalMoves[0]! : { from: 99, to: 99 },
      };
    });
    assert.equal(calls, 2);
    assert.equal(room.projection.state.status.type, 'finished');
  }
  const room = roomFor();
  const ctx = contextFor(room);
  await live.playFFQBanqiEngineMoveIfReady(ctx, room, async (request) => {
    await ctx.appendEvent(room, { type: 'seat-resigned', at: 10, roomId: room.id, color: 'black' });
    return {
      protocolVersion: '1',
      gameId: request.gameId,
      sessionId: request.sessionId,
      move: request.legalMoves[0]!,
    };
  });
  assert.equal(room.projection.state.ply, 0);
  assert.equal(room.events.at(-1)?.type, 'seat-resigned');
});

test('FFQ all native search levels answer legal moves through EngineTurnRequest/Response', {
  skip: !REAL_ENGINE,
}, async () => {
  for (const tier of engine.FFQ_BANQI_PLAYABLE_ENGINES.slice(1)) {
    const room = roomFor(tier.id);
    const request = live.ffqBanqiTierRequestFor(room.projection.state, tier.id, 500);
    assert.deepEqual(engine.buildFFQBanqiEngineCommands(request), [
      'uci',
      'ucinewgame',
      'isready',
      `position fen ${request.position.fen}`,
      `go nodes ${tier.nodes} movetime 500`,
    ]);
    const response = await engine.ffqBanqiLiveEngineMove(request);
    assert.equal(response.gameId, request.gameId);
    assert.ok(
      request.legalMoves.some((m) => m.from === response.move.from && m.to === response.move.to),
    );
  }
});

test('FFQ full PvE game uses live lifecycle and real binary until a kernel ending', {
  skip: !REAL_ENGINE,
  timeout: 120000,
}, async (t) => {
  const room = roomFor('misty-ffq-banqi-level-4');
  const ctx = contextFor(room);
  const rng = seededUnitRng(123n);
  let botMoves = 0;
  while (room.projection.state.status.type === 'playing' && room.projection.state.ply < 1000) {
    const before = room.projection.state;
    if (ffqBanqiSeatToMove(before) === 'red') {
      await live.playFFQBanqiEngineMoveIfReady(ctx, room);
      botMoves++;
      assert.equal(
        room.projection.state.ply,
        before.ply + 1,
        'bot must play, not resign on engine failure',
      );
    } else {
      const legal = getFFQBanqiLegalMoves(before);
      const move = legal[Math.floor(rng() * legal.length)]!;
      await ctx.appendEvent(room, {
        type: 'move-played',
        at: Date.now(),
        roomId: room.id,
        color: 'black',
        move,
      });
    }
  }
  const state = room.projection.state;
  assert.equal(state.status.type, 'finished');
  assert.ok(
    state.status.type === 'finished' &&
      ['hp', 'no-progress', 'no-legal-move'].includes(state.status.reason),
  );
  t.diagnostic(JSON.stringify({ ply: state.ply, botMoves, hp: state.hp, status: state.status }));
});

test('FFQ EvE native ladder completes a rateable game through the shared adapter', {
  skip: !REAL_ENGINE,
  timeout: 120000,
}, async (t) => {
  const result = await playVariantEngineGame(ffqBanqiEveAdapter, {
    roomId: 'ffq_eve_809',
    firstEngineId: 'misty-ffq-banqi-level-4',
    secondEngineId: L1,
    maxPlies: 1000,
    openingPolicy: { seed: '809' },
    rng: seededUnitRng(123n),
  });
  assert.equal(result.status, 'completed');
  assert.ok(['hp', 'no-progress', 'no-legal-move'].includes(result.termination));
  t.diagnostic(
    JSON.stringify({
      eveResult: result.result,
      ply: result.plyCount,
      termination: result.termination,
    }),
  );
});
