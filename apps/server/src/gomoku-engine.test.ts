import assert from 'node:assert/strict';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { afterEach, test } from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';
import {
  applyGomokuRoomMove,
  createGomokuRoomState,
  GOMOKU_OPENINGS,
  type GomokuColor,
  type GomokuMove,
  type GomokuRoomState,
  parseRapfiOutput,
  RAPFI_LEVELS,
  rapfiGameSeed,
  rapfiPlySeed,
  selectRapfiMove,
} from '@mistboard/game';
import {
  type GomokuEngineContext,
  type GomokuMoveProvider,
  gomokuLiveEngineMove,
  playGomokuEngineMoveIfReady,
  RAPFI_MIN_RETRY_START_TIMEOUT_MS,
  RAPFI_MOVE_OVERHEAD_MS,
  RAPFI_RETRY_START_TIMEOUT_MS,
  RAPFI_START_TIMEOUT_MS,
  rapfiRetryStartTimeoutMs,
  scheduleGomokuEngineMove,
} from './gomoku-engine.js';
import { gomokuWs } from './gomoku-registration.js';
import { type GomokuRuntimeRoom, gomokuTenant } from './gomoku-tenant.js';
import { logger } from './obs.js';
import { aggregateEnginePoolStats } from './uci-engine-harness.js';
import { buildTenantGameSummary } from './variant-tenant/events.js';
import { resumeTenantRoom } from './variant-tenant/lifecycle.js';
import {
  appendTenantRuntimeEvent,
  createTenantClock,
  createTenantRuntimeRoom,
  createTenantRuntimeRoomFromEvents,
  tenantPauseEventFor,
} from './variant-tenant/runtime.js';
import { clearTenantRuntimeTimers, createTenantWsRuntime } from './variant-tenant/ws.js';

// Recorded structured INFO layout from the pinned 1387d11 build. Distinct
// candidates expose the seeded selection policy; MESSAGE text is not evidence.
const recorded =
  [414, 80, 0]
    .map(
      (score, pv) => `INFO PV ${pv}
INFO NUMPV 3
INFO DEPTH 11
INFO SELDEPTH 10
INFO NODES 2470
INFO TOTALNODES 4370
INFO TOTALTIME 48
INFO SPEED 91041
INFO EVAL ${score}
INFO WINRATE 0.887953
INFO BESTLINE ${5 + pv},6
INFO PV DONE`,
    )
    .join('\n') + '\nMESSAGE Eval 999 | A1\n5,6';

function fakeEngine(
  options: {
    output?: string;
    hang?: 'spawn' | 'init' | 'search';
    /** The first N processes never answer START; later ones do (#1454). */
    hangStarts?: number;
    delayMs?: number;
    reapMs?: number;
    ignoreEnd?: boolean;
  } = {},
) {
  const commands: string[][] = [];
  const kills: string[] = [];
  let active = 0;
  let peak = 0;
  let closed = 0;
  const spawnProcess = () => {
    peak = Math.max(peak, ++active);
    const lines: string[] = [];
    commands.push(lines);
    const hangStart =
      options.hang === 'spawn' ||
      options.hang === 'init' ||
      commands.length <= (options.hangStarts ?? 0);
    const child = new EventEmitter();
    // A real child reports 'spawn' once the OS has started it, before any output.
    if (options.hang !== 'spawn') queueMicrotask(() => child.emit('spawn'));
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    let reaping = false;
    const close = () => {
      if (reaping) return;
      reaping = true;
      setTimeout(() => {
        active--;
        closed++;
        stdout.end();
        stderr.end();
        child.emit('close', 0, null);
      }, options.reapMs ?? 0);
    };
    const reply = () => {
      if (options.hang === 'search') return;
      setTimeout(() => {
        const output = `${options.output ?? recorded}\n`;
        stdout.write(output.slice(0, 17));
        stdout.write(output.slice(17));
      }, options.delayMs ?? 0);
    };
    let board = '';
    const stdin = new Writable({
      write(chunk, _encoding, done) {
        for (const line of chunk.toString().trimEnd().split('\n')) {
          lines.push(line);
          if (line === 'START 15' && !hangStart) queueMicrotask(() => stdout.write('OK\n'));
          if (line === 'BOARD' || line === 'YXBOARD') board = line;
          if (
            line.startsWith('YXNBEST ') ||
            line === 'BEGIN' ||
            (line === 'DONE' && board === 'BOARD')
          )
            reply();
          if (line === 'END' && !options.ignoreEnd) queueMicrotask(close);
        }
        done();
      },
    });
    return Object.assign(child, {
      stdin,
      stdout,
      stderr,
      kill(signal: string) {
        kills.push(signal);
        close();
        return true;
      },
    }) as unknown as ChildProcessWithoutNullStreams;
  };
  return { spawnProcess, commands, kills, counts: () => ({ active, peak, closed }) };
}

const rooms: GomokuRuntimeRoom[] = [];
const cap = process.env.RAPFI_MAX_PROCESSES;
const totalCap = process.env.MISTBOARD_ENGINE_MAX_PROCESSES;
afterEach(() => {
  for (const room of rooms.splice(0)) clearTenantRuntimeTimers(room);
  if (cap === undefined) delete process.env.RAPFI_MAX_PROCESSES;
  else process.env.RAPFI_MAX_PROCESSES = cap;
  if (totalCap === undefined) delete process.env.MISTBOARD_ENGINE_MAX_PROCESSES;
  else process.env.MISTBOARD_ENGINE_MAX_PROCESSES = totalCap;
});

