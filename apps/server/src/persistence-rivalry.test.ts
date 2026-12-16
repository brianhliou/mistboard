// The rivalry read (#1428): the profile-like gate, the counting filter (the
// Friends record's, so the two agree), private games, and the hidden-info
// regression that serializes the whole payload of a jieqi rivalry.

import type { IncomingMessage, ServerResponse } from 'node:http';
import { STANDARD_JIEQI_DEAL } from '@mistboard/game';
import { rivalryOgImagePath } from './og-rivalry.js';
import {
  type AccountSession,
  createAccountSession,
  createUser,
  headToHeadRecords,
  recordGameEnd,
  saveGameAnalysis,
} from './persistence.js';
import {
  assert,
  definePersistenceTests,
  pg,
  sha256,
  TEST_DATABASE_URL,
  test,
} from './persistence-test-support.js';
import { resetProfileBoardCache } from './profile-game-boards.js';
import type { RivalryResponse } from './rivalry.js';
import { loadPublicRivalryScore, tryHandle } from './routes/rivalry.js';
import './variant-tenant/register-tenants.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const START = new Date('2026-11-01T00:00:00Z');
const at = (days: number) => new Date(START.getTime() + days * DAY_MS);

definePersistenceTests('rivalry', () => {
  test('rivalry: both accounts must be linkable, and two different accounts', async () => {
    for (const [id, handle] of [
      ['rv_g_a', 'rvga'],
      ['rv_g_b', 'rvgb'],
      ['rv_g_priv', 'rvgpriv'],
      ['rv_g_closed', 'rvgclosed'],
    ] as const) {
      await makeUser(id, handle);
    }
    await runSql(`UPDATE users SET profile_visibility = 'private' WHERE id = 'rv_g_priv'`);
    await runSql(`UPDATE users SET closed_at = now() WHERE id = 'rv_g_closed'`);
    assert.equal((await get('/api/users/rvga/vs/rvgb')).status, 200);
    // Handles match without regard to case, as a profile's do.
    assert.equal((await get('/api/users/RVGA/vs/rvgb')).status, 200);
    for (const path of [
      '/api/users/rvga/vs/rvgpriv',
      '/api/users/rvgpriv/vs/rvga',
      '/api/users/rvga/vs/rvgclosed',
      '/api/users/rvga/vs/rvga',
      '/api/users/rvga/vs/nobodyhere',
    ]) {
      assert.equal((await get(path)).status, 404, path);
    }
    assert.equal((await get('/api/users/rvga/vs/bad%20handle')).status, 400);
  });

  test('rivalry: counted games only, scored from the first handle, matching the Friends record', async () => {
    for (const [id, handle] of [
      ['rv_c_a', 'rvca'],
      ['rv_c_b', 'rvcb'],
      ['rv_c_x', 'rvcx'],
    ] as const) {
      await makeUser(id, handle);
    }
    await game('xq_rv_c_1', { red: 'rv_c_a', black: 'rv_c_b', result: 'red-wins', at: at(1) });
    await game('xq_rv_c_2', { red: 'rv_c_b', black: 'rv_c_a', result: 'red-wins', at: at(2) });
    await game('xq_rv_c_3', { red: 'rv_c_b', black: 'rv_c_a', result: 'black-wins', at: at(3) });
    await game('xq_rv_c_4', { red: 'rv_c_a', black: 'rv_c_b', result: 'draw', at: at(4) });
    // Not counted: one side never moved, a guest seat, a bot game, a third player.
    await game('xq_rv_c_short', {
      red: 'rv_c_a',
      black: 'rv_c_b',
      result: 'red-wins',
      at: at(5),
      plyCount: 1,
    });
    await game('xq_rv_c_guest', { red: 'rv_c_a', black: null, result: 'red-wins', at: at(5) });
    await game('xq_rv_c_pve', {
      red: 'rv_c_a',
      black: 'rv_c_b',
      result: 'red-wins',
      at: at(5),
      mode: 'pve',
    });
    await game('xq_rv_c_x', { red: 'rv_c_a', black: 'rv_c_x', result: 'red-wins', at: at(5) });

    const { status, body } = await get('/api/users/rvca/vs/rvcb');
    assert.equal(status, 200);
    const rivalry = (JSON.parse(body) as { rivalry: RivalryResponse }).rivalry;
    assert.deepEqual(rivalry.score, { a: 2, b: 1, draws: 1, total: 4 });
    assert.deepEqual(
      rivalry.games.map((row) => [row.roomId, row.outcome, row.aSeat]),
      [
        ['xq_rv_c_4', 'draw', 'white'],
        ['xq_rv_c_3', 'a', 'black'],
        ['xq_rv_c_2', 'b', 'black'],
        ['xq_rv_c_1', 'a', 'white'],
      ],
    );
    assert.deepEqual(
      rivalry.series.map((point) => point.diff),
      [1, 0, 1, 1],
    );
    assert.deepEqual(
      rivalry.players.map((player) => player.handle),
      ['rvca', 'rvcb'],
    );
    assert.equal(rivalry.viewerSide, null);
    assert.equal(rivalry.games[0]?.reviewUrl, '/xiangqi/game/xq_rv_c_4');

    // The Friends row's record for the same pair says the same.
    const record = (await headToHeadRecords('rv_c_a', ['rv_c_b'])).get('rv_c_b');
    assert.deepEqual(record && [record.wins, record.draws, record.losses], [2, 1, 1]);

    // Swapped, the score turns round.
    const swapped = JSON.parse((await get('/api/users/rvcb/vs/rvca')).body) as {
      rivalry: RivalryResponse;
    };
    assert.deepEqual(swapped.rivalry.score, { a: 1, b: 2, draws: 1, total: 4 });

    // The score-only view says the same and carries nothing else.
    const scoreOnly = JSON.parse((await get('/api/users/rvca/vs/rvcb?view=score')).body) as {
      rivalry: Record<string, unknown>;
    };
    assert.deepEqual(Object.keys(scoreOnly.rivalry).sort(), [
      'firstGameAt',
      'lastGameAt',
      'players',
      'score',
      'viewerSide',
    ]);
    assert.deepEqual(scoreOnly.rivalry.score, { a: 2, b: 1, draws: 1, total: 4 });
  });

  test('rivalry: a private game shows only to the two who played it', async () => {
    for (const [id, handle] of [
      ['rv_p_a', 'rvpa'],
      ['rv_p_b', 'rvpb'],
      ['rv_p_x', 'rvpx'],
    ] as const) {
      await makeUser(id, handle);
    }
    await game('rv-p-public', { red: 'rv_p_a', black: 'rv_p_b', result: 'red-wins', at: at(1) });
    await game('rv-p-private', {
      red: 'rv_p_a',
      black: 'rv_p_b',
      result: 'red-wins',
      at: at(2),
      visibility: 'private',
    });
    const total = async (cookie: string) =>
      (
        JSON.parse((await get('/api/users/rvpa/vs/rvpb', cookie)).body) as {
          rivalry: RivalryResponse;
        }
      ).rivalry;
    assert.equal((await total('')).score.total, 1);
    assert.equal((await total(await makeSessionCookie('rv_p_x'))).score.total, 1);
    const asB = await total(await makeSessionCookie('rv_p_b'));
    assert.equal(asB.score.total, 2);
    assert.equal(asB.viewerSide, 'b');
  });

  // One score everywhere (decided 2026-12-15): the share card, its cache key,
  // the score-only read and the page a link opens count the same games. A
  // link or unlisted game counts on all of them; a private game on none,
  // because anyone the link reaches sees the card.
  test('rivalry: the share card and the page count the same games', async () => {
    for (const [id, handle] of [
      ['rv_o_a', 'rvoa'],
      ['rv_o_b', 'rvob'],
    ] as const) {
      await makeUser(id, handle);
    }
    await game('rv-o-public', { red: 'rv_o_a', black: 'rv_o_b', result: 'red-wins', at: at(1) });
    await game('rv-o-link', {
      red: 'rv_o_a',
      black: 'rv_o_b',
      result: 'black-wins',
      at: at(2),
      visibility: 'link',
    });
    await game('rv-o-unlisted', {
      red: 'rv_o_b',
      black: 'rv_o_a',
      result: 'draw',
      at: at(3),
      visibility: 'unlisted',
    });
    await game('rv-o-private', {
      red: 'rv_o_a',
      black: 'rv_o_b',
      result: 'red-wins',
      at: at(4),
      visibility: 'private',
    });
    await game('rv-o-private-seat', {
      red: 'rv_o_a',
      black: 'rv_o_b',
      result: 'red-wins',
      at: at(5),
      seatVisibility: 'private',
    });

    const page = (
      JSON.parse((await get('/api/users/rvoa/vs/rvob')).body) as { rivalry: RivalryResponse }
    ).rivalry;
    const scoreOnly = (
      JSON.parse((await get('/api/users/rvoa/vs/rvob?view=score')).body) as {
        rivalry: RivalryResponse;
      }
    ).rivalry;
    const card = await loadPublicRivalryScore('rvoa', 'rvob');
    assert.ok(card);
    assert.deepEqual(page.score, { a: 1, b: 1, draws: 1, total: 3 });
    assert.deepEqual(
      page.games.map((row) => row.roomId),
      ['rv-o-unlisted', 'rv-o-link', 'rv-o-public'],
    );
    assert.deepEqual(scoreOnly.score, page.score);
    assert.deepEqual(card.score, page.score);
    assert.ok(rivalryOgImagePath('rvoa', 'rvob', card.score).endsWith('&s=1-1-1'));
  });

  // Hidden-info regression: a jieqi rivalry whose deals differ only in pieces
  // nobody turned over serializes to the same bytes, analysis stored or not.
  test('rivalry: a jieqi payload is the same whatever the face-down pieces are', async () => {
    for (const [id, handle] of [
      ['rv_j_a', 'rvja'],
      ['rv_j_b', 'rvjb'],
    ] as const) {
      await makeUser(id, handle);
    }
    const rooms = Array.from({ length: 6 }, (_, i) => `jq_rv_hidden_${i}`);
    for (const [i, roomId] of rooms.entries()) {
      await game(roomId, {
        red: 'rv_j_a',
        black: 'rv_j_b',
        result: 'red-wins',
        at: at(i + 1),
        variant: 'jieqi',
        plyCount: 2,
      });
      await writeJieqiLog(roomId, STANDARD_JIEQI_DEAL);
      // An analysis row is never read for a hidden variant.
      await saveGameAnalysis(
        roomId,
        'pikafish-jieqi-analysis@1',
        12,
        [0, 1, 2].map((ply) => ({
          ply,
          cp: ply === 2 ? -900 : 0,
          mate: null,
          best: null,
        })) as never,
      );
    }
    resetProfileBoardCache();
    const first = (await get('/api/users/rvja/vs/rvjb')).body;
    // Black never moved and lost its b10 piece face down: swap every other
    // black piece.
    const reshuffled = {
      red: STANDARD_JIEQI_DEAL.red,
      black: [...STANDARD_JIEQI_DEAL.black].reverse(),
    };
    for (const roomId of rooms) await writeJieqiLog(roomId, reshuffled);
    resetProfileBoardCache();
    const second = (await get('/api/users/rvja/vs/rvjb')).body;
    assert.equal(second, first);
    // The planted failure the check must catch: a different piece under red's
    // b3, which red turned over, does change the payload.
    const revealedDiffers = {
      red: [...STANDARD_JIEQI_DEAL.red].reverse(),
      black: STANDARD_JIEQI_DEAL.black,
    };
    for (const roomId of rooms) await writeJieqiLog(roomId, revealedDiffers);
    resetProfileBoardCache();
    assert.notEqual((await get('/api/users/rvja/vs/rvjb')).body, first);

    const rivalry = (JSON.parse(first) as { rivalry: RivalryResponse }).rivalry;
    assert.equal(rivalry.score.total, 6);
    assert.ok(rivalry.games.every((row) => row.accuracy === null));
    assert.equal(rivalry.firstMistake, null);
    assert.deepEqual(rivalry.topGames, []);
    assert.deepEqual(
      rivalry.moments.map((moment) => moment.kind),
      ['longest'],
    );
    const board = rivalry.moments[0]?.board;
    assert.ok(board && board.variant === 'jieqi', 'the longest game draws its public final board');
  });
});

