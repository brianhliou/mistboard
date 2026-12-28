// The bot clock floor (#1484): a bot game opens only at a clock the bot can
// play out. KataGo Jungle spends about 0.75 s on its cheapest move and lost on
// time in a custom 1+0 game; the older guard (jungle-katago-time.test.ts) read
// only the presets, and custom clocks came later.
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, test } from 'node:test';
import {
  BOT_LADDERS,
  CHINESE_CHECKERS_PLAYABLE_ENGINE_IDS,
  CUSTOM_INCREMENT_STEPS_MS,
  CUSTOM_INITIAL_STEPS_MS,
  defaultClockIncrementMs,
  defaultClockInitialMs,
  defaultEngineTimeControl,
  ENGINE_CLOCK_MOVES,
  ENGINE_SAFE_MOVE_MS,
  type EngineMoveCost,
  engineMoveCost,
  GO_BOT_LEVELS,
  goBotEngineId,
  isAllowedEngineTimeControl,
  MAHJONG_SPEC_ID,
  TIME_CONTROLS,
  XIANGQI_MAHJONG_SPEC_ID,
} from '@mistboard/game';
import { ATOMIC_XIANGQI_PLAYABLE_ENGINES } from './atomic-xiangqi-fsf-engine.js';
import { BANQI_PLAYABLE_ENGINES } from './banqi-engine.js';
import { chineseCheckersRooms } from './chinese-checkers-registration.js';
import { CRAZYHOUSE_XIANGQI_PLAYABLE_ENGINES } from './crazyhouse-xiangqi-fsf-engine.js';
import { DUCK_XIANGQI_PLAYABLE_ENGINES } from './duck-xiangqi-fsf-engine.js';
import { LOW_CLOCK_OVERHEAD_MS, lowClockOverheadMs } from './engine-low-clock.js';
import { playableLiveEngines } from './engines/registry.js';
import { FFQ_BANQI_PLAYABLE_ENGINES } from './ffq-banqi-engine.js';
import { FIRST_PARTY_BOT_PROFILES } from './first-party-bots.js';
import { FORTRESS_XIANGQI_PLAYABLE_ENGINES } from './fortress-xiangqi-fsf-engine.js';
import { JIEQI_PLAYABLE_ENGINES } from './jieqi-engine.js';
import { JUNGLE_FLIP_PLAYABLE_ENGINES } from './jungle-flip-engine.js';
import { KATAGO_JUNGLE_MIN_MOVE_MS } from './jungle-katago-engine.js';
import { jungleRooms } from './jungle-registration.js';
import type { HttpApiContext } from './routes/lib.js';
import { tryHandle } from './routes/rooms.js';
import { JUNGLE_PLAYABLE_ENGINE_IDS } from './server-jungle-engine.js';
import { MAHJONG_BOT_ID } from './server-mahjong-bots.js';
import { XMJ_BOT_CLIENT_ID } from './server-xiangqi-mahjong-bots.js';
import { THREE_KINGDOMS_BANQI_PLAYABLE_ENGINES } from './three-kingdoms-banqi-engine.js';
import './variant-tenant/register-tenants.js';
import { variantTenantForSpecId } from './variant-tenant/registry.js';
import { XIANGQI_PLAYABLE_ENGINES } from './xiangqi-engine-catalog.js';
import { XIANGQI_WORST_ENGINE_ID } from './xiangqi-worst-engine.js';

const assets = mkdtempSync(join(tmpdir(), 'bot-clock-floor-'));
const fakeBinary = join(assets, 'katago-jungle');
const fakeNet = join(assets, 'katago-jungle-net.bin.gz');
writeFileSync(fakeBinary, '');
writeFileSync(fakeNet, '');