// A bot that gives no usable move loses to the person, with the failure named.
function assertBotLost(room: Parameters<typeof gomokuWs.handleConnection>[3]) {
  const status = room.projection.state.status;
  assert.equal(status.type, 'finished');
  const summary = buildTenantGameSummary(gomokuTenant, room);
  assert.equal(summary.termination, 'engine-failure');
  assert.equal(summary.result, status.winner === 'black' ? 'black-wins' : 'white-wins');
  assert.equal(room.projection.seats[status.winner as GomokuColor], 'human-player');
  assert.equal(summary.abortedAs, undefined);
}

function fixture(
  seat: GomokuColor = 'black',
  level: number | 'strongest' = 1,
  state?: GomokuRoomState,
) {
  const created = createTenantRuntimeRoom(
    {
      ...gomokuTenant,
      rules: {
        ...gomokuTenant.rules,
        createSetup: () => state?.opening ?? { stones: [], turn: 'black' },
      },
    },
    `gmk_server_${rooms.length}`,
  );
  assert.ok(created.ok);
  const room = created.room as Parameters<typeof gomokuWs.handleConnection>[3];
  rooms.push(room);
  for (const color of gomokuTenant.colors)
    appendTenantRuntimeEvent(gomokuTenant, room, {
      type: 'seat-assigned',
      at: Date.now(),
      roomId: room.id,
      seat: color,
      clientId:
        color === seat
          ? level === 'strongest'
            ? 'rapfi-strongest'
            : `rapfi-level-${level}`
          : 'human-player',
    });
  if (state) room.projection.state = { ...state, id: room.id };
  const broadcasts: string[] = [];
  const ctx: GomokuEngineContext = {
    appendEvent: async (target, event) => {
      appendTenantRuntimeEvent(gomokuTenant, target, event);
      return target.events.length - 1;
    },
    broadcastEventAppended: (_room, event) => {
      broadcasts.push(event.type);
    },
  };
  return { room, ctx, broadcasts };
}

test('Rapfi shared policy pins every calibrated dial and seeded identity', () => {
  assert.deepEqual(RAPFI_LEVELS, [
    { level: 1, nodes: 5000, timeMs: 1000, candidateCount: 64, evalMargin: 20000 },
    { level: 2, nodes: 5500, timeMs: 1000, candidateCount: 64, evalMargin: 20000, bestRate: 0.6 },
    { level: 3, nodes: 6000, timeMs: 1500, candidateCount: 64, evalMargin: 20000, bestRate: 0.85 },
    { level: 4, nodes: 8000, timeMs: 1500, candidateCount: 8, evalMargin: 20000, bestRate: 0.9 },
    { level: 5, nodes: 10000, timeMs: 2000, candidateCount: 3, evalMargin: 20000, bestRate: 0.97 },
    { level: 6, nodes: 12000, timeMs: 1500 },
    { level: 7, nodes: 25000, timeMs: 2500 },
    { level: 8, timeMs: 5000 },
  ]);
  const game = rapfiGameSeed('room-17', 20261101);
  assert.deepEqual(
    [game, rapfiPlySeed(game, 8), rapfiGameSeed('五子棋', 0xffffffff)],
    [2735149948, 2854282940, 2440546783],
  );
});

test('server PvE gets a legal recorded-output reply at all eight levels and both colours', async () => {
  for (const tier of RAPFI_LEVELS) {
    for (const seat of ['black', 'white'] as const) {
      const opening = GOMOKU_OPENINGS.find((o) => o.turn === seat)!;
      const { room, ctx, broadcasts } = fixture(
        seat,
        tier.level,
        createGomokuRoomState('seed', opening),
      );
      const before = room.projection.state;
      const engine = fakeEngine();
      const provider: GomokuMoveProvider = (state, id, opts) =>
        gomokuLiveEngineMove(state, id, { ...engine, ...opts });
      await playGomokuEngineMoveIfReady(ctx, room, provider);
      const event = room.events.at(-1);
      assert.equal(event?.type, 'move-played');
      if (event?.type !== 'move-played') throw new Error('missing server reply');
      assert.equal(event.color, seat);
      assert.ok(gomokuTenant.rules.isLegalMove(before, event.move));
      const pos = {
        turn: seat === 'black' ? (1 as const) : (2 as const),
        stones: before.board.flatMap((color, index) =>
          color
            ? [
                {
                  x: index % 15,
                  y: Math.floor(index / 15),
                  player: color === 'black' ? (1 as const) : (2 as const),
                },
              ]
            : [],
        ),
      };
      if (tier.candidateCount) {
        const point = selectRapfiMove(pos, parseRapfiOutput(recorded), {
          candidateCount: tier.candidateCount,
          evalMargin: tier.evalMargin!,
          bestRate: tier.bestRate,
          seed: rapfiPlySeed(rapfiGameSeed(room.id), before.ply),
        });
        assert.equal(event.move.to, `${String.fromCharCode(97 + point.x)}${point.y + 1}`);
      } else assert.equal(event.move.to, 'f7');
      assert.equal(room.projection.state.ply, before.ply + 1);
      assert.deepEqual(broadcasts, ['move-played']);
      assert.deepEqual(engine.counts(), { active: 0, peak: 1, closed: 1 });
      const commands = engine.commands[0]!;
      assert.equal(
        commands.some((command) => command.startsWith('INFO max_node ')),
        tier.nodes !== undefined,
      );
      for (const command of [
        ...(tier.nodes === undefined ? [] : [`INFO max_node ${tier.nodes}`]),
        `INFO timeout_turn ${tier.timeMs}`,
        'INFO thread_num 1',
        'INFO max_memory 33554432',
      ])
        assert.ok(commands.includes(command), command);
      assert.equal(
        commands.includes(`YXNBEST ${tier.candidateCount}`),
        tier.candidateCount !== undefined,
      );
      assert.equal(commands.at(-1), 'END');
    }
  }
});

