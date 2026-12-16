// Friends surface reads (#1427): head-to-head records, recent unfollowed
// opponents, friend correspondence games on the viewer's move, and the two
// relations routes that serve them.

import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  type AccountSession,
  blockUser,
  createAccountSession,
  createUser,
  followUser,
  headToHeadRecords,
  listFriendCorrespondenceYourMove,
  listRecentUnfollowedOpponents,
  recordGameEnd,
} from './persistence.js';
import {
  assert,
  definePersistenceTests,
  pg,
  sha256,
  TEST_DATABASE_URL,
  test,
} from './persistence-test-support.js';
import { clearPresence, touchPresence } from './presence.js';
import type { HttpApiContext } from './routes/lib.js';
import { tryHandle as tryHandleRelationsRoute } from './routes/relations.js';

const DAY_MS = 24 * 60 * 60 * 1000;

definePersistenceTests('friends', () => {
  test('head-to-head counts wins, draws and losses between two accounts only', async () => {
    const now = new Date('2026-12-01T00:00:00Z');
    for (const [id, handle] of [
      ['fr_viewer', 'frviewer'],
      ['fr_alice', 'fralice'],
      ['fr_bob', 'frbob'],
      ['fr_carol', 'frcarol'],
    ] as const) {
      await makeUser(id, handle, now);
    }
    const at = (days: number) => new Date(now.getTime() + days * DAY_MS);
    // Against alice: two wins (one from each color), a draw, a loss.
    await game('h2h-1', { white: 'fr_viewer', black: 'fr_alice', result: 'white-wins', at: at(1) });
    await game('h2h-2', { white: 'fr_alice', black: 'fr_viewer', result: 'black-wins', at: at(2) });
    await game('h2h-3', { white: 'fr_viewer', black: 'fr_alice', result: 'draw', at: at(3) });
    await game('h2h-4', { white: 'fr_alice', black: 'fr_viewer', result: 'white-wins', at: at(4) });
    // Not counted: one ply (only one side moved), a game against a guest.
    await game('h2h-short', {
      white: 'fr_viewer',
      black: 'fr_alice',
      result: 'white-wins',
      at: at(9),
      plyCount: 1,
    });
    await game('h2h-guest', { white: 'fr_viewer', black: null, result: 'white-wins', at: at(9) });
    // bob: one loss. carol: never played.
    await game('h2h-bob', { white: 'fr_bob', black: 'fr_viewer', result: 'white-wins', at: at(5) });

    const records = await headToHeadRecords('fr_viewer', ['fr_alice', 'fr_bob', 'fr_carol']);
    const alice = records.get('fr_alice');
    assert.deepEqual(alice && { wins: alice.wins, draws: alice.draws, losses: alice.losses }, {
      wins: 2,
      draws: 1,
      losses: 1,
    });
    assert.equal(
      alice?.lastGameAt.toISOString(),
      new Date(at(4).getTime() + 60_000).toISOString(),
      'the one-ply game is not the last game together',
    );
    const bob = records.get('fr_bob');
    assert.deepEqual(bob && { wins: bob.wins, draws: bob.draws, losses: bob.losses }, {
      wins: 0,
      draws: 0,
      losses: 1,
    });
    assert.equal(records.has('fr_carol'), false);
    // Only the asked ids: bob is absent when not asked for.
    assert.deepEqual(
      [...(await headToHeadRecords('fr_viewer', ['fr_alice'])).keys()],
      ['fr_alice'],
    );
    assert.equal((await headToHeadRecords('fr_viewer', [])).size, 0);
  });

  test('recent opponents: last 30 days, not followed, not private, not blocked', async () => {
    const now = new Date('2026-12-01T00:00:00Z');
    for (const [id, handle] of [
      ['fr_rv', 'frrv'],
      ['fr_dave', 'frdave'],
      ['fr_erin', 'frerin'],
      ['fr_fol', 'frfol'],
      ['fr_priv', 'frpriv'],
      ['fr_blocker', 'frblocker'],
      ['fr_blocked', 'frblocked'],
      ['fr_zoe', 'frzoe'],
    ] as const) {
      await makeUser(id, handle, now);
    }
    const ago = (days: number) => new Date(now.getTime() - days * DAY_MS);
    await game('ro-dave-1', { white: 'fr_rv', black: 'fr_dave', result: 'draw', at: ago(20) });
    await game('ro-dave-2', {
      white: 'fr_dave',
      black: 'fr_rv',
      result: 'white-wins',
      at: ago(10),
    });
    await game('ro-zoe', { white: 'fr_rv', black: 'fr_zoe', result: 'white-wins', at: ago(2) });
    await game('ro-erin', { white: 'fr_rv', black: 'fr_erin', result: 'draw', at: ago(40) });
    await game('ro-fol', { white: 'fr_rv', black: 'fr_fol', result: 'draw', at: ago(1) });
    await game('ro-priv', { white: 'fr_rv', black: 'fr_priv', result: 'draw', at: ago(1) });
    await game('ro-blocker', { white: 'fr_rv', black: 'fr_blocker', result: 'draw', at: ago(1) });
    await game('ro-blocked', { white: 'fr_rv', black: 'fr_blocked', result: 'draw', at: ago(1) });
    assert.equal((await followUser({ actorId: 'fr_rv', targetHandle: 'frfol', now })).ok, true);
    assert.equal((await blockUser({ actorId: 'fr_blocker', targetHandle: 'frrv', now })).ok, true);
    assert.equal((await blockUser({ actorId: 'fr_rv', targetHandle: 'frblocked', now })).ok, true);
    await runSql(`UPDATE users SET profile_visibility = 'private' WHERE id = 'fr_priv'`);
    await runSql(`UPDATE users SET flair = 'variant-xiangqi' WHERE id = 'fr_zoe'`);

    const recent = await listRecentUnfollowedOpponents('fr_rv', { now, limit: 10 });
    assert.deepEqual(
      recent.map((row) => [row.handle, row.games, row.flair]),
      [
        ['frzoe', 1, 'variant-xiangqi'],
        ['frdave', 2, null],
      ],
    );
    assert.equal((await listRecentUnfollowedOpponents('fr_rv', { now, limit: 1 })).length, 1);
  });

  test('friend correspondence games on your move: followed opponents, your seat on move', async () => {
    const now = new Date('2026-12-01T00:00:00Z');
    for (const [id, handle] of [
      ['fr_cv', 'frcv'],
      ['fr_cf', 'frcf'],
      ['fr_cpriv', 'frcpriv'],
      ['fr_cstranger', 'frcstranger'],
    ] as const) {
      await makeUser(id, handle, now);
    }
    for (const handle of ['frcf', 'frcpriv']) {
      assert.equal((await followUser({ actorId: 'fr_cv', targetHandle: handle, now })).ok, true);
    }
    await runSql(
      `UPDATE users SET profile_visibility = 'private', flair = 'variant-jieqi' WHERE id = 'fr_cpriv'`,
    );
    await runSql(`UPDATE users SET flair = 'variant-xiangqi' WHERE id = 'fr_cf'`);
    const due = (days: number) => new Date(now.getTime() + days * DAY_MS);
    // Viewer on move against a friend (two rooms), against a private friend,
    // against a stranger; and a friend room where the friend is on move.
    await correspondenceRoom('cr-friend-later', 'fr_cv', 'fr_cf', 'red', due(3));
    await correspondenceRoom('cr-friend-soon', 'fr_cv', 'fr_cf', 'red', due(1));
    await correspondenceRoom('cr-private', 'fr_cv', 'fr_cpriv', 'red', due(2));
    await correspondenceRoom('cr-stranger', 'fr_cv', 'fr_cstranger', 'red', due(1));
    await correspondenceRoom('cr-their-move', 'fr_cv', 'fr_cf', 'black', due(1));

    const games = await listFriendCorrespondenceYourMove('fr_cv');
    assert.deepEqual(
      games.map((g) => [g.roomId, g.opponentHandle, g.opponentFlair]),
      [
        ['cr-friend-soon', 'frcf', 'variant-xiangqi'],
        ['cr-private', null, null],
        ['cr-friend-later', 'frcf', 'variant-xiangqi'],
      ],
      'a private friend is listed by name only: no handle, no flair',
    );
    assert.equal(games[1]?.opponentName, 'frcpriv');
  });

  test('friends page route: records, flair, your move, recent opponents and no ids', async () => {
    const now = new Date();
    for (const [id, handle] of [
      ['fr_pv', 'frpv'],
      ['fr_pa', 'frpa'],
      ['fr_pb', 'frpb'],
      ['fr_pr', 'frpr'],
    ] as const) {
      await makeUser(id, handle, new Date('2026-07-01T00:00:00Z'));
    }
    for (const handle of ['frpa', 'frpb']) {
      assert.equal((await followUser({ actorId: 'fr_pv', targetHandle: handle, now })).ok, true);
    }
    await runSql(`UPDATE users SET flair = 'variant-xiangqi' WHERE id IN ('fr_pa', 'fr_pr')`);
    const ago = (days: number) => new Date(now.getTime() - days * DAY_MS);
    await game('pg-a1', { white: 'fr_pv', black: 'fr_pa', result: 'white-wins', at: ago(3) });
    await game('pg-a2', { white: 'fr_pv', black: 'fr_pa', result: 'draw', at: ago(2) });
    await game('pg-r', { white: 'fr_pr', black: 'fr_pv', result: 'white-wins', at: ago(1) });
    await correspondenceRoom('pg-corr', 'fr_pv', 'fr_pb', 'red', new Date(now.getTime() + DAY_MS));

    const cookie = await makeSessionCookie('fr_pv');
    const response = await get('/api/relations/friends', cookie);
    assert.equal(response.status, 200);
    const body = JSON.parse(response.body) as {
      following: Array<Record<string, unknown>>;
      total: number;
      yourMove: Array<Record<string, unknown>>;
      recentOpponents: Array<Record<string, unknown>>;
    };
    assert.equal(body.total, 2);
    const byHandle = new Map(body.following.map((row) => [row.handle, row]));
    const a = byHandle.get('frpa')!;
    assert.deepEqual(Object.keys(a).sort(), [
      'bestRating',
      'createdAt',
      'displayName',
      'flair',
      'gamesTotal',
      'handle',
      'lastGameAt',
      'lastSeenAt',
      'record',
      'title',
    ]);
    assert.equal(a.flair, 'variant-xiangqi');
    assert.deepEqual(a.record, { wins: 1, draws: 1, losses: 0 });
    assert.equal(a.lastGameAt, new Date(ago(2).getTime() + 60_000).toISOString());
    const b = byHandle.get('frpb')!;
    assert.equal(b.flair, null, 'flair is always present, null when unset');
    assert.equal(b.record, null);
    assert.equal(b.lastGameAt, null);
    assert.deepEqual(body.yourMove, [
      {
        roomUrl: '/room/pg-corr',
        gameSpecId: 'xiangqi',
        opponentName: 'frpb',
        opponentHandle: 'frpb',
        opponentFlair: null,
        dueAt: new Date(now.getTime() + DAY_MS).toISOString(),
      },
    ]);
    assert.deepEqual(
      body.recentOpponents.map((row) => [row.handle, row.flair, row.games]),
      [['frpr', 'variant-xiangqi', 1]],
    );
    assert.doesNotMatch(response.body, /fr_p[vabr]\b|userId|targetId|profileVisibility/);
  });

  test('followers and following payloads carry gated flair', async () => {
    const now = new Date('2026-07-01T00:00:00Z');
    for (const [id, handle] of [
      ['fr_gv', 'frgv'],
      ['fr_gpub', 'frgpub'],
      ['fr_gpriv', 'frgpriv'],
    ] as const) {
      await makeUser(id, handle, now);
    }
    for (const actor of ['fr_gpub', 'fr_gpriv']) {
      assert.equal((await followUser({ actorId: actor, targetHandle: 'frgv', now })).ok, true);
    }
    for (const handle of ['frgpub', 'frgpriv']) {
      assert.equal((await followUser({ actorId: 'fr_gv', targetHandle: handle, now })).ok, true);
    }
    await runSql(`UPDATE users SET flair = 'variant-xiangqi' WHERE id IN ('fr_gpub', 'fr_gpriv')`);
    await runSql(`UPDATE users SET profile_visibility = 'private' WHERE id = 'fr_gpriv'`);
    const cookie = await makeSessionCookie('fr_gv');
    for (const path of ['/api/relations/followers', '/api/relations/following']) {
      const response = await get(path, cookie);
      assert.equal(response.status, 200);
      const { entries } = JSON.parse(response.body) as {
        entries: Array<{ displayName: string; flair: unknown }>;
      };
      const flairs = Object.fromEntries(entries.map((row) => [row.displayName, row.flair]));
      assert.deepEqual(flairs, { frgpub: 'variant-xiangqi', frgpriv: null }, path);
    }
  });

  test('online-following: summary is a bare count; the full answer adds record, flair, game and your move', async () => {
    const now = new Date();
    for (const [id, handle] of [
      ['fr_ov', 'frov'],
      ['fr_oa', 'froa'],
    ] as const) {
      await makeUser(id, handle, new Date('2026-07-01T00:00:00Z'));
    }
    assert.equal((await followUser({ actorId: 'fr_ov', targetHandle: 'froa', now })).ok, true);
    await runSql(`UPDATE users SET flair = 'variant-xiangqi' WHERE id = 'fr_oa'`);
    await game('ol-1', {
      white: 'fr_ov',
      black: 'fr_oa',
      result: 'black-wins',
      at: new Date(now.getTime() - DAY_MS),
    });
    await correspondenceRoom('ol-corr', 'fr_ov', 'fr_oa', 'red', new Date(now.getTime() + DAY_MS));
    const cookie = await makeSessionCookie('fr_ov');
    clearPresence();
    touchPresence({
      id: 'fr_oa',
      handle: 'froa',
      displayName: 'froa',
      profileVisibility: 'public',
    });

    const ctx = {
      rooms: new Map([
        [
          'live-1',
          {
            mode: 'pvp',
            gameSpecId: 'xiangqi',
            timeControl: { initialMs: 300_000, incrementMs: 3_000 },
            projection: { variant: 'xiangqi', state: { status: { type: 'playing' } } },
            clients: new Set([{ id: 'c1', userId: 'fr_oa', seat: 'red' }]),
          },
        ],
      ]),
    } as unknown as HttpApiContext;

    const summary = await get('/api/relations/online-following?summary=1', cookie, ctx);
    assert.deepEqual(JSON.parse(summary.body), { count: 1 });

    const full = await get('/api/relations/online-following', cookie, ctx);
    const body = JSON.parse(full.body) as {
      players: Array<Record<string, unknown>>;
      count: number;
      yourMoveCount: number;
      lastSeen?: unknown;
    };
    assert.equal(body.count, 1);
    assert.equal(body.yourMoveCount, 1);
    assert.equal('lastSeen' in body, false, 'empty-state extras only when nobody is online');
    assert.deepEqual(body.players[0], {
      handle: 'froa',
      displayName: 'froa',
      title: null,
      flair: 'variant-xiangqi',
      rating: null,
      record: { wins: 0, draws: 0, losses: 1 },
      playing: true,
      roomUrl: '/room/live-1',
      game: { gameSpecId: 'xiangqi', timeControl: { initialMs: 300_000, incrementMs: 3_000 } },
    });
    assert.doesNotMatch(full.body, /fr_o[va]\b|userId/);
    clearPresence();
  });

  test('online-following with nobody online names the last friend seen and recent opponents', async () => {
    const now = new Date();
    for (const [id, handle] of [
      ['fr_ev', 'frev'],
      ['fr_eold', 'freold'],
      ['fr_enew', 'frenew'],
      ['fr_epriv', 'frepriv'],
      ['fr_eopp', 'freopp'],
    ] as const) {
      await makeUser(id, handle, new Date('2026-07-01T00:00:00Z'));
    }
    for (const handle of ['freold', 'frenew', 'frepriv']) {
      assert.equal((await followUser({ actorId: 'fr_ev', targetHandle: handle, now })).ok, true);
    }
    const ago = (hours: number) => new Date(now.getTime() - hours * 60 * 60 * 1000);
    await runSql(`UPDATE users SET last_seen_at = $1 WHERE id = 'fr_eold'`, [ago(48)]);
    await runSql(`UPDATE users SET last_seen_at = $1 WHERE id = 'fr_enew'`, [ago(5)]);
    await runSql(
      `UPDATE users SET last_seen_at = $1, profile_visibility = 'private' WHERE id = 'fr_epriv'`,
      [ago(1)],
    );
    await game('eo-1', { white: 'fr_ev', black: 'fr_eopp', result: 'draw', at: ago(30) });
    const cookie = await makeSessionCookie('fr_ev');
    clearPresence();
    const response = await get('/api/relations/online-following', cookie, {
      rooms: new Map(),
    } as unknown as HttpApiContext);
    const body = JSON.parse(response.body) as Record<string, unknown>;
    assert.equal(body.count, 0);
    assert.deepEqual(body.lastSeen, {
      handle: 'frenew',
      displayName: 'frenew',
      lastSeenAt: ago(5).toISOString(),
    });
    assert.deepEqual(
      (body.recentOpponents as Array<{ handle: string }>).map((row) => row.handle),
      ['freopp'],
    );
  });
});

