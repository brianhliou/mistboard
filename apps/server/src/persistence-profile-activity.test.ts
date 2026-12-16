// The profile's Activity tab (#1383): what each day says, and what it must not.

import type { IncomingMessage, ServerResponse } from 'node:http';
import { GO_SPEC_ID, isPublicGameSpec } from '@mistboard/game';
import { createUser, getUserProfileActivity, getUserProfileByHandle } from './persistence.js';
import { PROFILE_ACTIVITY_DAYS } from './persistence-profile-activity.js';
import {
  assert,
  definePersistenceTests,
  pg,
  TEST_DATABASE_URL,
  test,
} from './persistence-test-support.js';
import { tryHandle } from './routes/users.js';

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
  for (const [id, handle] of [
    ['u_alice', 'alice'],
    ['u_bob', 'bob'],
    ['u_carol', 'carol'],
    ['u_empty', 'empty'],
  ] as const) {
    await createUser({
      id,
      email: `${handle}@example.com`,
      emailVerifiedAt: NOW,
      handle,
      displayName: handle === 'carol' ? 'Carol Hidden' : handle,
      now: NOW,
    });
  }
}

type Seat = {
  color: string;
  type?: 'user' | 'guest' | 'bot';
  id: string;
  name?: string;
  visibility?: string;
  elo?: [number, number];
};