test('empty legacy boards use BEGIN without requiring candidates', async () => {
  for (const tier of RAPFI_LEVELS) {
    const engine = fakeEngine({ output: '7,7' });
    assert.deepEqual(
      await gomokuLiveEngineMove(
        createGomokuRoomState('gmk_empty'),
        `rapfi-level-${tier.level}`,
        engine,
      ),
      { to: 'h8' },
    );
    assert.ok(engine.commands[0]!.includes('BEGIN'));
    assert.equal(engine.counts().active, 0);
  }
});

test('strongest uses the native final move without node limits or weak selection for either colour', async () => {
  for (const seat of ['black', 'white'] as const) {
    const opening = GOMOKU_OPENINGS.find((o) => o.turn === seat)!;
    const state = createGomokuRoomState('strongest-native', opening);
    // PVs favour f7; the native final move is j10. No candidate selector may replace it.
    const engine = fakeEngine({ output: recorded.replace(/5,6$/, '9,9') });
    assert.deepEqual(await gomokuLiveEngineMove(state, 'rapfi-strongest', engine), { to: 'j10' });
    const commands = engine.commands[0]!;
    assert.ok(commands.includes(`INFO timeout_turn ${5_000}`));
    assert.ok(commands.includes('INFO thread_num 1'));
    assert.ok(commands.includes('INFO max_memory 33554432'));
    assert.ok(commands.includes('BOARD'));
    assert.equal(
      commands.some((line) => /max_node|YXNBEST|YXBOARD/.test(line)),
      false,
    );
    assert.deepEqual(engine.counts(), { active: 0, peak: 1, closed: 1 });
    assert.equal(commands.at(-1), 'END');
  }
  const engine = fakeEngine({ output: '7,7' });
  assert.deepEqual(
    await gomokuLiveEngineMove(createGomokuRoomState('strongest-empty'), 'rapfi-strongest', engine),
    { to: 'h8' },
  );
  assert.ok(engine.commands[0]!.includes('BEGIN'));
});

test('Level 8 uses native final moves and clock-aware strongest limits', async () => {
  for (const seat of ['black', 'white'] as const) {
    const opening = GOMOKU_OPENINGS.find((entry) => entry.turn === seat)!;
    // The top rung's clamp is its long-clock ceiling: 3 x 5 s, capped at 10 s.
    for (const movetimeMs of [125, 1500.9, 10_000, 20_000]) {
      const engine = fakeEngine({ output: recorded.replace(/5,6$/, '9,9') });
      assert.deepEqual(
        await gomokuLiveEngineMove(createGomokuRoomState('level8', opening), 'rapfi-level-8', {
          ...engine,
          movetimeMs,
        }),
        { to: 'j10' },
      );
      assert.ok(
        engine.commands[0]!.includes(
          `INFO timeout_turn ${Math.min(Math.floor(movetimeMs), 10_000)}`,
        ),
      );
      assert.equal(
        engine.commands[0]!.some((line) => /max_node|YXNBEST|YXBOARD/.test(line)),
        false,
      );
      assert.deepEqual(engine.counts(), { active: 0, peak: 1, closed: 1 });
    }
  }
});

test('strongest timeout_turn obeys the caller clock budget and fixed time ceiling', async () => {
  for (const movetimeMs of [125, 1500.9, 5_000 * 2, 5_000 * 4]) {
    const engine = fakeEngine({ output: '7,7' });
    await gomokuLiveEngineMove(createGomokuRoomState('strongest-budget'), 'rapfi-strongest', {
      ...engine,
      movetimeMs,
    });
    assert.ok(
      engine.commands[0]!.includes(`INFO timeout_turn ${Math.min(Math.floor(movetimeMs), 10_000)}`),
    );
    assert.equal(
      engine.commands[0]!.some((line) => line.startsWith('INFO max_node ')),
      false,
    );
  }
});

