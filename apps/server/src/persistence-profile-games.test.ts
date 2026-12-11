// The profile Games list's result and opponent filters: the owner's seat
// decides the result, and a private account is never matchable.

import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { GAME_SPECS, isPublicGameSpec } from '@mistboard/game';
import { parseGamePageCursor } from './game-page-cursor.js';
import { createUser, getUserGamesPage, getUserProfileByHandle } from './persistence.js';
import type { ProfileGameCounts, ProfileGameFilters } from './persistence-profiles.js';
import {
  assert,
  definePersistenceTests,
  pg,
  TEST_DATABASE_URL,
  test,
} from './persistence-test-support.js';
import { resetProfileOpeningCache } from './profile-game-openings.js';
import { tryHandle as tryHandleUsers } from './routes/users.js';
// Side-effect import, as index.ts does: the game-page check reads the registry.
import './variant-tenant/register-tenants.js';
import {
  noteUnreplayableTenantGame,
  resetTenantReplayGuardForTests,
} from './variant-tenant/replay-guard.js';

const NOW = new Date('2026-09-01T00:00:00Z');

async function sql(text: string, params: unknown[] = []): Promise<void> {
  const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
  await client.connect();
  try {
    await client.query(text, params);
  } finally {
    await client.end();
  }
}

async function seedUsers(): Promise<void> {
  for (const [id, handle, visibility] of [
    ['u_alice', 'alice', 'public'],
    ['u_bob', 'bob', 'public'],
    ['u_carol', 'carol', 'private'],
  ] as const) {
    await createUser({
      id,
      email: `${handle}@example.com`,
      emailVerifiedAt: NOW,
      handle,
      displayName: handle,
      profileVisibility: visibility,
      now: NOW,
    });
  }
}

type Seat = {
  color: string;
  subjectType: 'user' | 'guest';
  subjectId: string;
  visibility?: string;
};

// A list row only: the Games list reads games + game_participants.
async function seedRow(
  roomId: string,
  variant: string,
  result: string,
  endedAt: string,
  seats: Seat[],
  visibility = 'public',
): Promise<void> {
  await sql(
    `INSERT INTO games (room_id, variant, result, termination, ply_count, started_at, ended_at,
       mode, status, visibility)
     VALUES ($1, $2, $3, 'resignation', 30, $4::timestamptz - interval '10 minutes', $4, 'pvp',
       'completed', $5)`,
    [roomId, variant, result, endedAt, visibility],
  );
  for (const seat of seats) {
    await sql(
      `INSERT INTO game_participants (game_id, color, subject_type, subject_id, display_name, visibility)
       VALUES ($1, $2, $3, $4, $4, $5)`,
      [roomId, seat.color, seat.subjectType, seat.subjectId, seat.visibility ?? 'public'],
    );
  }
}

const alice = (color: string, visibility = 'public'): Seat => ({
  color,
  subjectType: 'user',
  subjectId: 'u_alice',
  visibility,
});
const user = (id: string, color: string): Seat => ({ color, subjectType: 'user', subjectId: id });
const guest = (color: string): Seat => ({ color, subjectType: 'guest', subjectId: `g-${color}` });

async function seedList(): Promise<void> {
  await seedUsers();
  await seedRow('pg_win_bob', 'xiangqi', 'red-wins', '2026-08-01T10:00:00Z', [
    alice('red'),
    user('u_bob', 'black'),
  ]);
  await seedRow('pg_loss_bob', 'xiangqi', 'red-wins', '2026-08-02T10:00:00Z', [
    user('u_bob', 'red'),
    alice('black'),
  ]);
  await seedRow('pg_draw', 'jungle', 'draw', '2026-08-03T10:00:00Z', [
    alice('red'),
    guest('black'),
  ]);
  await seedRow('pg_win_carol', 'dark-chess', 'white-wins', '2026-08-04T10:00:00Z', [
    alice('white'),
    user('u_carol', 'black'),
  ]);
  // Alice marked her seat private: hers to see, nobody else's.
  await seedRow('pg_win_private', 'xiangqi', 'black-wins', '2026-08-05T10:00:00Z', [
    guest('red'),
    alice('black', 'private'),
  ]);
}

const ids = (page: { games: { roomId: string }[] } | null) =>
  (page?.games ?? []).map((game) => game.roomId).sort();

type Captured = { status: number; headers: Record<string, string>; body: Buffer };

