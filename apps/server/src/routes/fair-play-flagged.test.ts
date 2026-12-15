import assert from 'node:assert/strict';
import type { IncomingMessage, ServerResponse } from 'node:http';
import test from 'node:test';
import type { FairPlayFlaggedGame } from '../persistence-fair-play-scores.js';
import { fairPlayFlaggedForApi, tryHandle } from './fair-play-flagged.js';

/** A flagged jieqi game whose row arrives carrying what a hidden-information
 * viewer may never see: the deal, the setup, the moves and the analysis. The
 * route must drop every one of them. */
function leakyJieqiRow(): FairPlayFlaggedGame {
  const row = {
    gameId: 'jq_flagged',
    color: 'red',
    accountId: 'user_alice',
    handle: 'alice',
    displayName: 'Alice',
    opponent: 'Jieqi bot',
    mode: 'pve',
    variant: 'jieqi',
    timeClass: 'blitz',
    endedAt: '2026-12-12T10:00:00.000Z',
    signals: {
      fastReplies: { value: 0.9, line: 0.5, over: true, samples: 30, hiddenPieces: 'r1c2:chariot' },
      flatTimes: { value: 0.1, line: 0.35, over: true, samples: 30 },
    },
    signalsOver: 2,
    engineStatus: 'done',
    scorerVersion: 1,
    deal: { a1: 'chariot', b1: 'horse' },
    setup: { hiddenDeal: ['cannon', 'soldier'] },
    moves: ['a3a4', 'b9b8'],
    analysis: [{ ply: 0, cp: 10, best: 'a3a4' }],
    events: [{ type: 'room-created' }],
  };
  return row as unknown as FairPlayFlaggedGame;
}

test('the flagged payload carries no moves, deal, setup or analysis of a hidden-info game', async () => {
  const result = await fairPlayFlaggedForApi(new URLSearchParams(), async () => [leakyJieqiRow()]);
  assert.equal(result.status, 200);
  const wire = JSON.stringify(result.payload);
  for (const secret of ['chariot', 'horse', 'cannon', 'soldier', 'a3a4', 'b9b8', 'room-created']) {
    assert.equal(wire.includes(secret), false, `payload leaks ${secret}`);
  }
  for (const key of ['deal', 'setup', 'moves', 'analysis', 'events', 'hiddenPieces', 'samples']) {
    assert.equal(wire.includes(`"${key}"`), false, `payload carries ${key}`);
  }
  const [game] = (result.payload as { games: Record<string, unknown>[] }).games;
  assert.deepEqual(Object.keys(game!).sort(), [
    'accountId',
    'color',
    'displayName',
    'endedAt',
    'engineStatus',
    'gameId',
    'handle',
    'mode',
    'opponent',
    'scorerVersion',
    'signals',
    'signalsOver',
    'timeClass',
    'variant',
  ]);
  assert.deepEqual(game!.signals, {
    fastReplies: { value: 0.9, line: 0.5, over: true },
    flatTimes: { value: 0.1, line: 0.35, over: true },
  });
});

test('a bad limit is a 400 and never reaches persistence', async () => {
  let called = false;
  const result = await fairPlayFlaggedForApi(new URLSearchParams({ limit: '0' }), async () => {
    called = true;
    return [];
  });
  assert.deepEqual(result, { status: 400, payload: { error: 'invalid_limit' } });
  assert.equal(called, false);
});

test('the flagged route requires an admin session in production', async () => {
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    const response = captureResponse();
    const handled = await tryHandle(
      {},
      { method: 'GET', headers: {} } as IncomingMessage,
      response,
      '/api/admin/fair-play/flagged',
      new URL('http://test.local/api/admin/fair-play/flagged'),
    );
    assert.equal(handled, true);
    assert.equal(response.statusCode, 403);
    assert.deepEqual(JSON.parse(response.body), { error: 'admin_required' });
  } finally {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
  }
});

test('other paths fall through', async () => {
  const handled = await tryHandle(
    {},
    { method: 'GET', headers: {} } as IncomingMessage,
    captureResponse(),
    '/api/admin/accounts',
    new URL('http://test.local/api/admin/accounts'),
  );
  assert.equal(handled, false);
});

type ResponseCapture = { statusCode: number; body: string };

function captureResponse(): ServerResponse & ResponseCapture {
  const capture = {
    statusCode: 200,
    headers: {} as Record<string, string | string[]>,
    body: '',
    writeHead(statusCode: number, headers: Record<string, string | string[]> = {}) {
      this.statusCode = statusCode;
      this.headers = headers;
      return this;
    },
    setHeader() {
      return this;
    },
    end(chunk?: string) {
      if (chunk) this.body += chunk;
      return this;
    },
  };
  return capture as unknown as ServerResponse & ResponseCapture;
}