test('Level 8 and strongest room budgets shrink to the clock floor, skip expired clocks and record no node anchor', async () => {
  for (const level of [8, 'strongest'] as const)
    for (const remaining of [null, 180_000, 4_000, 500, 0]) {
      const { room, ctx } = fixture('black', level);
      if (remaining !== null) {
        room.projection.clock = createTenantClock(gomokuTenant, remaining, 0);
        room.projection.clock.runningSince = null;
      }
      const engine = fakeEngine({ output: '7,7' });
      await playGomokuEngineMoveIfReady(ctx, room, (state, id, options) =>
        gomokuLiveEngineMove(state, id, { ...engine, ...options }),
      );
      if (remaining === 0) {
        assert.equal(engine.commands.length, 0);
        assert.equal(room.projection.state.ply, 0);
        continue;
      }
      const timeout = engine.commands[0]!.find((line) => line.startsWith('INFO timeout_turn '))!;
      const budget = Number(timeout.split(' ').at(-1));
      assert.ok(budget > 0 && budget <= 5_000);
      if (remaining === 4_000) assert.ok(budget <= 100, timeout);
      // A short clock searches no less than Rapfi's 40 ms low-clock move: under
      // about 40 ms its candidate levels return no move (engine-low-clock.ts).
      if (remaining === 500) assert.equal(budget, 40);
      if (remaining === null) assert.equal(budget, 5_000);
      assert.equal(room.events.at(-1)?.type, 'move-played');
      const payload = room.pendingDebugArtifacts![0]!.payload;
      assert.equal(payload.engine_id, level === 8 ? 'rapfi-level-8' : 'rapfi-strongest');
      assert.equal(payload.tier_nodes, null);
      assert.equal(payload.movetime_ms, budget);
    }
});

test('malformed strongest and numbered identities fail before spawning', async () => {
  for (const id of [
    'rapfi-strongest\n',
    'rapfi-strongest ',
    'rapfi-strongest-1',
    'rapfi-level-9',
    'rapfi-level-01',
  ]) {
    const engine = fakeEngine();
    await assert.rejects(
      gomokuLiveEngineMove(createGomokuRoomState('invalid-id'), id, engine),
      /Unknown Rapfi engine/,
    );
    assert.equal(engine.commands.length, 0);
  }
});

test('calibration seed and telemetry hooks preserve the live request and selected move', async () => {
  const opening = GOMOKU_OPENINGS[0]!;
  const state = createGomokuRoomState('live-seed-reference', opening);
  const reference = fakeEngine();
  const expected = await gomokuLiveEngineMove(state, 'rapfi-level-1', reference);
  const engine = fakeEngine();
  const searches: { move: GomokuMove; lines: string[]; elapsedMs: number }[] = [];
  const actual = await gomokuLiveEngineMove(
    { ...state, id: 'different-calibration-identity' },
    'rapfi-level-1',
    {
      ...engine,
      gameSeed: rapfiGameSeed(state.id),
      onSearch: (search) => searches.push(search),
    },
  );
  assert.deepEqual(actual, expected);
  assert.deepEqual(engine.commands, reference.commands);
  assert.equal(searches.length, 1);
  assert.deepEqual(searches[0]!.move, expected);
  assert.deepEqual(searches[0]!.lines, recorded.split('\n'));
  assert.ok(Number.isFinite(searches[0]!.elapsedMs) && searches[0]!.elapsedMs >= 0);
  assert.equal(engine.counts().active, 0);

  const invalid = fakeEngine();
  await assert.rejects(
    gomokuLiveEngineMove(state, 'rapfi-level-1', { ...invalid, gameSeed: -1 }),
    /Invalid Rapfi seed/,
  );
  assert.equal(invalid.commands.length, 0);
});

test('a failing search observer still reaps the native process and releases its slot', async () => {
  const engine = fakeEngine({ output: '7,7' });
  await assert.rejects(
    gomokuLiveEngineMove(createGomokuRoomState('observer-error'), 'rapfi-level-8', {
      ...engine,
      onSearch: () => {
        throw new Error('telemetry write failed');
      },
    }),
    /telemetry write failed/,
  );
  assert.equal(engine.counts().active, 0);
  assert.equal(aggregateEnginePoolStats().processes.active, 0);
});

test('live concurrency is global across rooms and slots include child reaping', async () => {
  process.env.RAPFI_MAX_PROCESSES = '1';
  const engine = fakeEngine({ delayMs: 10, reapMs: 10 });
  await Promise.all(
    Array.from({ length: 5 }, (_, index) =>
      gomokuLiveEngineMove(
        createGomokuRoomState(`gmk_cap_${index}`),
        index % 2 ? 'rapfi-strongest' : 'rapfi-level-8',
        engine,
      ),
    ),
  );
  assert.deepEqual(engine.counts(), { active: 0, peak: 1, closed: 5 });
});

test('Rapfi also respects the physical process cap shared with other engines', async () => {
  process.env.RAPFI_MAX_PROCESSES = '2';
  process.env.MISTBOARD_ENGINE_MAX_PROCESSES = '1';
  const before = aggregateEnginePoolStats().processes.acquired;
  const engine = fakeEngine({ delayMs: 10, reapMs: 10 });
  await Promise.all(
    Array.from({ length: 4 }, (_, index) =>
      gomokuLiveEngineMove(
        createGomokuRoomState(`gmk_physical_${index}`),
        index % 2 ? 'rapfi-strongest' : 'rapfi-level-8',
        engine,
      ),
    ),
  );
  assert.deepEqual(engine.counts(), { active: 0, peak: 1, closed: 4 });
  assert.equal(aggregateEnginePoolStats().processes.active, 0);
  assert.equal(aggregateEnginePoolStats().processes.acquired - before, 4);
});