// KataGo is offered only where its files resolve; the room under test never moves.
const ENV = {
  MISTBOARD_JUNGLE_ENABLED: 'true',
  MISTBOARD_CHINESE_CHECKERS_ENABLED: 'true',
  MISTBOARD_KATAGO_JUNGLE_ENGINE_PATH: fakeBinary,
  MISTBOARD_KATAGO_JUNGLE_NET_PATH: fakeNet,
} as const;
const saved = new Map<string, string | undefined>();

beforeEach(() => {
  for (const [key, value] of Object.entries(ENV)) {
    saved.set(key, process.env[key]);
    process.env[key] = value;
  }
});

afterEach(() => {
  for (const [spec, rooms] of [
    ['jungle', jungleRooms],
    ['chinese-checkers', chineseCheckersRooms],
  ] as const) {
    const registration = variantTenantForSpecId(spec)!;
    for (const room of rooms.values()) registration.clearRuntimeTimers(room as never);
    rooms.clear();
  }
  for (const [key, value] of saved) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

async function post(body: Record<string, unknown>) {
  const request = Readable.from([Buffer.from(JSON.stringify(body))]) as unknown as IncomingMessage;
  request.method = 'POST';
  request.headers = {};
  let status = 0;
  let payload = '';
  const response = {
    writeHead(code: number) {
      status = code;
    },
    end(text: string) {
      payload = text;
    },
  } as unknown as ServerResponse;
  const handled = await tryHandle(
    {
      databaseRequired: false,
      refusesCreate: () => false,
      drainDeadlineMs: () => null,
    } as unknown as HttpApiContext,
    request,
    response,
    '/api/rooms',
  );
  assert.equal(handled, true);
  return { status, data: JSON.parse(payload) as Record<string, unknown> };
}

const katagoGame = (minutes: number, seconds: number) =>
  post({
    gameSpecId: 'jungle',
    mode: 'pve',
    // The person moves first, so no engine is asked for a move here.
    preferredColor: 'red',
    engineId: 'katago-jungle',
    timeControl: { initialMs: minutes * 60_000, incrementMs: seconds * 1_000 },
  });

test('the create route refuses KataGo Jungle at a clock it cannot play out', async () => {
  for (const [minutes, seconds] of [
    [0.5, 0],
    [1, 0],
    [3, 0],
    [4, 0],
  ] as const) {
    assert.deepEqual(
      await katagoGame(minutes, seconds),
      { status: 400, data: { error: 'engine_time_control_unsupported' } },
      `${minutes}+${seconds}`,
    );
  }
  assert.equal(jungleRooms.size, 0, 'no room was opened');
});

test('and opens it at a clock it can', async () => {
  for (const [minutes, seconds] of [
    [0.5, 1],
    [1, 1],
    [5, 0],
    [10, 0],
    [10, 5],
  ] as const) {
    const created = await katagoGame(minutes, seconds);
    assert.equal(created.status, 201, `${minutes}+${seconds}: ${JSON.stringify(created.data)}`);
  }
});

// ── Every bot, every clock ──────────────────────────────────────────────────

type Bot = { gameSpecId: string; engineId: string };
type Clock = { initialMs: number; incrementMs: number };

const inGame = (gameSpecId: string, engineIds: readonly string[]): Bot[] =>
  engineIds.map((engineId) => ({ gameSpecId, engineId }));
const ids = (tiers: readonly { id: string }[]) => tiers.map((tier) => tier.id);

/** Every engine a create route seats, read from the lists the routes read. */
function playableBots(): Bot[] {
  const listed = [
    ...playableLiveEngines().map(({ id, gameSpecId }) => ({
      gameSpecId: gameSpecId ?? 'dark-chess',
      engineId: id,
    })),
    ...inGame('banqi', ids(BANQI_PLAYABLE_ENGINES)),
    ...inGame('jungle', JUNGLE_PLAYABLE_ENGINE_IDS),
    ...inGame('jungle-flip', ids(JUNGLE_FLIP_PLAYABLE_ENGINES)),
    ...inGame('ffq-banqi', ids(FFQ_BANQI_PLAYABLE_ENGINES)),
    ...inGame('three-kingdoms-banqi', ids(THREE_KINGDOMS_BANQI_PLAYABLE_ENGINES)),
    ...inGame('xiangqi', [...ids(XIANGQI_PLAYABLE_ENGINES), XIANGQI_WORST_ENGINE_ID]),
    ...inGame('jieqi', ids(JIEQI_PLAYABLE_ENGINES)),
    ...inGame('duck-xiangqi', ids(DUCK_XIANGQI_PLAYABLE_ENGINES)),
    ...inGame('crazyhouse-xiangqi', ids(CRAZYHOUSE_XIANGQI_PLAYABLE_ENGINES)),
    ...inGame('atomic-xiangqi', ids(ATOMIC_XIANGQI_PLAYABLE_ENGINES)),
    ...inGame('fortress-xiangqi', ids(FORTRESS_XIANGQI_PLAYABLE_ENGINES)),
    ...inGame('go', GO_BOT_LEVELS.map(goBotEngineId)),
    ...inGame('chinese-checkers', CHINESE_CHECKERS_PLAYABLE_ENGINE_IDS),
    ...inGame(MAHJONG_SPEC_ID, [MAHJONG_BOT_ID]),
    ...inGame(XIANGQI_MAHJONG_SPEC_ID, [XMJ_BOT_CLIENT_ID]),
    ...BOT_LADDERS.flatMap(({ gameSpecId, rungs }) =>
      rungs.map(({ engineId }) => ({ gameSpecId, engineId })),
    ),
    // A new bot gets a profile, whichever list serves it.
    ...FIRST_PARTY_BOT_PROFILES.flatMap(({ engines }) =>
      Object.entries(engines).map(([gameSpecId, engineId]) => ({ gameSpecId, engineId })),
    ),
  ];
  return [...new Map(listed.map((bot) => [`${bot.gameSpecId} ${bot.engineId}`, bot])).values()];
}

/** Every preset and every stop the two custom sliders have. */
const OFFERABLE_CLOCKS: readonly Clock[] = [
  ...TIME_CONTROLS,
  ...CUSTOM_INITIAL_STEPS_MS.flatMap((initialMs) =>
    CUSTOM_INCREMENT_STEPS_MS.map((incrementMs) => ({ initialMs, incrementMs })),
  ),
];

/** Moves a player spending this much a move gets out before the flag, capped. */
function movesBeforeFlag(clock: Clock, moveMs: number, cap: number): number {
  let leftMs = clock.initialMs;
  for (let move = 0; move < cap; move += 1) {
    leftMs -= moveMs;
    if (leftMs < 0) return move;
    leftMs += clock.incrementMs;
  }
  return cap;
}

/**
 * What is wrong with the clocks these bots are offered. Each game is played out
 * on the clock instead of asking the rule again: a bot on its cheapest moves must
 * last its game, or at least outlast a person who takes a quarter second a move.
 */
function clockProblems(
  bots: readonly Bot[],
  offered: (bot: Bot, clock: Clock) => boolean,
  costOf: (engineId: string) => EngineMoveCost | null = engineMoveCost,
): string[] {
  return bots.flatMap((bot) => {
    const cost = costOf(bot.engineId);
    if (!cost) return [`${bot.engineId}: no measured move cost (engine-move-cost.ts)`];
    const moves = cost.moves ?? ENGINE_CLOCK_MOVES;
    const flags = OFFERABLE_CLOCKS.filter((clock) => {
      const botMoves = movesBeforeFlag(clock, cost.fastestMs, moves);
      return (
        offered(bot, clock) &&
        botMoves < moves &&
        botMoves < movesBeforeFlag(clock, ENGINE_SAFE_MOVE_MS, moves)
      );
    }).map(
      ({ initialMs, incrementMs }) =>
        `${bot.engineId}: offered ${initialMs / 60_000}+${incrementMs / 1_000}, flags`,
    );
    const start = defaultEngineTimeControl(bot.gameSpecId);
    return offered(bot, start) ? flags : [...flags, `${bot.engineId}: not offered its default`];
  });
}

const byRule = (bot: Bot, clock: Clock) =>
  isAllowedEngineTimeControl(bot.gameSpecId, clock, bot.engineId);

test('every playable bot is offered only clocks it can play out, its default among them', () => {
  const bots = playableBots();
  assert.ok(bots.length > 80, `read ${bots.length} bots`);
  assert.deepEqual(clockProblems(bots, byRule), []);
});

test('that check catches a slow bot, an unmeasured one, and the hole it was written for', () => {
  const planted: Bot = { gameSpecId: 'jungle', engineId: 'planted-slow-bot' };
  const anyClock = () => true;
  assert.deepEqual(clockProblems([planted], byRule), [
    'planted-slow-bot: no measured move cost (engine-move-cost.ts)',
  ]);
  const slow = clockProblems([planted], anyClock, () => ({ fastestMs: 3_000 }));
  assert.ok(slow.includes('planted-slow-bot: offered 1+0, flags'), slow.join('\n'));
  assert.ok(slow.includes('planted-slow-bot: offered 3+2, flags'), slow.join('\n'));
  assert.ok(!slow.includes('planted-slow-bot: offered 1+3, flags'), slow.join('\n'));
  // A rule so tight that it takes the bot's own default away.
  assert.deepEqual(
    clockProblems(
      [planted],
      () => false,
      () => ({ fastestMs: 3_000 }),
    ),
    ['planted-slow-bot: not offered its default'],
  );
  // The rule as it was before #1484: it never asked which bot was playing.
  const before = clockProblems(inGame('jungle', ['katago-jungle']), (bot, clock) =>
    isAllowedEngineTimeControl(bot.gameSpecId, clock),
  );
  assert.ok(before.includes('katago-jungle: offered 1+0, flags'), before.join('\n'));
});

test('a request that names no clock is given one the bot can play, never refused', async () => {
  // The house clock, 5+0, is short for the slowest Chinese checkers level.
  const house = { initialMs: defaultClockInitialMs, incrementMs: defaultClockIncrementMs };
  const slow: Bot = { gameSpecId: 'chinese-checkers', engineId: 'chinese-checkers-level-7' };
  assert.equal(byRule(slow, house), false);
  // A bot for which that clock works keeps it.
  const { status, data } = await post({
    gameSpecId: 'jungle',
    mode: 'pve',
    preferredColor: 'red',
    engineId: 'katago-jungle',
  });
  assert.deepEqual([status, data.timeControl], [201, house]);
  const raised = await post({
    gameSpecId: slow.gameSpecId,
    mode: 'pve',
    engineId: slow.engineId,
  });
  assert.equal(raised.status, 201, JSON.stringify(raised.data));
  assert.deepEqual(raised.data.timeControl, { initialMs: house.initialMs, incrementMs: 1_000 });
});

test('the costs agree with the ones the bots budget their clocks by', () => {
  assert.equal(engineMoveCost('katago-jungle')?.fastestMs, KATAGO_JUNGLE_MIN_MOVE_MS);
  assert.equal(LOW_CLOCK_OVERHEAD_MS.katagoJungle, KATAGO_JUNGLE_MIN_MOVE_MS);
  // The table counts the whole move, so it is never under the part around the
  // search that the low-clock budget keeps back for it.
  for (const { gameSpecId, engineId } of playableBots()) {
    const overheadMs = lowClockOverheadMs(gameSpecId, engineId);
    assert.ok(
      engineMoveCost(engineId)!.fastestMs >= overheadMs,
      `${engineId}: ${engineMoveCost(engineId)!.fastestMs} ms is under its ${overheadMs} ms overhead`,
    );
  }
});