async function seedGame(
  roomId: string,
  endedAt: string,
  result: string,
  seats: Seat[],
  over: {
    variant?: string;
    mode?: string;
    rated?: boolean;
    visibility?: string;
  } = {},
): Promise<void> {
  await sql(
    `INSERT INTO games (room_id, variant, result, termination, ply_count, started_at, ended_at,
       mode, status, visibility, rated, initial_ms, increment_ms)
     VALUES ($1, $2, $3, 'resignation', 30, $4::timestamptz - interval '10 minutes', $4, $5,
       'completed', $6, $7, 300000, 5000)`,
    [
      roomId,
      over.variant ?? 'xiangqi',
      result,
      endedAt,
      over.mode ?? 'pvp',
      over.visibility ?? 'public',
      over.rated ?? false,
    ],
  );
  for (const seat of seats) {
    await sql(
      `INSERT INTO game_participants (game_id, color, subject_type, subject_id, display_name,
         visibility, elo_before, elo_after)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        roomId,
        seat.color,
        seat.type ?? 'user',
        seat.id,
        seat.name ?? seat.id,
        seat.visibility ?? 'public',
        seat.elo?.[0] ?? null,
        seat.elo?.[1] ?? null,
      ],
    );
  }
}

const seedPuzzle = (id: string, solved: boolean, at: string, rating: [number, number]) =>
  sql(
    `INSERT INTO puzzle_attempts (user_id, puzzle_id, variant, solved, rated,
       user_rating_before, user_rating_after, created_at)
     VALUES ('u_alice', $1, 'xiangqi', $2, TRUE, $3, $4, $5)`,
    [id, solved, ...rating, at],
  );

const seedStudy = (id: string, name: string, visibility: string, at: string) =>
  sql(
    `INSERT INTO studies (id, owner_id, name, description, visibility, created_at)
     VALUES ($1, 'u_alice', $2, '', $3, $4)`,
    [id, name, visibility, at],
  );

async function seedTopic(id: string, title: string, posts: { hidden?: boolean; at: string }[]) {
  await sql(
    `INSERT INTO forum_topics (id, category_id, author_account_id, slug, title, post_count,
       last_post_at, created_at)
     VALUES ($1, 'strategy', 'u_alice', $2, $3, $4, $5, $5)`,
    [id, `topic-${id}`, title, posts.length, posts[0]?.at],
  );
  for (const [index, post] of posts.entries()) {
    await sql(
      `INSERT INTO forum_posts (id, topic_id, author_account_id, body_text, created_at, hidden_at)
       VALUES ($1, $2, 'u_alice', 'Words in the post body', $3, $4)`,
      [`${id}_p${index}`, id, post.at, post.hidden ? post.at : null],
    );
  }
}

const alice = (color: string, over: Partial<Seat> = {}): Seat => ({
  color,
  id: 'u_alice',
  ...over,
});

async function call(pathname: string, query = ''): Promise<{ status: number; body: string }> {
  const captured = { status: 0, body: '' };
  const response = {
    setHeader() {},
    writeHead(status: number) {
      captured.status = status;
      return this;
    },
    end(chunk?: string) {
      captured.body = chunk ?? '';
    },
  } as unknown as ServerResponse;
  const url = query ? `${pathname}?${query}` : pathname;
  const request = {
    method: 'GET',
    url,
    headers: {},
    socket: { remoteAddress: '127.0.0.1' },
  } as unknown as IncomingMessage;
  await tryHandle({}, request, response, pathname, new URL(`http://localhost${url}`));
  return captured;
}

definePersistenceTests('profile activity', () => {
  test('a day says each variant, puzzles, studies and forum posts', async () => {
    await seedUsers();
    await seedGame(
      'a1',
      '2026-08-05T10:00:00Z',
      'red-wins',
      [alice('red', { elo: [1500, 1512] }), { color: 'black', id: 'u_bob', elo: [1490, 1478] }],
      { rated: true },
    );
    await seedGame(
      'a2',
      '2026-08-05T11:00:00Z',
      'red-wins',
      [{ color: 'red', id: 'u_bob', elo: [1478, 1488] }, alice('black', { elo: [1512, 1502] })],
      { rated: true },
    );
    for (const id of ['a3', 'a4']) {
      await seedGame(
        id,
        '2026-08-05T12:00:00Z',
        'draw',
        [alice('red'), { color: 'black', type: 'bot', id: 'fsf', name: 'Fairy-Stockfish 3' }],
        { variant: 'jieqi', mode: 'pve' },
      );
    }
    await seedPuzzle('p1', true, '2026-08-05T13:00:00Z', [1400.2, 1410.4]);
    await seedPuzzle('p2', false, '2026-08-05T14:00:00Z', [1410.4, 1403.4]);
    await seedStudy('st_open', 'Cannon endings', 'public', '2026-08-05T15:00:00Z');
    await seedTopic('t1', 'Best first move', [
      { at: '2026-08-05T16:00:00Z' },
      { at: '2026-08-05T17:00:00Z' },
      { at: '2026-08-05T18:00:00Z', hidden: true },
    ]);

    const activity = await getUserProfileActivity('alice', null);
    assert.equal(activity?.days.length, 1);
    assert.equal(activity?.nextBefore, null);
    const day = activity?.days[0];
    assert.equal(day?.day, '2026-08-05');
    // The variant with games against people leads, even with equal counts.
    // The seat was saved as 'u_bob'; a live account reads its current username.
    const versus = { termination: 'resignation', name: 'bob', handle: 'bob', title: null };
    assert.deepEqual(day?.games, [
      {
        variant: 'xiangqi',
        games: 2,
        wins: 1,
        draws: 0,
        losses: 1,
        rating: { timeClass: 'rapid', value: 1502, change: 2 },
        versus: [
          { ...versus, result: 'loss', rating: 1478 },
          { ...versus, result: 'win', rating: 1490 },
        ],
        moreVersus: 0,
        bots: [],
      },
      {
        variant: 'jieqi',
        games: 2,
        wins: 0,
        draws: 2,
        losses: 0,
        rating: null,
        versus: [],
        moreVersus: 0,
        bots: [{ name: 'Fairy-Stockfish 3', games: 2 }],
      },
    ]);
    assert.deepEqual(day?.puzzles, [
      { variant: 'xiangqi', solved: 1, failed: 1, rating: { value: 1403, change: 3 } },
    ]);
    assert.deepEqual(day?.studies, [{ id: 'st_open', name: 'Cannon endings' }]);
    assert.deepEqual(day?.forumTopics, [
      { id: 't1', slug: 'topic-t1', title: 'Best first move', posts: 2 },
    ]);

    const profile = await getUserProfileByHandle('alice', null);
    assert.equal(profile?.studiesCount, 1);
    assert.equal(profile?.forumPostsCount, 2);
  });

  test('what is not public reaches no visitor, in the whole payload', async () => {
    await seedUsers();
    // carol's account is closed, so her handle never rides on alice's activity.
    await sql(`UPDATE users SET closed_at = now() WHERE id = 'u_carol'`);
    const carol: Seat = { color: 'black', id: 'u_carol', name: 'Carol Hidden' };
    await seedGame('v_open', '2026-08-01T10:00:00Z', 'red-wins', [alice('red'), carol]);
    await seedGame(
      'v_private',
      '2026-08-02T10:00:00Z',
      'red-wins',
      [alice('red'), { color: 'black', id: 'u_bob', name: 'PRIVATE GAME' }],
      { visibility: 'private', variant: 'jungle' },
    );
    await seedGame('v_seat', '2026-08-03T10:00:00Z', 'red-wins', [
      alice('red', { visibility: 'private' }),
      { color: 'black', id: 'u_bob', name: 'PRIVATE SEAT' },
    ]);
    await seedGame('v_guest', '2026-08-01T11:00:00Z', 'red-wins', [
      alice('red'),
      { color: 'black', type: 'guest', id: 'DEVICE-ID', name: 'Guest' },
    ]);
    await seedGame('v_masked', '2026-08-01T12:00:00Z', 'red-wins', [
      alice('red'),
      { color: 'black', id: 'u_bob', name: 'MASKED SEAT', visibility: 'private' },
    ]);
    await seedStudy('st_secret', 'SECRET STUDY', 'private', '2026-08-04T10:00:00Z');
    await seedStudy('st_link', 'LINK ONLY STUDY', 'unlisted', '2026-08-04T11:00:00Z');
    await seedTopic('t2', 'HIDDEN POSTS ONLY', [{ at: '2026-08-04T12:00:00Z', hidden: true }]);
    await sql(`INSERT INTO user_relations (actor_id, target_id, relation, created_at)
               VALUES ('u_alice', 'u_bob', 'follow', '2026-08-04T10:00:00Z')`);

    const { status, body } = await call('/api/users/alice/activity');
    assert.equal(status, 200);
    assert.deepEqual(
      JSON.parse(body).days.map((day: { day: string }) => day.day),
      ['2026-08-01'],
    );
    for (const secret of [
      'PRIVATE GAME',
      'PRIVATE SEAT',
      'MASKED SEAT',
      'DEVICE-ID',
      'SECRET STUDY',
      'LINK ONLY STUDY',
      'HIDDEN POSTS ONLY',
      'st_secret',
      'st_link',
      'carol"',
      'jungle',
      // Nothing finer than the day, and no room to follow.
      'T10:00',
      'v_open',
    ]) {
      assert.equal(body.includes(secret), false, secret);
    }
    const profile = await getUserProfileByHandle('alice', null);
    assert.equal(profile?.studiesCount, 0);
    assert.equal(profile?.forumPostsCount, 0);

    // The player's own read adds their private games, as their Games tab does,
    // and still only the public studies.
    const own = await getUserProfileActivity('alice', 'u_alice');
    assert.deepEqual(
      own?.days.map((day) => day.day),
      ['2026-08-03', '2026-08-02', '2026-08-01'],
    );
    assert.equal(JSON.stringify(own).includes('STUDY'), false);
  });

  // A game still hidden behind its flag (#1231): the day, the list, the counts,
  // the ratings and the studies all leave it out, the player's own read too.
  // Once Go is public the same game is listed.
  test('a Go game, rating and study follow the Go launch switch on every profile read', async () => {
    await seedUsers();
    await seedGame(
      'go_hidden',
      '2026-08-05T10:00:00Z',
      'black-wins',
      [alice('black'), { color: 'white', type: 'bot', id: 'go-bot', name: 'GO OPPONENT' }],
      { variant: 'go', mode: 'pve' },
    );
    await seedGame('xq_open', '2026-08-01T10:00:00Z', 'red-wins', [
      alice('red'),
      { color: 'black', id: 'u_bob' },
    ]);
    await seedStudy('st_go', 'GO STUDY', 'public', '2026-08-06T10:00:00Z');
    await sql(
      `INSERT INTO study_chapters (id, study_id, name, variant, root, ordinal)
       VALUES ('ch_go', 'st_go', 'GO CHAPTER', 'go', '{}'::jsonb, 0)`,
    );
    await sql(
      `INSERT INTO user_ratings (user_id, variant, time_class, elo_rating, rating_deviation,
         volatility, games_played)
       VALUES ('u_alice', 'go', 'blitz', 1777, 80, 0.06, 9)`,
    );

    if (isPublicGameSpec(GO_SPEC_ID)) {
      const listed = JSON.parse((await call('/api/users/alice/games', 'counts=1')).body);
      assert.equal(listed.total, 2);
      assert.ok(JSON.stringify(listed).includes('go_hidden'));
      return;
    }
    for (const path of ['/profile', '/games', '/activity']) {
      const { status, body } = await call(`/api/users/alice${path}`, 'boards=1&counts=1');
      assert.equal(status, 200, path);
      for (const secret of ['go_hidden', 'GO OPPONENT', 'GO STUDY', 'GO CHAPTER', '1777']) {
        assert.equal(body.includes(secret), false, `${path}: ${secret}`);
      }
      assert.doesNotMatch(body, /"go"/, path);
    }
    const games = JSON.parse((await call('/api/users/alice/games', 'counts=1')).body);
    assert.equal(games.total, 1);
    const own = await getUserProfileActivity('alice', 'u_alice');
    assert.deepEqual(
      own?.days.map((day) => day.day),
      ['2026-08-01'],
    );
  });

  test('a study with a release date is listed on that day, and not before', async () => {
    await seedUsers();
    await seedStudy('st_timed', 'TIMED STUDY', 'unlisted', '2026-08-04T10:00:00Z');
    await sql(`UPDATE studies SET release_at = now() + interval '1 day' WHERE id = 'st_timed'`);
    for (const viewer of [null, 'u_alice']) {
      assert.deepEqual(await getUserProfileActivity('alice', viewer), {
        days: [],
        nextBefore: null,
      });
    }
    assert.equal((await getUserProfileByHandle('alice', null))?.studiesCount, 0);

    await sql(`UPDATE studies SET release_at = '2026-08-20T10:00:00Z' WHERE id = 'st_timed'`);
    const days = (await getUserProfileActivity('alice', null))?.days;
    assert.deepEqual(
      days?.map((day) => [day.day, day.studies]),
      [['2026-08-20', [{ id: 'st_timed', name: 'TIMED STUDY' }]]],
    );
    assert.equal((await getUserProfileByHandle('alice', null))?.studiesCount, 1);
  });

  test('a closed account answers nobody', async () => {
    await seedUsers();
    await seedGame('c1', '2026-08-01T10:00:00Z', 'red-wins', [
      { color: 'red', id: 'u_carol' },
      { color: 'black', id: 'u_bob' },
    ]);
    assert.equal((await getUserProfileActivity('carol', null))?.days.length, 1);
    await sql(`UPDATE users SET closed_at = now() WHERE id = 'u_carol'`);
    assert.equal(await getUserProfileActivity('carol', null), null);
    assert.equal(await getUserProfileActivity('carol', 'u_alice'), null);
    assert.deepEqual(await call('/api/users/carol/activity'), {
      status: 404,
      body: JSON.stringify({ error: 'not_found' }),
    });
  });

  test('a player who has done nothing has no days, and an unfinished game is not one', async () => {
    await seedUsers();
    await seedGame('live', '2026-08-01T10:00:00Z', 'red-wins', [
      { color: 'red', id: 'u_empty' },
      { color: 'black', id: 'u_bob' },
    ]);
    assert.equal((await getUserProfileActivity('empty', null))?.days.length, 1);
    await sql(`UPDATE games SET status = 'running', result = NULL, termination = NULL,
                 ended_at = NULL WHERE room_id = 'live'`);
    assert.deepEqual(await getUserProfileActivity('empty', null), { days: [], nextBefore: null });
  });

  test('days follow the named time zone and page by day', async () => {
    await seedUsers();
    const total = PROFILE_ACTIVITY_DAYS + 2;
    for (let i = 1; i <= total; i++) {
      // 02:00 UTC is the evening before in Los Angeles.
      await seedGame(`d${i}`, `2026-08-${String(i).padStart(2, '0')}T02:00:00Z`, 'draw', [
        alice('red'),
        { color: 'black', id: 'u_bob' },
      ]);
    }
    const first = await getUserProfileActivity('alice', null, { timeZone: 'America/Los_Angeles' });
    assert.equal(first?.days.length, PROFILE_ACTIVITY_DAYS);
    assert.equal(first?.days[0]?.day, '2026-08-09');
    assert.equal(first?.nextBefore, '2026-08-02');
    assert.ok(first?.days.every((day) => day.games[0]?.games === 1));
    const second = await getUserProfileActivity('alice', null, {
      timeZone: 'America/Los_Angeles',
      before: first?.nextBefore,
    });
    assert.deepEqual(
      second?.days.map((day) => day.day),
      ['2026-08-01', '2026-07-31'],
    );
    assert.equal(second?.nextBefore, null);
    assert.equal((await call('/api/users/alice/activity', 'before=2026-02-31')).status, 400);
  });

  test('a busy day names four opponents and counts the rest', async () => {
    await seedUsers();
    for (let i = 0; i < 6; i++) {
      await seedGame(`m${i}`, `2026-08-01T1${i}:00:00Z`, 'draw', [
        alice('red'),
        { color: 'black', id: 'u_bob' },
      ]);
    }
    const games = (await getUserProfileActivity('alice', null))?.days[0]?.games[0];
    assert.equal(games?.versus.length, 4);
    assert.equal(games?.moreVersus, 2);
  });
});