test('watchdog kills and reaps hung initialization or search, then frees capacity', async () => {
  process.env.RAPFI_MAX_PROCESSES = '1';
  for (const [hang, phase, label] of [
    ['spawn', 'spawn', 'process spawn'],
    ['init', 'start', 'START handshake'],
    ['search', 'search', 'search'],
  ] as const) {
    const engine = fakeEngine({ hang });
    // The error names the phase that hung and how long the attempt ran (#1454).
    await assert.rejects(
      gomokuLiveEngineMove(createGomokuRoomState('gmk_hang'), 'rapfi-level-8', {
        ...engine,
        timeoutMs: 15,
      }),
      {
        name: 'RapfiMoveError',
        phase,
        hung: true,
        message: new RegExp(`^Rapfi ${label} timed out after \\d+ ms$`),
      },
    );
    assert.ok(engine.kills.includes('SIGKILL'));
    assert.deepEqual(engine.counts(), { active: 0, peak: 1, closed: 1 });
  }
  const engine = fakeEngine({ output: '7,7' });
  assert.deepEqual(
    await gomokuLiveEngineMove(createGomokuRoomState('gmk_next'), 'rapfi-level-1', engine),
    { to: 'h8' },
  );
});

test('a process ignoring END is killed before releasing its slot', async () => {
  const engine = fakeEngine({ ignoreEnd: true, output: '7,7' });
  await gomokuLiveEngineMove(createGomokuRoomState('gmk_end'), 'rapfi-level-8', engine);
  assert.deepEqual(engine.kills, ['SIGKILL']);
  assert.equal(engine.counts().active, 0);
});

test('engine errors, illegal moves and missing candidate output lose the game through the shared engine-failure rule', async () => {
  for (const output of ['ERROR unavailable network', '99,99', '5,6']) {
    const opening = GOMOKU_OPENINGS[0]!;
    const { room, ctx, broadcasts } = fixture(
      opening.turn,
      1,
      createGomokuRoomState('error', opening),
    );
    const engine = fakeEngine({ output });
    await playGomokuEngineMoveIfReady(ctx, room, (state, id, opts) =>
      gomokuLiveEngineMove(state, id, { ...engine, ...opts }),
    );
    assert.equal(room.projection.state.status.type, 'finished');
    assert.equal(room.events.at(-1)?.type, 'seat-forfeited');
    assert.deepEqual(broadcasts, ['seat-forfeited']);
    assertBotLost(room);
    assert.equal(engine.commands.length, 2, 'retry once before forfeiting');
    assert.equal(engine.counts().active, 0);
  }
});

test('a queued stale room never spawns a process', async () => {
  process.env.RAPFI_MAX_PROCESSES = '1';
  const engine = fakeEngine({ output: '7,7', delayMs: 15 });
  const first = gomokuLiveEngineMove(createGomokuRoomState('gmk_queue_1'), 'rapfi-level-8', engine);
  const stale = gomokuLiveEngineMove(createGomokuRoomState('gmk_queue_2'), 'rapfi-strongest', {
    ...engine,
    isCurrent: () => false,
  });
  assert.equal(await stale, null);
  await first;
  assert.equal(engine.commands.length, 1);
});

test('paused, finished, unfilled and human turns never compute a bot move', async () => {
  for (const change of ['pause', 'finish', 'empty', 'human'] as const) {
    const { room, ctx } = fixture();
    if (change === 'pause') room.projection.paused = { at: Date.now(), activeColor: 'black' };
    if (change === 'finish')
      room.projection.state = gomokuTenant.rules.finish(
        room.projection.state,
        'white',
        'resignation',
      );
    if (change === 'empty') delete room.projection.seats.white;
    if (change === 'human')
      room.projection.state = applyGomokuRoomMove(room.projection.state, { to: 'a1' });
    let calls = 0;
    await playGomokuEngineMoveIfReady(ctx, room, async () => {
      calls++;
      return { to: 'h8' };
    });
    assert.equal(calls, 0, change);
  }
});

test('duplicate scheduling coalesces; pause, resign and changed positions discard in-flight success and failure', async () => {
  for (const level of [1, 'strongest'] as const)
    for (const mutation of ['pause', 'resign', 'position'] as const) {
      for (const failure of [false, true]) {
        const { room, ctx, broadcasts } = fixture('black', level);
        let release!: () => void;
        let calls = 0;
        const provider: GomokuMoveProvider = async () => {
          calls++;
          await new Promise<void>((resolve) => {
            release = resolve;
          });
          if (failure) throw new Error('late failure');
          return { to: 'h8' };
        };
        const pending = playGomokuEngineMoveIfReady(ctx, room, provider);
        await playGomokuEngineMoveIfReady(ctx, room, provider);
        scheduleGomokuEngineMove(ctx, room, provider);
        assert.equal(calls, 1);
        if (mutation === 'pause') room.projection.paused = { at: Date.now(), activeColor: 'black' };
        if (mutation === 'resign')
          room.projection.state = gomokuTenant.rules.finish(
            room.projection.state,
            'white',
            'resignation',
          );
        // A restored position can have the same ply and turn, but a different board.
        if (mutation === 'position') {
          const board = [...room.projection.state.board];
          board[0] = 'white';
          room.projection.state = { ...room.projection.state, board };
        }
        release();
        await pending;
        clearTenantRuntimeTimers(room);
        assert.deepEqual(broadcasts, []);
        assert.equal(room.projection.state.ply, 0);
      }
    }
});