async function makeUser(id: string, handle: string): Promise<void> {
  await createUser({
    id,
    email: `${handle}@example.com`,
    emailVerifiedAt: START,
    handle,
    displayName: handle,
    now: START,
  });
}

async function makeSessionCookie(userId: string): Promise<string> {
  const sessionId = `sess_${userId}`;
  const token = `tok_${userId}`;
  const session: AccountSession = {
    id: sessionId,
    userId,
    tokenHash: sha256(token),
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
  };
  await createAccountSession(session);
  return `mistboard_session=${sessionId}.${token}`;
}

async function runSql(sql: string, params: unknown[] = []): Promise<void> {
  const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
  await client.connect();
  try {
    await client.query(sql, params);
  } finally {
    await client.end();
  }
}

// A finished jieqi log: red turns its b3 piece over by taking black's b10
// piece, then black resigns (profile-game-boards.test.ts's fixture).
async function writeJieqiLog(roomId: string, deal: unknown): Promise<void> {
  const events = [
    { type: 'room-created', at: 1, roomId, gameSpecId: 'jieqi', setup: deal },
    { type: 'seat-assigned', at: 2, roomId, clientId: 'r', seat: 'red' },
    { type: 'seat-assigned', at: 3, roomId, clientId: 'b', seat: 'black' },
    { type: 'move-played', at: 4, roomId, color: 'red', move: { from: 'b3', to: 'b10' } },
    { type: 'seat-resigned', at: 5, roomId, color: 'black' },
  ];
  await runSql('DELETE FROM events WHERE room_id = $1', [roomId]);
  for (const [seq, event] of events.entries()) {
    await runSql(
      'INSERT INTO events (room_id, seq, type, payload) VALUES ($1, $2, $3, $4::jsonb)',
      [roomId, seq, event.type, JSON.stringify(event)],
    );
  }
}