function fakeRequest(pathname: string): IncomingMessage {
  return {
    method: 'GET',
    url: pathname,
    headers: {},
    socket: { remoteAddress: '127.0.0.1' },
  } as unknown as IncomingMessage;
}

async function callUsersRoute(pathname: string, query = ''): Promise<Captured> {
  const captured: Captured = { status: 0, headers: {}, body: Buffer.alloc(0) };
  const response = {
    writeHead(status: number) {
      captured.status = status;
      return this;
    },
    end(chunk?: string) {
      if (chunk) captured.body = Buffer.from(chunk);
    },
  } as unknown as ServerResponse;
  const url = query ? `${pathname}?${query}` : pathname;
  await tryHandleUsers({}, fakeRequest(url), response, pathname, new URL(`http://localhost${url}`));
  return captured;
}

type MarkedRow = { roomId: string; unavailable?: string };
const marks = (rows: MarkedRow[]) =>
  Object.fromEntries(rows.map((row) => [row.roomId, row.unavailable ?? null]));

test('game page cursors accept only a timestamp and id tuple (#630)', () => {
  const endedAt = '2026-10-23T12:00:00.000Z';
  assert.equal(parseGamePageCursor(null), null);
  assert.deepEqual(parseGamePageCursor(JSON.stringify([endedAt, 'room-1'])), {
    endedAt,
    roomId: 'room-1',
  });
  for (const raw of [
    '',
    'bad',
    'null',
    '{}',
    '[]',
    '[1,2]',
    JSON.stringify(['not-a-date', 'room-1']),
    JSON.stringify(['2026-02-30T00:00:00.000Z', 'room-1']),
    JSON.stringify([endedAt, '']),
    JSON.stringify([endedAt, 'room-1', 'extra']),
    JSON.stringify([endedAt, 'x'.repeat(257)]),
  ]) {
    assert.equal(parseGamePageCursor(raw), undefined, raw);
  }
});