async function makeUser(id: string, handle: string, now: Date): Promise<void> {
  await createUser({
    id,
    email: `${handle}@example.com`,
    emailVerifiedAt: now,
    handle,
    displayName: handle,
    now,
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

// A completed pvp game between two seats; a null seat is a guest.
async function game(
  roomId: string,
  opts: {
    white: string | null;
    black: string | null;
    result: 'white-wins' | 'black-wins' | 'draw';
    at: Date;
    plyCount?: number;
  },
): Promise<void> {
  const seat = (color: 'white' | 'black', userId: string | null) => ({
    color,
    displayName: userId ?? 'Guest',
    subjectType: userId ? ('user' as const) : ('guest' as const),
    subjectId: userId,
    visibility: 'public' as const,
  });
  await recordGameEnd(roomId, {
    variant: 'dark-chess',
    mode: 'pvp',
    result: opts.result,
    termination: opts.result === 'draw' ? 'draw' : 'king-captured',
    plyCount: opts.plyCount ?? 9,
    startedAt: opts.at,
    endedAt: new Date(opts.at.getTime() + 60_000),
    whiteClient: 'browser-a',
    blackClient: 'browser-b',
    whiteName: null,
    blackName: null,
    corpusId: null,
    visibility: 'public',
    participants: [seat('white', opts.white), seat('black', opts.black)],
  });
}

// An active correspondence room: both seats held by accounts, `onMove` the
// seat whose deadline row exists.
async function correspondenceRoom(
  roomId: string,
  redUserId: string,
  blackUserId: string,
  onMove: 'red' | 'black',
  dueAt: Date,
): Promise<void> {
  const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
  await client.connect();
  try {
    for (const [seat, userId] of [
      ['red', redUserId],
      ['black', blackUserId],
    ] as const) {
      await client.query(
        `INSERT INTO room_seat_tokens
           (room_id, seat, client_id, token_hash, user_id, issued_at, last_seen_at, revoked_at)
         VALUES ($1, $2, $3, $4, $5, now(), now(), NULL)`,
        [roomId, seat, `client-${roomId}-${seat}`, sha256(`${roomId}-${seat}`), userId],
      );
    }
    await client.query(
      `INSERT INTO room_deadlines (room_id, game_spec_id, seat, seat_user_id, due_at)
       VALUES ($1, 'xiangqi', $2, $3, $4)`,
      [roomId, onMove, onMove === 'red' ? redUserId : blackUserId, dueAt],
    );
  } finally {
    await client.end();
  }
}

async function get(
  path: string,
  cookie: string,
  ctx: HttpApiContext = { rooms: new Map() } as unknown as HttpApiContext,
): Promise<{ status: number | null; body: string }> {
  const capture = {
    body: '',
    status: null as number | null,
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
  const handled = await tryHandleRelationsRoute(
    ctx,
    { method: 'GET', headers: { cookie } } as unknown as IncomingMessage,
    capture as unknown as ServerResponse,
    url.pathname,
    url,
  );
  assert.equal(handled, true);
  return capture;
}
