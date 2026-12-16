// A finished game names an account by its current username, not the one its
// seat was saved with: a rename reaches every past game page, crosstable and
// export (lichess does the same, PGN tags included). Guests, closed accounts,
// private profiles and private seats keep what was saved.
import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { dirname, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import './variant-tenant/register-tenants.js';
import type { CrosstableResponse } from './crosstable.js';
import { resolveGameExport } from './game-export-tenant.js';
import {
  appendRoomEvent,
  closeUserAccount,
  getGameSummary,
  loadRoom,
  recordGameEnd,
} from './persistence.js';
import type { GameVisibility } from './persistence-game-lifecycle.js';
import type { GameParticipantSubjectType } from './persistence-games.js';
import {
  assert,
  definePersistenceTests,
  pg,
  TEST_DATABASE_URL,
  test,
} from './persistence-test-support.js';
import { tryHandle } from './routes/games.js';
import { type HttpApiContext, postgameGameSummary } from './routes/lib.js';
import { buildTenantGameSummary } from './variant-tenant/events.js';
import { createTenantRuntimeRoomFromEvents } from './variant-tenant/runtime.js';
import { xiangqiTenant } from './xiangqi-tenant.js';

const FIXTURES = resolve(dirname(fileURLToPath(import.meta.url)), '../fixtures/variant-postgame');

type Seat = {
  subjectType: GameParticipantSubjectType;
  subjectId: string;
  displayName: string;
  visibility?: GameVisibility;
};

async function seedGame(roomId: string, red: Seat, black: Seat): Promise<void> {
  const events = readFileSync(`${FIXTURES}/xiangqi.jsonl`, 'utf8')
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => ({ ...(JSON.parse(line) as Record<string, unknown>), roomId }));
  const hydration = createTenantRuntimeRoomFromEvents(xiangqiTenant, events as never[]);
  assert.ok(hydration.ok);
  for (const [seq, event] of events.entries()) {
    await appendRoomEvent(roomId, seq, event as never);
  }
  const ended = new Date('2026-08-10T12:00:00Z');
  await recordGameEnd(roomId, {
    ...buildTenantGameSummary(xiangqiTenant, hydration.room),
    mode: 'pvp',
    visibility: 'public',
    rated: false,
    startedAt: new Date(ended.getTime() - 10 * 60 * 1000),
    endedAt: ended,
    corpusId: null,
    initialMs: 300_000,
    incrementMs: 3_000,
    participants: [
      { color: 'red', visibility: 'public', ...red },
      { color: 'black', visibility: 'public', ...black },
    ],
  });
}

async function sql(text: string): Promise<void> {
  const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
  await client.connect();
  try {
    await client.query(text);
  } finally {
    await client.end();
  }
}

async function payloadNames(roomId: string): Promise<string[]> {
  const summary = await getGameSummary(roomId);
  assert.ok(summary, roomId);
  return postgameGameSummary(summary).players.map((player) => player.name);
}

function pgn(roomId: string, summary: Awaited<ReturnType<typeof getGameSummary>>, events: unknown) {
  const result = resolveGameExport({ roomId, format: 'pgn', summary, events: events as never });
  assert.equal(result.status, 200);
  return String(result.body);
}

async function crosstable(roomId: string): Promise<CrosstableResponse> {
  const url = `/api/games/${encodeURIComponent(roomId)}/crosstable`;
  const request = Readable.from([]) as unknown as IncomingMessage;
  request.method = 'GET';
  request.url = url;
  request.headers = {};
  Object.defineProperty(request, 'socket', { value: { remoteAddress: '127.0.0.1' } });
  let body = '';
  const response = {
    writeHead: () => response,
    end: (chunk?: string) => {
      body += chunk ?? '';
      return response;
    },
  };
  const parsed = new URL(url, 'http://localhost');
  const ctx = { rooms: new Map(), inMemoryGameSummary: () => null } as unknown as HttpApiContext;
  const handled = await tryHandle(
    ctx,
    request,
    response as unknown as ServerResponse,
    parsed.pathname,
    parsed,
  );
  assert.equal(handled, true);
  return JSON.parse(body) as CrosstableResponse;
}

