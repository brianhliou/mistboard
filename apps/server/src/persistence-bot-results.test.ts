import type { IncomingMessage, ServerResponse } from 'node:http';
import { createUser, recordGameEnd } from './persistence.js';
import { BOT_RESULT_GAMES, loadBotResults } from './persistence-bot-results.js';
import { getPool } from './persistence-db.js';
import { assert, definePersistenceTests, test } from './persistence-test-support.js';
import { tryHandle } from './routes/bot-results.js';

const START = Date.parse('2026-12-01T00:00:00Z');
const DEVICE = 'device-results-1';
const L2 = 'fairy-stockfish-xiangqi-level-2';
const L6 = 'fairy-stockfish-xiangqi-level-6';
let games = 0;

async function game(opts: {
  player?: { type: 'user' | 'guest'; id: string };
  color?: 'red' | 'black';
  engineId?: string;
  result: 'red-wins' | 'black-wins' | 'draw';
  variant?: string;
  plyCount?: number;
  undo?: boolean;
}): Promise<void> {
  games += 1;
  const roomId = `xq_br_${games}`;
  const color = opts.color ?? 'red';
  const player = opts.player ?? { type: 'guest', id: DEVICE };
  const engineId = opts.engineId ?? L2;
  await recordGameEnd(roomId, {
    variant: opts.variant ?? 'xiangqi',
    mode: 'pve',
    result: opts.result,
    termination: opts.result === 'draw' ? 'draw' : 'resignation',
    plyCount: opts.plyCount ?? 30,
    startedAt: new Date(START + games * 60_000),
    endedAt: new Date(START + games * 60_000 + 30_000),
    whiteClient: 'browser-a',
    blackClient: 'browser-b',
    whiteName: null,
    blackName: null,
    corpusId: null,
    visibility: 'public',
    participants: [
      {
        color,
        displayName: 'Player',
        subjectType: player.type,
        subjectId: player.id,
        visibility: 'public',
      },
      {
        color: color === 'red' ? 'black' : 'red',
        displayName: 'Bot',
        subjectType: 'bot',
        subjectId: 'some-bot',
        engineId,
        visibility: 'public',
      },
    ],
  } as unknown as Parameters<typeof recordGameEnd>[1]);
  if (opts.undo) {
    await getPool().query(
      `INSERT INTO events (room_id, seq, type, payload) VALUES ($1, 9, 'position-restored', '{}')`,
      [roomId],
    );
  }
}

async function ask(path: string, headers: Record<string, string> = {}) {
  const capture = { body: '', status: 0 };
  const url = new URL(`http://localhost${path}`);
  await tryHandle(
    {},
    { method: 'GET', headers } as unknown as IncomingMessage,
    {
      setHeader() {},
      writeHead(status: number) {
        capture.status = status;
        return this;
      },
      end(chunk?: string) {
        capture.body += chunk ?? '';
      },
    } as unknown as ServerResponse,
    url.pathname,
    url,
  );
  return { status: capture.status, body: JSON.parse(capture.body) as Record<string, unknown> };
}

definePersistenceTests('bot results', () => {
  test('bot results: counted per engine, from either seat, one game and one player only', async () => {
    await game({ result: 'red-wins' });
    await game({ result: 'red-wins', color: 'black' });
    await game({ result: 'draw' });
    await game({ result: 'black-wins', engineId: L6 });
    // Not theirs, or not a result that counts.
    await game({ result: 'red-wins', player: { type: 'guest', id: 'device-other-1' } });
    await game({ result: 'red-wins', variant: 'jieqi' });
    await game({ result: 'red-wins', plyCount: 1 });
    await game({ result: 'red-wins', undo: true });
    assert.deepEqual(await loadBotResults({ deviceId: DEVICE }, 'xiangqi'), [
      { engineId: L2, wins: 1, draws: 1, losses: 1 },
      { engineId: L6, wins: 0, draws: 0, losses: 1 },
    ]);
  });

  test('bot results: only the newest games against a level count', async () => {
    for (let i = 0; i < 5; i += 1) await game({ result: 'black-wins' });
    for (let i = 0; i < BOT_RESULT_GAMES; i += 1) await game({ result: 'red-wins' });
    assert.deepEqual(await loadBotResults({ deviceId: DEVICE }, 'xiangqi'), [
      { engineId: L2, wins: BOT_RESULT_GAMES, draws: 0, losses: 0 },
    ]);
  });

  test('bot results: an account and a device with the same id stay apart', async () => {
    await createUser({
      id: DEVICE,
      email: 'br@example.com',
      emailVerifiedAt: new Date(START),
      handle: 'brplayer',
      displayName: 'brplayer',
      now: new Date(START),
    });
    await game({ result: 'red-wins', player: { type: 'user', id: DEVICE } });
    assert.deepEqual(await loadBotResults({ deviceId: DEVICE }, 'xiangqi'), []);
    assert.equal((await loadBotResults({ userId: DEVICE }, 'xiangqi')).length, 1);
  });

  test('bot results route: a device sees its own, nobody else sees any', async () => {
    await game({ result: 'red-wins' });
    const path = '/api/me/bot-results?gameSpecId=xiangqi';
    assert.deepEqual(await ask(path, { 'x-mistboard-device-id': DEVICE }), {
      status: 200,
      body: { results: [{ engineId: L2, wins: 1, draws: 0, losses: 0 }] },
    });
    assert.deepEqual((await ask(path)).body, { results: [] });
    assert.equal((await ask('/api/me/bot-results?gameSpecId=nope')).status, 400);
  });
});
