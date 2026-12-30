// Where Misty's Duck Xiangqi level can be reached: the playable roster, her bot
// profile, a room request in her name, and the room route itself. Each offers it
// with her binary and net installed and none of them does without.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import '../variant-tenant/register-tenants.js';
import { close, getPool, init } from '../persistence-db.js';
import { botPlayOptions } from './bots.js';
import { handleDuckXiangqiCreate } from './duck-xiangqi-rooms.js';
import { tryHandle } from './engines.js';
import { resolveBotRoomRequest } from './rooms.js';

const LEVEL_8 = 'misty-duck-xiangqi-level-8';
const KEYS = [
  'MISTBOARD_DUCK_XIANGQI_ENABLED',
  'MISTBOARD_MISTY_DUCK_ENGINE_PATH',
  'MISTBOARD_MISTY_DUCK_NET',
] as const;

function capture() {
  const seen = { status: 0, body: '' };
  const response = {
    writeHead: (status: number) => {
      seen.status = status;
    },
    end: (body: string) => {
      seen.body += body;
    },
  } as unknown as ServerResponse;
  return { seen, response };
}

test('every way to reach the level needs her binary and net, and the ladder needs neither', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'misty-duck-level-'));
  const net = join(dir, 'net.dxnn');
  writeFileSync(join(dir, 'engine'), '#!/bin/sh\n', { mode: 0o755 });
  writeFileSync(net, 'fixture net');
  const saved = KEYS.map((key) => process.env[key]);
  init('postgres://mistboard@127.0.0.1:9/never-connect');
  t.after(async () => {
    await close();
    KEYS.forEach((key, i) => {
      if (saved[i] === undefined) delete process.env[key];
      else process.env[key] = saved[i];
    });
    rmSync(dir, { recursive: true, force: true });
  });
  t.mock.method(getPool(), 'connect', () => assert.fail('unexpected database connection'));
  t.mock.method(getPool(), 'query', async (_sql: string, args: unknown[]) => ({
    rows: [
      {
        id: args[0],
        active_engine_id: 'python-v2-v1.6',
        default_game_spec_id: 'dark-chess',
        supported_game_spec_ids: ['dark-chess', 'duck-xiangqi'],
        play_initial_ms: 180000,
        play_increment_ms: 2000,
        visibility: 'public',
      },
    ],
  }));
  process.env.MISTBOARD_DUCK_XIANGQI_ENABLED = 'true';
  process.env.MISTBOARD_MISTY_DUCK_ENGINE_PATH = join(dir, 'engine');

  const roster = async () => {
    const { seen, response } = capture();
    const request = { method: 'GET', headers: {} } as IncomingMessage;
    assert.equal(await tryHandle({}, request, response, '/api/engines/playable'), true);
    assert.ok(!seen.body.includes(dir), 'no filesystem path in the answer');
    return JSON.parse(seen.body).duckXiangqiEngines;
  };
  const profile = () =>
    botPlayOptions({
      id: 'misty',
      defaultGameSpecId: 'duck-xiangqi',
      activeEngineId: LEVEL_8,
      supportedGameSpecIds: ['duck-xiangqi'],
    });
  const inHerName = async (engineId?: string) => {
    const { seen, response } = capture();
    const resolved = await resolveBotRoomRequest(response, {
      botId: 'misty',
      gameSpecId: 'duck-xiangqi',
      mode: 'pve',
      rated: false,
      ...(engineId ? { engineId } : {}),
    });
    return resolved ?? JSON.parse(seen.body).error;
  };
  const create = async (body: Record<string, unknown>) => {
    const { seen, response } = capture();
    const seated: unknown[] = [];
    await handleDuckXiangqiCreate(
      {
        databaseRequired: false,
        refusesCreate: () => false,
        drainDeadlineMs: () => null,
        createDuckXiangqiRoom: async (_clock, _color, _rated, engine) => {
          seated.push(engine?.engineId);
          return { ok: true, room: { id: 'fixture', gameSpecId: 'duck-xiangqi', rated: false } };
        },
      },
      response,
      { gameSpecId: 'duck-xiangqi', mode: 'pve', ...body },
    );
    return { status: seen.status, seated };
  };

  process.env.MISTBOARD_MISTY_DUCK_NET = net;
  assert.deepEqual(await roster(), [
    { id: LEVEL_8, name: 'Misty Level 8', familyName: 'Misty', kind: 'container' },
  ]);
  assert.deepEqual(
    profile().map(({ engineId, playable }) => ({ engineId, playable })),
    [{ engineId: LEVEL_8, playable: true }],
  );
  assert.equal((await inHerName()).engineId, LEVEL_8);
  assert.equal((await inHerName(LEVEL_8)).engineId, LEVEL_8);
  assert.equal(await inHerName('misty-duck-xiangqi-level-7'), 'bot_engine_conflict');
  assert.deepEqual(await create({ engineId: LEVEL_8 }), { status: 201, seated: [LEVEL_8] });

  process.env.MISTBOARD_MISTY_DUCK_NET = `${net}.missing`;
  assert.deepEqual(await roster(), []);
  assert.deepEqual(profile(), []);
  assert.equal(await inHerName(LEVEL_8), 'invalid_engine');
  const refused = await create({ engineId: LEVEL_8 });
  assert.ok(refused.status >= 400);
  assert.deepEqual(refused.seated, []);
  // The game's own ladder, and its default, never depended on her.
  assert.deepEqual(await create({}), {
    status: 201,
    seated: ['fairy-stockfish-duck-xiangqi-level-4'],
  });
});