test('event writer schedules server replies; hydration preserves the bot seat and replay', async () => {
  // Exercise the same scheduler binding as gomokuWs, with recorded process I/O.
  assert.equal(typeof gomokuWs.lifecycleCtx.appendEvent, 'function');
  const engine = fakeEngine({ output: '7,7' });
  const provider: GomokuMoveProvider = (state, id, opts) =>
    gomokuLiveEngineMove(state, id, { ...engine, ...opts });
  const runtime = createTenantWsRuntime(gomokuTenant, {
    scheduleEngineMove: (ctx, room) => scheduleGomokuEngineMove(ctx, room, provider),
  });
  const { room } = fixture('white', 8);
  await runtime.lifecycleCtx.appendEvent(room, {
    type: 'move-played',
    at: Date.now(),
    roomId: room.id,
    color: 'black',
    move: { to: 'a1' },
  });
  const deadline = Date.now() + 2_000;
  while (room.projection.state.ply < 2 && Date.now() < deadline)
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
  assert.equal(room.projection.state.ply, 2);
  assert.equal(room.events.at(-1)?.type, 'move-played');
  const loaded = createTenantRuntimeRoomFromEvents(gomokuTenant, room.events);
  assert.ok(loaded.ok);
  assert.equal(loaded.room.projection.seats.white, 'rapfi-level-8');
  assert.deepEqual(loaded.room.projection.state, room.projection.state);
});

test('a paused room schedules no work and the durable resume schedules its bot turn', async () => {
  const engine = fakeEngine({ output: '7,7' });
  const provider: GomokuMoveProvider = (state, id, opts) =>
    gomokuLiveEngineMove(state, id, { ...engine, ...opts });
  const runtime = createTenantWsRuntime(gomokuTenant, {
    scheduleEngineMove: (ctx, room) => scheduleGomokuEngineMove(ctx, room, provider),
  });
  const { room } = fixture('black', 8);
  room.projection.clock = createTenantClock(gomokuTenant, 180_000, 2_000);
  const pause = tenantPauseEventFor(room.projection, Date.now(), 'shutdown');
  assert.ok(pause);
  await runtime.lifecycleCtx.appendEvent(room, pause);
  assert.equal(room.engineTimer, null);
  assert.equal(engine.commands.length, 0);
  await resumeTenantRoom(gomokuTenant, room, runtime.lifecycleCtx, Date.now(), 'players-returned');
  const deadline = Date.now() + 2_000;
  while (room.projection.state.ply < 1 && Date.now() < deadline)
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
  assert.equal(room.projection.state.ply, 1);
  assert.equal(room.projection.paused, undefined);
  assert.equal(engine.commands.length, 1);
});

test('reconnecting during a search preserves the position and lets the reply land', async () => {
  const { room, ctx, broadcasts } = fixture();
  let release!: () => void;
  const pending = playGomokuEngineMoveIfReady(ctx, room, async (_state, _id, options) => {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    assert.equal(options.isCurrent?.(), true);
    return { to: 'h8' };
  });
  // handleConnection durably appends this even when the human already owns the seat.
  await ctx.appendEvent(room, {
    type: 'seat-assigned',
    at: Date.now(),
    roomId: room.id,
    seat: 'white',
    clientId: 'human-player',
  });
  // Restoring the same position in a fresh object must also remain current.
  room.projection.state = { ...room.projection.state, board: [...room.projection.state.board] };
  release();
  await pending;
  assert.equal(room.projection.state.ply, 1);
  assert.deepEqual(broadcasts, ['move-played']);
});

test('transient engine failure retries once and plays the recovered legal move', async () => {
  const { room, ctx, broadcasts } = fixture();
  let calls = 0;
  await playGomokuEngineMoveIfReady(ctx, room, async () => {
    if (++calls === 1) throw new Error('Rapfi spawn failed');
    return { to: 'h8' };
  });
  assert.equal(calls, 2);
  assert.equal(room.projection.state.ply, 1);
  assert.deepEqual(broadcasts, ['move-played']);
});

// Drive a bot turn on mocked timers and wall clock: each Rapfi watchdog fires at
// its real duration, and the bot's clock reads the same Date.now.
async function driveHungStarts(
  t: import('node:test').TestContext,
  hangStarts: number,
  clockMs: number | null,
) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const warn = t.mock.method(logger, 'warn', () => {});
  const { room, ctx, broadcasts } = fixture();
  if (clockMs !== null) {
    room.projection.clock = createTenantClock(gomokuTenant, clockMs, 0);
    room.projection.clock.runningSince = null;
  }
  const engine = fakeEngine({ hangStarts, output: '7,7' });
  const startTimeouts: (number | undefined)[] = [];
  let settled = false;
  const done = playGomokuEngineMoveIfReady(ctx, room, (state, id, opts) => {
    startTimeouts.push(opts.startTimeoutMs);
    return gomokuLiveEngineMove(state, id, { ...engine, ...opts });
  }).finally(() => {
    settled = true;
  });
  for (let ms = 0; ms < 60_000 && !settled; ms += 100) {
    t.mock.timers.tick(100);
    await nextTurn();
  }
  await done;
  const rejected = warn.mock.calls
    .map((call) => call.arguments[0] as unknown as Record<string, unknown>)
    .filter((entry) => entry.kind === 'gomoku_engine_move_rejected');
  return { room, broadcasts, engine, startTimeouts, rejected };
}