async function game(
  roomId: string,
  opts: {
    red: string | null;
    black: string | null;
    result: 'red-wins' | 'black-wins' | 'draw';
    at: Date;
    plyCount?: number;
    mode?: 'pvp' | 'pve';
    visibility?: 'public' | 'link' | 'unlisted' | 'private';
    seatVisibility?: 'public' | 'private';
    variant?: string;
  },
): Promise<void> {
  const seat = (color: 'red' | 'black', userId: string | null) => ({
    color,
    displayName: userId ?? 'Guest',
    subjectType: userId ? ('user' as const) : ('guest' as const),
    subjectId: userId,
    visibility: opts.seatVisibility ?? ('public' as const),
  });
  await recordGameEnd(roomId, {
    variant: opts.variant ?? 'xiangqi',
    mode: opts.mode ?? 'pvp',
    result: opts.result,
    termination: opts.result === 'draw' ? 'draw' : 'resignation',
    plyCount: opts.plyCount ?? 30,
    startedAt: opts.at,
    endedAt: new Date(opts.at.getTime() + 60_000),
    whiteClient: 'browser-a',
    blackClient: 'browser-b',
    whiteName: null,
    blackName: null,
    corpusId: null,
    visibility: opts.visibility ?? 'public',
    participants: [seat('red', opts.red), seat('black', opts.black)],
  } as Parameters<typeof recordGameEnd>[1]);
}

async function get(path: string, cookie = ''): Promise<{ status: number | null; body: string }> {
  const capture = {
    body: '',
    status: null as number | null,
    headers: {} as Record<string, string>,
    setHeader(name: string, value: string) {
      capture.headers[name.toLowerCase()] = value;
    },
    writeHead(status: number) {
      capture.status = status;
      return capture;
    },
    end(chunk?: string) {
      capture.body += chunk ?? '';
      return capture;
    },
  };
  const url = new URL(`http://localhost${path}`);
  const handled = await tryHandle(
    {},
    { method: 'GET', headers: { cookie } } as unknown as IncomingMessage,
    capture as unknown as ServerResponse,
    url.pathname,
    url,
  );
  assert.equal(handled, true);
  return capture;
}