definePersistenceTests('profile games filters', () => {
  test('Fanfanqi profile activity agrees with its filtered games across private seats and results', async () => {
    await seedUsers();
    for (const [id, result, color, visibility] of [
      ['ffq_win', 'red-wins', 'red', 'public'],
      ['ffq_loss', 'red-wins', 'black', 'public'],
      ['ffq_draw', 'draw', 'black', 'public'],
      ['ffq_private_seat', 'black-wins', 'black', 'private'],
    ] as const) {
      await seedRow(id, 'ffq-banqi', result, '2026-08-06T10:00:00Z', [
        alice(color, visibility),
        guest(color === 'red' ? 'black' : 'red'),
      ]);
    }
    await seedRow(
      'ffq_private_game',
      'ffq-banqi',
      'red-wins',
      '2026-08-07T10:00:00Z',
      [alice('red'), guest('black')],
      'private',
    );
    await seedRow('ffq_unfinished', 'ffq-banqi', 'red-wins', '2026-08-08T10:00:00Z', [
      alice('red'),
      guest('black'),
    ]);
    await sql(
      `UPDATE games SET status = 'running', result = NULL, termination = NULL, ended_at = NULL WHERE room_id = 'ffq_unfinished'`,
    );
    await seedRow('ffq_correspondence_public', 'ffq-banqi', 'red-wins', '2026-08-09T10:00:00Z', [
      alice('red'),
      guest('black'),
    ]);
    await sql(
      `UPDATE games SET initial_ms = 86400000, increment_ms = 0 WHERE room_id = 'ffq_correspondence_public'`,
    );
    await sql(`INSERT INTO events (room_id, seq, type, payload)
      VALUES ('ffq_correspondence_public', 0, 'room-created', '{"timeControl":{"daysPerMove":1}}')`);
    // A finished public correspondence game counts like a live one (decided 2026-11-15).
    const activity = { variant: 'ffq-banqi', totalGamesPlayed: 4, wins: 2, draws: 1, losses: 1 };
    const visitor = await getUserProfileByHandle('alice', null);
    assert.deepEqual(visitor?.activity, [activity]);
    assert.deepEqual(visitor?.ratings, []);
    const own = await getUserProfileByHandle('alice', 'u_alice');
    assert.deepEqual(own?.activity, [{ ...activity, totalGamesPlayed: 6, wins: 4 }]);
    const filters = { activityVariant: 'ffq-banqi' as const };
    const page = await getUserGamesPage('alice', null, 0, 50, filters);
    assert.equal(page?.total, visitor?.activity[0]?.totalGamesPlayed);
    for (const result of ['win', 'draw', 'loss'] as const) {
      const filtered = await getUserGamesPage('alice', null, 0, 50, { ...filters, result });
      assert.equal(filtered?.total, result === 'win' ? 2 : 1);
    }
    assert.doesNotMatch(JSON.stringify(visitor), /"deal"|"setup"|"board"|"position"/);
  });
  test('profile cursor survives a newer finish with filters and timestamp ties (#630)', async () => {
    await seedUsers();
    for (const id of ['03', '02', '01', '00']) {
      await seedRow(
        `cursor-${id}`,
        'xiangqi',
        'red-wins',
        id === '00' ? '2026-08-01T00:00:00Z' : '2026-08-01T01:00:00Z',
        [alice('red'), user('u_bob', 'black')],
      );
    }
    await seedRow('cursor-loss', 'xiangqi', 'black-wins', '2026-08-01T01:00:00Z', [
      alice('red'),
      user('u_bob', 'black'),
    ]);
    await seedRow('cursor-private', 'xiangqi', 'red-wins', '2026-08-01T01:00:00Z', [
      alice('red', 'private'),
      user('u_bob', 'black'),
    ]);
    const query = 'variant=xiangqi&result=win&vs=bob&limit=2';
    const first = JSON.parse(
      (await callUsersRoute('/api/users/alice/games', query)).body.toString(),
    ).games as Array<{ roomId: string; endedAt: string }>;
    assert.deepEqual(
      first.map((game) => game.roomId),
      ['cursor-03', 'cursor-02'],
    );
    await seedRow('cursor-04', 'xiangqi', 'red-wins', '2026-08-01T02:00:00Z', [
      alice('red'),
      user('u_bob', 'black'),
    ]);
    const last = first[first.length - 1];
    const before = encodeURIComponent(JSON.stringify([last.endedAt, last.roomId]));
    const second = JSON.parse(
      (
        await callUsersRoute('/api/users/alice/games', `${query}&offset=99&before=${before}`)
      ).body.toString(),
    );
    assert.deepEqual(
      [...first, ...second.games].map((game) => game.roomId),
      ['cursor-03', 'cursor-02', 'cursor-01', 'cursor-00'],
    );
    assert.equal(second.total, 5);
    assert.equal(
      (await callUsersRoute('/api/users/alice/games', `${query}&before=bad`)).status,
      400,
    );
  });

  test('the games route bounds by end date, inclusive, in the viewer zone, and pages across it (#1366)', async () => {
    await seedUsers();
    const vsBob = (color: string) => [
      alice(color),
      user('u_bob', color === 'red' ? 'black' : 'red'),
    ];
    for (const [id, variant, endedAt] of [
      ['d_before', 'xiangqi', '2026-08-09T23:59:59Z'],
      ['d_first', 'xiangqi', '2026-08-10T00:00:00Z'],
      ['d_mid_a', 'xiangqi', '2026-08-11T10:00:00Z'],
      ['d_mid_jungle', 'jungle', '2026-08-11T12:00:00Z'],
      ['d_last', 'xiangqi', '2026-08-12T23:59:59Z'],
      ['d_after', 'xiangqi', '2026-08-13T00:00:00Z'],
    ] as const) {
      await seedRow(id, variant, 'red-wins', endedAt, vsBob('red'));
    }
    const body = async (query: string) => {
      const captured = await callUsersRoute('/api/users/alice/games', query);
      assert.equal(captured.status, 200, query);
      return JSON.parse(captured.body.toString()) as {
        games: Array<{ roomId: string; endedAt: string }>;
        total: number;
      };
    };
    const range = 'from=2026-08-10&to=2026-08-12';
    const all = await body(range);
    assert.deepEqual(
      all.games.map((game) => game.roomId),
      ['d_last', 'd_mid_jungle', 'd_mid_a', 'd_first'],
      'both edge days are inclusive; the second before and after are out',
    );
    assert.equal(all.total, 4);
    assert.deepEqual(
      (await body('from=2026-08-12')).games.map((game) => game.roomId),
      ['d_after', 'd_last'],
    );
    assert.deepEqual(
      (await body('to=2026-08-09')).games.map((game) => game.roomId),
      ['d_before'],
    );
    // Composes with the variant filter.
    assert.deepEqual(
      (await body(`${range}&variant=jungle`)).games.map((game) => game.roomId),
      ['d_mid_jungle'],
    );

    // Paging: the cursor carries across the page, the total stays the range's.
    const first = await body(`${range}&limit=2`);
    const last = first.games[first.games.length - 1];
    const before = encodeURIComponent(JSON.stringify([last.endedAt, last.roomId]));
    const second = await body(`${range}&limit=2&before=${before}`);
    assert.deepEqual(
      [...first.games, ...second.games].map((game) => game.roomId),
      ['d_last', 'd_mid_jungle', 'd_mid_a', 'd_first'],
    );
    assert.equal(second.total, 4);
    const third = await body(
      `${range}&limit=2&before=${encodeURIComponent(JSON.stringify([second.games[1].endedAt, second.games[1].roomId]))}`,
    );
    assert.deepEqual(third.games, [], 'the page after the first day stops at the bound');

    // The day is the viewer's: 2026-08-13 in Taipei (UTC+8) runs from
    // 08-12T16:00Z to 08-13T16:00Z.
    assert.deepEqual(
      (await body('from=2026-08-13&to=2026-08-13&tz=Asia/Taipei')).games.map((game) => game.roomId),
      ['d_after', 'd_last'],
    );
    // An unknown zone reads as UTC rather than failing.
    assert.deepEqual(
      (await body('from=2026-08-13&tz=Not%2FA_Zone')).games.map((game) => game.roomId),
      ['d_after'],
    );

    for (const bad of [
      'from=2026-02-30',
      'from=20260810',
      'to=2026-8-1',
      'from=yesterday',
      'from=2026-08-12&to=2026-08-10',
    ]) {
      assert.equal((await callUsersRoute('/api/users/alice/games', bad)).status, 400, bad);
    }
  });

  test('the result filter reads the owner seat, as the row paints it', async () => {
    await seedList();
    assert.deepEqual(ids(await getUserGamesPage('alice', null, 0, 50, { result: 'win' })), [
      'pg_win_bob',
      'pg_win_carol',
    ]);
    assert.deepEqual(ids(await getUserGamesPage('alice', null, 0, 50, { result: 'loss' })), [
      'pg_loss_bob',
    ]);
    assert.deepEqual(ids(await getUserGamesPage('alice', null, 0, 50, { result: 'draw' })), [
      'pg_draw',
    ]);
    // The owner also sees the game she marked private.
    const own = await getUserGamesPage('alice', 'u_alice', 0, 50, { result: 'win' });
    assert.deepEqual(ids(own), ['pg_win_bob', 'pg_win_carol', 'pg_win_private']);
    assert.equal(own?.total, 3, 'total is the filtered count');
  });

  test('an east or west seat (Xiangqi Mahjong) wins on its own result, not white-wins', async () => {
    await seedUsers();
    await seedRow('pg_xmj_east_win', 'xiangqi-mahjong', 'east-wins', '2026-08-06T10:00:00Z', [
      alice('east'),
      user('u_bob', 'west'),
    ]);
    await seedRow('pg_xmj_west_loss', 'xiangqi-mahjong', 'east-wins', '2026-08-07T10:00:00Z', [
      user('u_bob', 'east'),
      alice('west'),
    ]);
    await seedRow('pg_xmj_west_win', 'xiangqi-mahjong', 'west-wins', '2026-08-08T10:00:00Z', [
      user('u_bob', 'east'),
      alice('west'),
    ]);
    assert.deepEqual(ids(await getUserGamesPage('alice', null, 0, 50, { result: 'win' })), [
      'pg_xmj_east_win',
      'pg_xmj_west_win',
    ]);
    assert.deepEqual(ids(await getUserGamesPage('alice', null, 0, 50, { result: 'loss' })), [
      'pg_xmj_west_loss',
    ]);
  });

  // Migration 169: a points win was stored as 'checkmate' and every profile row
  // said so. The CHECK now takes 'points', and the migration relabels old rows.
  test('a Xiangqi Mahjong points win is stored and listed as points, old rows relabelled', async () => {
    await seedUsers();
    await seedRow('pg_xmj_points', 'xiangqi-mahjong', 'east-wins', '2026-08-06T10:00:00Z', [
      alice('east'),
      user('u_bob', 'west'),
    ]);
    await seedRow('pg_xq_mate', 'xiangqi', 'red-wins', '2026-08-07T10:00:00Z', [
      alice('red'),
      user('u_bob', 'black'),
    ]);
    await sql(`UPDATE games SET termination = 'checkmate'`);
    const migration = readFileSync(
      new URL('../migrations/169_add_points_termination.sql', import.meta.url),
      'utf8',
    );
    await sql(migration.slice(migration.indexOf('UPDATE games')));
    const page = await getUserGamesPage('alice', null, 0, 50, {});
    const termination = (roomId: string) =>
      page?.games.find((game) => game.roomId === roomId)?.termination;
    assert.equal(termination('pg_xmj_points'), 'points');
    assert.equal(termination('pg_xq_mate'), 'checkmate');
  });

  test('the opponent filter matches a public handle in any case, never a private account', async () => {
    await seedList();
    assert.deepEqual(ids(await getUserGamesPage('alice', null, 0, 50, { opponent: 'BOB' })), [
      'pg_loss_bob',
      'pg_win_bob',
    ]);
    assert.deepEqual(
      ids(await getUserGamesPage('alice', null, 0, 50, { opponent: 'bob', result: 'win' })),
      ['pg_win_bob'],
    );
    // carol's profile is private: naming her matches nothing, so the filter
    // cannot be used to learn who she played.
    assert.deepEqual(ids(await getUserGamesPage('alice', null, 0, 50, { opponent: 'carol' })), []);
    // Nor does the owner's own handle.
    assert.deepEqual(ids(await getUserGamesPage('alice', null, 0, 50, { opponent: 'alice' })), []);
    // Filters combine with the pool.
    assert.deepEqual(
      ids(
        await getUserGamesPage('alice', null, 0, 50, { ratingVariant: 'xiangqi', result: 'loss' }),
      ),
      ['pg_loss_bob'],
    );
  });

  test('the games route takes result and vs, and rejects values that are not', async () => {
    await seedList();
    const call = async (query: string) => {
      const captured: Captured = { status: 0, headers: {}, body: Buffer.alloc(0) };
      const response = {
        writeHead(status: number) {
          captured.status = status;
          return this;
        },
        end(chunk?: string) {
          if (chunk) captured.body = Buffer.from(chunk);
        },
      } as unknown as ServerResponse;
      const pathname = '/api/users/alice/games';
      await tryHandleUsers(
        {},
        fakeRequest(`${pathname}?${query}`),
        response,
        pathname,
        new URL(`http://localhost${pathname}?${query}`),
      );
      return captured;
    };
    const ok = await call('result=draw&vs=');
    assert.equal(ok.status, 200);
    assert.deepEqual(
      (JSON.parse(ok.body.toString('utf8')) as { games: { roomId: string }[] }).games.map(
        (game) => game.roomId,
      ),
      ['pg_draw'],
    );
    assert.equal((await call('result=won')).status, 400);
    assert.equal((await call('vs=not%20a%20handle')).status, 400);
  });

  test('a game that cannot be opened stays in the history, marked, on both profile routes', async () => {
    await seedList();
    // A Crazyhouse Xiangqi game from before the 10-02 rules change, and a
    // mahjong table: mahjong has no game page on the site.
    await seedRow('chx_old_rules', 'crazyhouse-xiangqi', 'black-wins', '2026-08-06T10:00:00Z', [
      alice('red'),
      guest('black'),
    ]);
    await seedRow('mj_table', 'mahjong', 'red-wins', '2026-08-07T10:00:00Z', [
      alice('red'),
      guest('black'),
    ]);
    resetTenantReplayGuardForTests();
    noteUnreplayableTenantGame('crazyhouse-xiangqi', 'chx_old_rules', new Error('illegal move'));
    try {
      const expected = {
        chx_old_rules: 'old-rules',
        mj_table: 'unsupported-variant',
        pg_draw: null,
        pg_loss_bob: null,
        pg_win_bob: null,
        pg_win_carol: null,
      };

      // The profile payload carries the Games tab's first page itself; this is
      // the list that linked the dead game before (it was never filtered).
      const profile = await callUsersRoute('/api/users/alice/profile');
      assert.equal(profile.status, 200);
      const { profile: body } = JSON.parse(profile.body.toString('utf8')) as {
        profile: { games: MarkedRow[]; gamesTotal: number };
      };
      assert.deepEqual(marks(body.games), expected);

      // The pager agrees, and counts every row it lists.
      const page = await callUsersRoute('/api/users/alice/games', 'limit=50');
      assert.equal(page.status, 200);
      const pageBody = JSON.parse(page.body.toString('utf8')) as {
        games: MarkedRow[];
        total: number;
      };
      assert.deepEqual(marks(pageBody.games), expected);
      assert.equal(pageBody.total, pageBody.games.length);
    } finally {
      resetTenantReplayGuardForTests();
    }
  });

  // #1383: each cell of the counts row is a filter, so the number on it must be
  // the number of games that filter lists, whoever is looking.
  test('the counts row matches what each filter lists, for a visitor and for the owner', async () => {
    await seedList();
    const bot = (color: string, subjectType: string): Seat => ({
      color,
      subjectType: subjectType as Seat['subjectType'],
      subjectId: `${subjectType}-1`,
    });
    const day = (n: number) => `2026-08-${String(n).padStart(2, '0')}T10:00:00Z`;
    await seedRow('pc_rated_win', 'xiangqi', 'red-wins', day(6), [
      alice('red'),
      user('u_bob', 'black'),
    ]);
    await seedRow('pc_bot_win', 'xiangqi', 'red-wins', day(7), [alice('red'), bot('black', 'bot')]);
    await seedRow('pc_engine_loss', 'dark-chess', 'black-wins', day(8), [
      alice('white'),
      bot('black', 'engine-version'),
    ]);
    // A PvE game whose bot seat was never recorded is still a game with a bot.
    await seedRow('pc_bare_pve', 'jungle', 'draw', day(9), [alice('red')]);
    await seedRow('pc_import', 'xiangqi', 'black-wins', day(10), [alice('red')]);
    // A rated flag on a game against a bot never reads as rated (the row's rule).
    await seedRow('pc_rated_bot', 'xiangqi', 'black-wins', day(11), [
      alice('red'),
      bot('black', 'bot'),
    ]);
    await seedRow(
      'pc_private_game',
      'xiangqi',
      'red-wins',
      day(12),
      [alice('red'), user('u_bob', 'black')],
      'private',
    );
    await seedRow('pc_ffq', 'ffq-banqi', 'red-wins', day(13), [alice('red'), guest('black')]);
    await seedRow('pc_checkers', 'chinese-checkers', 'blue-wins', day(14), [
      alice('blue'),
      user('u_bob', 'red'),
    ]);
    await seedRow('pc_aborted', 'xiangqi', 'draw', day(15), [alice('red'), user('u_bob', 'black')]);
    await sql(`UPDATE games SET rated = room_id IN ('pc_rated_win', 'pc_rated_bot')`);
    await sql(
      `UPDATE games SET mode = 'pve'
       WHERE room_id IN ('pc_bot_win', 'pc_engine_loss', 'pc_bare_pve', 'pc_rated_bot')`,
    );
    await sql(`UPDATE games SET mode = 'imported' WHERE room_id = 'pc_import'`);
    await sql(`UPDATE games SET status = 'aborted', result = NULL WHERE room_id = 'pc_aborted'`);

    const cells: Record<keyof ProfileGameCounts, ProfileGameFilters> = {
      all: {},
      wins: { result: 'win' },
      losses: { result: 'loss' },
      draws: { result: 'draw' },
      rated: { ratedOnly: true },
      withPlayers: { opponentKind: 'players' },
      withBots: { opponentKind: 'bots' },
    };
    const scopes: ProfileGameFilters[] = [
      {},
      { ratingVariant: 'xiangqi' },
      { ratingVariant: 'fog' },
      { ratingVariant: 'chinese_checkers' },
      { activityVariant: 'ffq-banqi' },
      { opponent: 'bob' },
      { endedOnOrAfterDay: '2026-08-07', timeZone: 'UTC' },
    ];
    const everyone = new Map<string, ProfileGameCounts>();
    for (const viewer of [null, 'u_bob', 'u_alice']) {
      for (const access of [{}, { includeFFQ: true }, { ownChineseCheckers: true }]) {
        for (const scope of scopes) {
          const label = JSON.stringify({ viewer, access, scope });
          const base = { ...access, ...scope };
          const counts = (await getUserGamesPage('alice', viewer, 0, 50, base))?.gameCounts;
          assert.ok(counts, label);
          for (const [cell, filter] of Object.entries(cells)) {
            const key = cell as keyof ProfileGameCounts;
            const page = await getUserGamesPage('alice', viewer, 0, 50, { ...base, ...filter });
            assert.equal(counts[key], page?.games.length, `${label} ${cell}`);
            assert.equal(counts[key], page?.total, `${label} ${cell}`);
            // Clicking a cell never changes the numbers beside it.
            assert.deepEqual(page?.gameCounts, counts, `${label} ${cell}`);
          }
          assert.equal(counts.wins + counts.losses + counts.draws, counts.all, label);
          everyone.set(label, counts);
        }
        const profile = await getUserProfileByHandle('alice', viewer, access);
        assert.deepEqual(
          profile?.gameCounts,
          everyone.get(JSON.stringify({ viewer, access, scope: {} })),
        );
        assert.equal(profile?.gameCounts.all, profile?.gamesTotal);
      }
    }
    // The numbers themselves. A playtest spec counts for a visitor only once it
    // is public, and before that only where its own access lifts it.
    const read = (viewer: string | null, access = {}, scope = {}) =>
      everyone.get(JSON.stringify({ viewer, access, scope }));
    const ffq = isPublicGameSpec('ffq-banqi') ? 1 : 0;
    const checkers = isPublicGameSpec('chinese-checkers') ? 1 : 0;
    assert.deepEqual(read(null), {
      all: 10 + ffq + checkers,
      wins: 4 + ffq + checkers,
      losses: 4,
      draws: 2,
      rated: 1,
      withPlayers: 5 + ffq + checkers,
      withBots: 4,
    });
    assert.equal(read(null, { includeFFQ: true })?.all, 11 + checkers);
    assert.equal(read(null, { ownChineseCheckers: true })?.all, 10 + ffq + checkers);
    // The owner also counts her private game and the game she played privately.
    assert.equal(read('u_alice')?.all, 12 + ffq + checkers);
    assert.equal(read('u_alice', { ownChineseCheckers: true })?.all, 13 + ffq);
  });

  test('the games route filters by rated and opponent kind, and counts on the first page only', async () => {
    await seedList();
    await sql(`UPDATE games SET rated = (room_id = 'pg_win_bob')`);
    await sql(`UPDATE games SET mode = 'pve' WHERE room_id = 'pg_draw'`);
    type Body = { games: { roomId: string }[]; total: number; gameCounts?: ProfileGameCounts };
    const call = async (query: string): Promise<Body> => {
      const response = await callUsersRoute('/api/users/alice/games', query);
      assert.equal(response.status, 200, query);
      return JSON.parse(response.body.toString('utf8')) as Body;
    };
    assert.deepEqual(ids(await call('rated=1')), ['pg_win_bob']);
    assert.deepEqual(ids(await call('with=bots')), ['pg_draw']);
    assert.deepEqual(ids(await call('with=players')), [
      'pg_loss_bob',
      'pg_win_bob',
      'pg_win_carol',
    ]);
    // A variant and a result together, with the variant's own counts beside it.
    const wins = await call('variant=xiangqi&result=win');
    assert.deepEqual(ids(wins), ['pg_win_bob']);
    assert.deepEqual(wins.gameCounts, {
      all: 2,
      wins: 1,
      losses: 1,
      draws: 0,
      rated: 1,
      withPlayers: 2,
      withBots: 0,
    });
    const cursor = encodeURIComponent(JSON.stringify(['2026-08-04T10:00:00.000Z', 'pg_win_carol']));
    assert.equal((await call(`before=${cursor}`)).gameCounts, undefined);
    for (const [query, error] of [
      ['rated=yes', 'invalid_rated'],
      ['with=friends', 'invalid_opponent_kind'],
    ]) {
      const response = await callUsersRoute('/api/users/alice/games', query);
      assert.equal(response.status, 400);
      assert.deepEqual(JSON.parse(response.body.toString('utf8')), { error });
    }
  });

  // Hidden information (#1383): the opening line is the only place a list row
  // carries moves, and only xiangqi may have one. Every other spec gets a log
  // full of marked secrets; none may appear anywhere in either payload.
  test('only a xiangqi row carries its first moves; no other game leaks any of its log', async () => {
    await seedUsers();
    resetProfileOpeningCache();
    const others = GAME_SPECS.map((spec) => spec.id).filter((id) => id !== 'xiangqi');
    assert.ok(
      others.includes('jieqi') && others.includes('banqi') && others.includes('dark-chess'),
    );
    const move = async (roomId: string, seq: number, value: unknown) =>
      sql(`INSERT INTO events (room_id, seq, type, payload) VALUES ($1, $2, 'move-played', $3)`, [
        roomId,
        seq,
        JSON.stringify({ type: 'move-played', color: 'red', move: value }),
      ]);
    let minute = 0;
    const at = () => new Date(Date.UTC(2026, 7, 1, 0, minute++)).toISOString();
    for (const id of others) {
      const roomId = `po_${id}`;
      await seedRow(roomId, id, 'red-wins', at(), [alice('red'), user('u_bob', 'black')]);
      // A legal xiangqi move with a secret beside it, and a pure secret.
      await move(roomId, 4, { from: 'h3', to: 'e3', piece: 'SECRET-piece' });
      await move(roomId, 5, { from: 'SECRET-from', to: 'SECRET-to', revealed: 'SECRET-role' });
    }
    await seedRow('po_cannon', 'xiangqi', 'red-wins', at(), [alice('red'), user('u_bob', 'black')]);
    for (const [index, [from, to]] of [
      ['h3', 'e3'],
      ['h10', 'g8'],
      ['h1', 'g3'],
      ['i10', 'h10'],
      ['i1', 'h1'],
      ['b10', 'c8'],
      ['g4', 'g5'],
    ].entries()) {
      await move('po_cannon', 4 + index, { from, to });
    }
    // An unreadable xiangqi log gives no opening, not a wrong one.
    await seedRow('po_broken', 'xiangqi', 'red-wins', at(), [alice('red'), guest('black')]);
    await move('po_broken', 4, { from: 'a1', to: 'i9' });

    type Row = { roomId: string; variant: string; opening?: unknown };
    const payloads: string[] = [];
    const rows: Row[] = [];
    const profile = await callUsersRoute('/api/users/alice/profile', 'boards=1');
    payloads.push(profile.body.toString('utf8'));
    for (let before: string | null = null, page = 0; page < 10; page += 1) {
      const response = await callUsersRoute(
        '/api/users/alice/games',
        `boards=1&limit=20${before ? `&before=${encodeURIComponent(before)}` : ''}`,
      );
      const text = response.body.toString('utf8');
      payloads.push(text);
      const { games } = JSON.parse(text) as { games: (Row & { endedAt: string })[] };
      const last = games.at(-1);
      rows.push(...games);
      if (!last) break;
      before = JSON.stringify([last.endedAt, last.roomId]);
    }
    for (const text of payloads) {
      assert.doesNotMatch(text, /SECRET/);
      assert.doesNotMatch(text, /"(?:events|revealed|captured|deal)"/);
    }
    assert.deepEqual(
      rows.filter((row) => 'opening' in row).map((row) => [row.roomId, row.opening]),
      [
        [
          'po_cannon',
          {
            moves: [
              { from: 'h3', to: 'e3' },
              { from: 'h10', to: 'g8' },
              { from: 'h1', to: 'g3' },
              { from: 'i10', to: 'h10' },
              { from: 'i1', to: 'h1' },
              { from: 'b10', to: 'c8' },
            ],
            name: 'central-cannon',
          },
        ],
      ],
    );
    // Nor may a row of another game carry moves under any other name.
    for (const row of rows.filter((entry) => entry.variant !== 'xiangqi')) {
      assert.doesNotMatch(JSON.stringify(row), /"(?:moves?|from|to)"/, row.variant);
    }
  });

  test('a rated row carries both seats ratings before and after', async () => {
    await seedList();
    await sql(`UPDATE games SET rated = (room_id = 'pg_win_bob')`);
    await sql(`UPDATE game_participants SET elo_before = 1500, elo_after = 1512
               WHERE game_id = 'pg_win_bob' AND color = 'red'`);
    await sql(`UPDATE game_participants SET elo_before = 1480, elo_after = 1468
               WHERE game_id = 'pg_win_bob' AND color = 'black'`);
    const response = await callUsersRoute('/api/users/alice/games', 'rated=1');
    const { games } = JSON.parse(response.body.toString('utf8')) as {
      games: {
        rated: boolean;
        participants: { color: string; ratingBefore: number; ratingAfter: number }[];
      }[];
    };
    assert.equal(games.length, 1);
    assert.equal(games[0]?.rated, true);
    assert.deepEqual(
      games[0]?.participants
        .map((seat) => [seat.color, seat.ratingBefore, seat.ratingAfter])
        .sort(),
      [
        ['black', 1480, 1468],
        ['red', 1500, 1512],
      ],
    );
  });
});