test('a move that hangs at START twice plays on a third, fresh process with a longer watchdog (#1454)', async (t) => {
  const { room, broadcasts, engine, startTimeouts, rejected } = await driveHungStarts(t, 2, null);
  assert.equal(room.projection.state.ply, 1);
  assert.deepEqual(broadcasts, ['move-played']);
  // Three spawns, each its own process, reaped before the next starts.
  assert.equal(engine.commands.length, 3);
  assert.deepEqual(engine.commands[0], ['START 15']);
  assert.deepEqual(engine.commands[1], ['START 15']);
  assert.deepEqual(engine.kills, ['SIGKILL', 'SIGKILL']);
  assert.deepEqual(engine.counts(), { active: 0, peak: 1, closed: 3 });
  assert.deepEqual(startTimeouts, [
    undefined,
    RAPFI_RETRY_START_TIMEOUT_MS,
    RAPFI_RETRY_START_TIMEOUT_MS,
  ]);
  // The log names the phase that hung, the attempt's wall time and its watchdog.
  assert.deepEqual(
    rejected.map(({ attempt, reason, phase, start_timeout_ms }) => ({
      attempt,
      reason,
      phase,
      start_timeout_ms,
    })),
    [
      { attempt: 1, reason: 'request-failed', phase: 'start', start_timeout_ms: 5_000 },
      { attempt: 2, reason: 'request-failed', phase: 'start', start_timeout_ms: 10_000 },
    ],
  );
  for (const [i, entry] of rejected.entries()) {
    const watchdog = i === 0 ? RAPFI_START_TIMEOUT_MS : RAPFI_RETRY_START_TIMEOUT_MS;
    const elapsed = entry.elapsed_ms as number;
    assert.ok(elapsed >= watchdog && elapsed < watchdog + 200, String(elapsed));
    assert.equal(entry.error, `Rapfi START handshake timed out after ${elapsed} ms`);
  }
});

test('a short bot clock cuts the retry watchdog to fit and leaves no third attempt (#1454)', async (t) => {
  const clockMs = 12_000;
  const { room, engine, startTimeouts, rejected } = await driveHungStarts(t, 3, clockMs);
  // Attempt one waits the usual 5 s; the retry's START watchdog is cut so that
  // it ends with the bot's search and overhead still on the clock.
  assert.equal(startTimeouts.length, 2);
  assert.equal(startTimeouts[0], undefined);
  const retryWatchdog = startTimeouts[1]!;
  assert.ok(retryWatchdog < clockMs - RAPFI_START_TIMEOUT_MS, String(retryWatchdog));
  assert.ok(retryWatchdog >= RAPFI_MIN_RETRY_START_TIMEOUT_MS, String(retryWatchdog));
  const spentMs = rejected.reduce((sum, entry) => sum + (entry.elapsed_ms as number), 0);
  assert.ok(spentMs + RAPFI_MOVE_OVERHEAD_MS < clockMs, String(spentMs));
  // Both hung; with too little clock for a third START the move fails closed.
  assert.equal(engine.commands.length, 2);
  assert.equal(room.events.at(-1)?.type, 'seat-forfeited');
  assertBotLost(room);
});

test('the retry START watchdog never outlasts the bot clock', () => {
  assert.equal(rapfiRetryStartTimeoutMs(null, 1_000), RAPFI_RETRY_START_TIMEOUT_MS);
  assert.equal(rapfiRetryStartTimeoutMs(180_000, 1_000), RAPFI_RETRY_START_TIMEOUT_MS);
  assert.equal(rapfiRetryStartTimeoutMs(3_000, 40), 3_000 - 40 - RAPFI_MOVE_OVERHEAD_MS);
  const leastMs = RAPFI_MIN_RETRY_START_TIMEOUT_MS + 40 + RAPFI_MOVE_OVERHEAD_MS;
  assert.equal(rapfiRetryStartTimeoutMs(leastMs, 40), RAPFI_MIN_RETRY_START_TIMEOUT_MS);
  assert.equal(rapfiRetryStartTimeoutMs(leastMs - 1, 40), null);
});

test("infrastructure failure is the bot's loss before and after either bot seat has moved", async () => {
  for (const seat of ['black', 'white'] as const) {
    for (const played of [false, true]) {
      for (const error of [
        'spawn ENOENT',
        'spawn EACCES',
        'Rapfi PvE pool timed out',
        'Total engine process queue timed out',
      ]) {
        const { room, ctx } = fixture(seat);
        const moves: GomokuMove['to'][] = played ? ['a1', 'b1', 'a2', 'b2'] : [];
        if (seat === 'white') moves.push('a3');
        for (const to of moves) {
          const status = room.projection.state.status;
          assert.equal(status.type, 'playing');
          if (status.type !== 'playing') throw new Error('unexpected terminal fixture');
          appendTenantRuntimeEvent(gomokuTenant, room, {
            type: 'move-played',
            at: Date.now(),
            roomId: room.id,
            color: status.turn,
            move: { to },
          });
        }
        let calls = 0;
        await playGomokuEngineMoveIfReady(ctx, room, async () => {
          calls++;
          throw new Error(error);
        });
        assert.equal(calls, 2, error);
        assert.equal(room.events.at(-1)?.type, 'seat-forfeited', error);
        assertBotLost(room);
        assert.equal(buildTenantGameSummary(gomokuTenant, room).rated, false);
      }
    }
  }
});