definePersistenceTests('renamed player names', () => {
  test('a renamed account shows its current username on the game, its crosstable and its PGN; a guest keeps its saved name', async () => {
    // Both seats were saved under the names the accounts had then.
    await sql(
      `INSERT INTO users (id, email, handle, display_name)
       VALUES ('rn-a', 'rn-a@example.com', 'riverhorse', 'riverhorse'),
              ('rn-b', 'rn-b@example.com', 'blackcannon', 'blackcannon')`,
    );
    const a = { subjectType: 'user', subjectId: 'rn-a', displayName: 'oldhorse' } as const;
    const b = { subjectType: 'user', subjectId: 'rn-b', displayName: 'blackcannon' } as const;
    await seedGame('xq_rename_pair', a, b);
    await seedGame('xq_rename_guest', a, {
      subjectType: 'guest',
      subjectId: 'device-rn',
      displayName: 'Guest 42',
    });

    assert.deepEqual(await payloadNames('xq_rename_pair'), ['riverhorse', 'blackcannon']);
    assert.deepEqual(await payloadNames('xq_rename_guest'), ['riverhorse', 'Guest 42']);

    const table = await crosstable('xq_rename_pair');
    assert.equal(table.available, true);
    if (table.available) {
      assert.deepEqual(
        table.players.map((player) => [player.name, player.handle]),
        [
          ['riverhorse', 'riverhorse'],
          ['blackcannon', 'blackcannon'],
        ],
      );
    }

    const text = pgn(
      'xq_rename_pair',
      await getGameSummary('xq_rename_pair'),
      await loadRoom('xq_rename_pair'),
    );
    assert.match(text, /\[Red "riverhorse"\]/);
    assert.doesNotMatch(text, /oldhorse/);
  });

  test('a closed account keeps the name the closure wrote, a private profile keeps its saved name, and a private seat stays Anonymous', async () => {
    await sql(
      `INSERT INTO users (id, email, handle, display_name, profile_visibility)
       VALUES ('rn-closer', 'rn-closer@example.com', 'closerhandle', 'closerhandle', 'public'),
              ('rn-hidden', 'rn-hidden@example.com', 'hiddennow', 'hiddennow', 'private'),
              ('rn-seat', 'rn-seat@example.com', 'seatnow', 'seatnow', 'public')`,
    );
    const guest = { subjectType: 'guest', subjectId: 'device-x', displayName: 'Guest' } as const;
    await seedGame(
      'xq_rename_closed',
      { subjectType: 'user', subjectId: 'rn-closer', displayName: 'closerold' },
      guest,
    );
    await seedGame(
      'xq_rename_hidden',
      { subjectType: 'user', subjectId: 'rn-hidden', displayName: 'hiddenthen' },
      guest,
    );
    await seedGame(
      'xq_rename_private_seat',
      { subjectType: 'user', subjectId: 'rn-seat', displayName: 'seatthen', visibility: 'private' },
      guest,
    );

    assert.deepEqual(
      await closeUserAccount(
        'rn-closer',
        {
          closedEmailHash: 'rn-closed-email-hash',
          closedHandle: 'closed-rn0123456789ab',
          placeholderEmail: 'closed-rn0123456789ab@closed.mistboard.invalid',
        },
        new Date(),
      ),
      { ok: true },
    );

    assert.deepEqual(await payloadNames('xq_rename_closed'), ['closed-rn0123456789ab', 'Guest']);
    // A private profile's join resolves nothing, so nothing new is named.
    assert.deepEqual(await payloadNames('xq_rename_hidden'), ['hiddenthen', 'Guest']);
    // A private seat reads 'Anonymous' publicly; server-side it keeps the saved
    // name, never the current handle.
    assert.deepEqual(await payloadNames('xq_rename_private_seat'), ['Anonymous', 'Guest']);
    const seat = (await getGameSummary('xq_rename_private_seat'))?.participants?.[0];
    assert.equal(seat?.displayName, 'seatthen');
    const text = pgn(
      'xq_rename_private_seat',
      await getGameSummary('xq_rename_private_seat'),
      await loadRoom('xq_rename_private_seat'),
    );
    assert.match(text, /\[Red "Anonymous"\]/);
    assert.doesNotMatch(text, /seatnow|seatthen/);
  });
});