test('default live capacity serves queued Level 8 rooms beyond the old five-second deadline', async (t) => {
  delete process.env.RAPFI_MAX_PROCESSES;
  const pool = aggregateEnginePoolStats().pools.find((p) => p.name === 'rapfi-gomoku-pve')!;
  // Force two slots so this also proves the queue deadline, independently of the cap.
  process.env.RAPFI_MAX_PROCESSES = '2';
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const engine = fakeEngine({ delayMs: 3_500, reapMs: 50, output: '7,7' });
  const pending = Promise.allSettled(
    Array.from({ length: 6 }, (_, i) =>
      gomokuLiveEngineMove(createGomokuRoomState(`gmk_burst_${i}`), 'rapfi-level-8', engine),
    ),
  );
  await nextTurn();
  for (let wave = 0; wave < 3; wave++) {
    t.mock.timers.tick(3_500);
    await nextTurn();
    t.mock.timers.tick(50);
    await nextTurn();
  }
  const results = await pending;
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 6);
  assert.deepEqual(engine.counts(), { active: 0, peak: 2, closed: 6 });
  assert.equal(pool.maxProcesses, 4);
});

test('fresh-process search watchdog allows cold network startup beyond the search budget', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const engine = fakeEngine({ delayMs: 2_000, output: '7,7' });
  const pending = Promise.allSettled([
    gomokuLiveEngineMove(createGomokuRoomState('gmk_cold'), 'rapfi-level-1', engine),
  ]);
  await nextTurn();
  t.mock.timers.tick(2_000);
  await nextTurn();
  t.mock.timers.tick(1);
  await nextTurn();
  assert.deepEqual(await pending, [{ status: 'fulfilled', value: { to: 'h8' } }]);
  assert.deepEqual(engine.kills, []);
  assert.equal(engine.counts().closed, 1);
});

test('live Rapfi applies a clock ceiling without changing its node anchor or move policy', async () => {
  const engine = fakeEngine({ output: '7,7' });
  assert.deepEqual(
    await gomokuLiveEngineMove(createGomokuRoomState('gmk_budget'), 'rapfi-level-7', {
      ...engine,
      movetimeMs: 125,
    }),
    { to: 'h8' },
  );
  assert.ok(engine.commands[0]!.includes('INFO timeout_turn 125'));
  assert.ok(engine.commands[0]!.includes('INFO max_node 25000'));
});

test('live Rapfi levels 7 and 6 open their clamps to 2x and 1.5x; level 5 keeps its own', async () => {
  for (const [engineId, timeout, nodes] of [
    ['rapfi-level-7', 5_000, 25_000],
    ['rapfi-level-6', 2_250, 12_000],
    ['rapfi-level-5', 2_000, 10_000],
  ] as const) {
    const engine = fakeEngine({ output: '7,7' });
    await gomokuLiveEngineMove(createGomokuRoomState(`gmk_taper_${engineId}`), engineId, {
      ...engine,
      movetimeMs: 20_000,
    });
    assert.ok(engine.commands[0]!.includes(`INFO timeout_turn ${timeout}`), engineId);
    assert.ok(engine.commands[0]!.includes(`INFO max_node ${nodes}`), engineId);
  }
});

test('Gomoku records selected-candidate search telemetry before appending its move', async () => {
  const { room, ctx } = fixture('black', 1, createGomokuRoomState('telemetry'));
  // A nonempty position exercises the lower-tier candidate selection policy.
  room.projection.state = applyGomokuRoomMove(room.projection.state, { to: 'a1' });
  room.projection.state = applyGomokuRoomMove(room.projection.state, { to: 'b1' });
  const engine = fakeEngine();
  const append = ctx.appendEvent;
  ctx.appendEvent = async (target, event) => {
    assert.equal(target.pendingDebugArtifacts?.length, 1);
    return append(target, event);
  };
  await playGomokuEngineMoveIfReady(ctx, room, (state, id, options) =>
    gomokuLiveEngineMove(state, id, { ...engine, ...options }),
  );
  const payload = room.pendingDebugArtifacts![0]!.payload;
  assert.equal(payload.engine_version, '1387d11312');
  assert.equal(payload.tier_nodes, 5000);
  assert.equal(payload.pace_reason, 'off');
  assert.equal((payload.search as { nodes: number }).nodes, 4370);
  assert.equal(payload.move, payload.engine_move);
});

test('a bot whose move write keeps failing backs off, and a write that lands resets it (#1396)', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { room, ctx } = fixture();
  let writerDown = true;
  let searches = 0;
  const flaky: GomokuEngineContext = {
    ...ctx,
    appendEvent: async (target, event) => {
      if (writerDown) throw new Error('planted: the event writer is down');
      return ctx.appendEvent(target, event);
    },
  };
  scheduleGomokuEngineMove(flaky, room, async () => {
    searches++;
    return { to: 'h8' };
  });
  const advance = async (ms: number) => {
    for (let elapsed = 0; elapsed < ms; elapsed += 100) {
      t.mock.timers.tick(100);
      await nextTurn();
    }
  };
  // Waits of 1, 2, 4, 8, 16, 32 and 60 seconds: turns at 0, 1, 3, 7, 15, 31, 63
  // and 123 seconds. Retrying at once would search on every tick.
  await advance(180_000);
  assert.equal(searches, 8);
  assert.equal(room.projection.state.ply, 0);
  // Once the writer is back, the next turn lands and the backoff resets.
  writerDown = false;
  await advance(60_000);
  assert.equal(searches, 9);
  assert.equal(room.projection.state.ply, 1);
  assert.equal(room.engineTimer, null);
});
