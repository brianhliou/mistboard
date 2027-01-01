// The achievements ledger: facts derive from existing rows, awards are
// idempotent and keep the earliest date, the live hooks award after commit,
// the backfill script is dry-run by default and a rerun is a no-op, and public
// holder counts leave stats-excluded accounts out while they still earn.
// Leveling families (wins): each level is its own row dated at the game that
// reached it, a jump awards every level crossed, and the API reports progress.

import { execFile } from 'node:child_process';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { ACHIEVEMENT_FAMILIES, BOT_LADDERS } from '@mistboard/game';
import {
  drainAchievementTriggers,
  installAchievementEvaluator,
  onAchievementsAwarded,
} from './achievement-triggers.js';
import {
  addForumPost,
  awardAchievements,
  createAccountSession,
  createForumTopic,
  createUser,
  evaluateAchievements,
  getAchievementCatalog,
  getUserAchievements,
  getUserProfileByHandle,
  type NewAchievementAward,
  recordGameEnd,
} from './persistence.js';
import { deriveAchievementFacts } from './persistence-achievements.js';
import { recordPuzzleAttempt } from './persistence-puzzle-ratings.js';
import {
  assert,
  definePersistenceTests,
  pg,
  sha256,
  TEST_DATABASE_URL,
  test,
} from './persistence-test-support.js';
import { seedPuzzleRating } from './puzzle-rating.js';
import { tryHandle as tryHandleAchievements } from './routes/achievements.js';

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

async function ledger(): Promise<Array<{ user: string; id: string; at: string; source: string }>> {
  const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
  await client.connect();
  try {
    const { rows } = await client.query<{
      user_id: string;
      achievement_id: string;
      awarded_at: Date;
      source_id: string;
    }>(
      `SELECT user_id, achievement_id, awarded_at, source_id FROM user_achievements
       ORDER BY user_id, achievement_id`,
    );
    return rows.map((row) => ({
      user: row.user_id,
      id: row.achievement_id,
      at: row.awarded_at.toISOString(),
      source: row.source_id,
    }));
  } finally {
    await client.end();
  }
}

async function seedUsers(): Promise<void> {
  for (const [id, handle] of [
    ['u_alice', 'alice'],
    ['u_bob', 'bob'],
    ['u_carol', 'carol'],
    ['u_dev', 'dev'],
  ] as const) {
    await createUser({
      id,
      email: `${handle}@example.com`,
      emailVerifiedAt: NOW,
      handle,
      displayName: handle,
      now: NOW,
    });
  }
  // The operator's own account: earns, never counted in public numbers.
  await sql(`UPDATE users SET stats_excluded_at = now() WHERE id = 'u_dev'`);
}

type Seat = {
  color: string;
  subjectType: 'user' | 'guest' | 'bot' | 'engine-version';
  subjectId: string;
  engineId?: string | null;
};

async function seedGame(
  roomId: string,
  opts: {
    variant?: string;
    mode?: 'pvp' | 'pve' | 'eve';
    status?: 'completed' | 'aborted';
    ply?: number;
    rated?: boolean;
    result?: string;
    termination?: string;
    endedAt: string;
    seats: Array<Seat & { eloAfter?: number }>;
  },
): Promise<void> {
  await sql(
    `INSERT INTO games (room_id, variant, result, termination, ply_count, started_at, ended_at,
       mode, status, visibility, rated)
     VALUES ($1, $2, CASE WHEN $6 = 'aborted' THEN NULL ELSE $8 END, $9, $3, $4::timestamptz - interval '10 minutes', $4,
       $5, $6, 'public', $7)`,
    [
      roomId,
      opts.variant ?? 'xiangqi',
      opts.ply ?? 30,
      opts.endedAt,
      opts.mode ?? 'pvp',
      opts.status ?? 'completed',
      opts.rated ?? false,
      opts.result ?? 'red-wins',
      opts.termination ?? 'resignation',
    ],
  );
  for (const seat of opts.seats) {
    await sql(
      `INSERT INTO game_participants
         (game_id, color, subject_type, subject_id, display_name, visibility, elo_after, engine_id)
       VALUES ($1, $2, $3, $4, $4, 'public', $5, $6)`,
      [
        roomId,
        seat.color,
        seat.subjectType,
        seat.subjectId,
        seat.eloAfter ?? null,
        seat.engineId ?? null,
      ],
    );
  }
}

// `count` wins for `userId` (red, against a bot), one an hour from `from`,
// rooms `<prefix>_001`...; then `losses` lost games after them.
async function seedWins(
  userId: string,
  prefix: string,
  count: number,
  opts: { from?: string; losses?: number } = {},
): Promise<void> {
  const from = opts.from ?? '2026-08-10T00:00:00Z';
  const total = count + (opts.losses ?? 0);
  await sql(
    `INSERT INTO games (room_id, variant, result, termination, ply_count, started_at, ended_at,
       mode, status, visibility, rated)
     SELECT $1 || '_' || lpad(i::text, 3, '0'), 'xiangqi',
       CASE WHEN i <= $3 THEN 'red-wins' ELSE 'black-wins' END, 'resignation', 30,
       $2::timestamptz + make_interval(hours => i) - interval '10 minutes',
       $2::timestamptz + make_interval(hours => i), 'pve', 'completed', 'public', false
     FROM generate_series(1, $4::int) AS i`,
    [prefix, from, count, total],
  );
  await sql(
    `INSERT INTO game_participants (game_id, color, subject_type, subject_id, display_name, visibility)
     SELECT room_id, 'red', 'user', $2, $2, 'public' FROM games WHERE room_id LIKE $1 || '_%'
     UNION ALL
     SELECT room_id, 'black', 'bot', 'bot-1', 'bot-1', 'public' FROM games WHERE room_id LIKE $1 || '_%'`,
    [prefix, userId],
  );
}

const winAt = (n: number, from = '2026-08-10T00:00:00Z') =>
  new Date(Date.parse(from) + n * 3_600_000).toISOString();

const user = (id: string, color: string, eloAfter?: number) => ({
  color,
  subjectType: 'user' as const,
  subjectId: id,
  eloAfter,
});
const bot = (color: string): Seat => ({ color, subjectType: 'bot', subjectId: 'bot-1' });

async function seedHistory(): Promise<void> {
  await seedUsers();
  // Never counts: the bot opened and alice left before moving.
  await seedGame('g_short', {
    mode: 'pve',
    ply: 1,
    endedAt: '2026-07-01T10:00:00Z',
    seats: [user('u_alice', 'red'), bot('black')],
  });
  // Never counts: a retired variant.
  await seedGame('g_retired', {
    variant: 'fortress-xiangqi',
    endedAt: '2026-07-15T10:00:00Z',
    seats: [user('u_alice', 'red'), user('u_bob', 'black')],
  });
  // Never counts: aborted.
  await seedGame('g_aborted', {
    status: 'aborted',
    endedAt: '2026-07-20T10:00:00Z',
    seats: [user('u_alice', 'red'), user('u_bob', 'black')],
  });
  await seedGame('g_bot', {
    mode: 'pve',
    endedAt: '2026-08-01T10:00:00Z',
    seats: [user('u_alice', 'red'), bot('black')],
  });
  await seedGame('g_casual', {
    endedAt: '2026-08-02T10:00:00Z',
    seats: [user('u_alice', 'red'), user('u_bob', 'black')],
  });
  // rated=true on the row alone is not enough (old rows default true): the
  // seat's rating must have moved.
  await seedGame('g_rated_flag_only', {
    rated: true,
    endedAt: '2026-08-02T12:00:00Z',
    seats: [user('u_carol', 'red'), user('u_dev', 'black')],
  });
  await seedGame('g_rated', {
    rated: true,
    endedAt: '2026-08-03T10:00:00Z',
    seats: [user('u_alice', 'red', 1530), user('u_bob', 'black', 1470)],
  });
  await sql(
    `INSERT INTO puzzle_attempts (user_id, puzzle_id, variant, solved, rated, created_at) VALUES
       ('u_alice', 'xq-2', 'xiangqi', true, true, '2026-08-05T10:00:00Z'),
       ('u_alice', 'xq-1', 'xiangqi', false, true, '2026-08-04T10:00:00Z'),
       ('u_bob', 'xq-1', 'xiangqi', false, true, '2026-08-04T10:00:00Z'),
       ('u_carol', 'fx-1', 'fortress-xiangqi', true, true, '2026-08-04T10:00:00Z')`,
  );
  // dev opens a thread; bob's only reply is hidden by a moderator.
  const topic = await createForumTopic({
    id: 'topic_a',
    postId: 'post_dev',
    categorySlug: 'general-discussion',
    authorAccountId: 'u_dev',
    authorRole: 'player',
    title: 'Hello',
    slug: 'hello',
    bodyText: 'First post.',
    now: new Date('2026-08-06T10:00:00Z'),
  });
  assert.equal(topic.ok, true);
  const reply = await addForumPost({
    id: 'post_bob',
    topicId: 'topic_a',
    authorAccountId: 'u_bob',
    bodyText: 'Spam.',
    now: new Date('2026-08-07T10:00:00Z'),
  });
  assert.equal(reply.ok, true);
  await sql(`UPDATE forum_posts SET hidden_at = now() WHERE id = 'post_bob'`);
}

const EXPECTED = [
  { user: 'u_alice', id: 'first-game', at: '2026-08-01T10:00:00.000Z', source: 'g_bot' },
  { user: 'u_alice', id: 'first-puzzle', at: '2026-08-05T10:00:00.000Z', source: 'xq-2' },
  { user: 'u_alice', id: 'first-pvp', at: '2026-08-02T10:00:00.000Z', source: 'g_casual' },
  { user: 'u_alice', id: 'first-rated', at: '2026-08-03T10:00:00.000Z', source: 'g_rated' },
  { user: 'u_bob', id: 'first-game', at: '2026-08-02T10:00:00.000Z', source: 'g_casual' },
  { user: 'u_bob', id: 'first-pvp', at: '2026-08-02T10:00:00.000Z', source: 'g_casual' },
  { user: 'u_bob', id: 'first-rated', at: '2026-08-03T10:00:00.000Z', source: 'g_rated' },
  {
    user: 'u_carol',
    id: 'first-game',
    at: '2026-08-02T12:00:00.000Z',
    source: 'g_rated_flag_only',
  },
  { user: 'u_carol', id: 'first-pvp', at: '2026-08-02T12:00:00.000Z', source: 'g_rated_flag_only' },
  { user: 'u_dev', id: 'first-forum-post', at: '2026-08-06T10:00:00.000Z', source: 'post_dev' },
  { user: 'u_dev', id: 'first-game', at: '2026-08-02T12:00:00.000Z', source: 'g_rated_flag_only' },
  { user: 'u_dev', id: 'first-pvp', at: '2026-08-02T12:00:00.000Z', source: 'g_rated_flag_only' },
];

type Captured = { status: number; body: unknown };

async function callRoute(pathname: string, cookie?: string): Promise<Captured> {
  const captured: Captured = { status: 0, body: null };
  const response = {
    writeHead(status: number) {
      captured.status = status;
      return this;
    },
    end(chunk?: string) {
      if (chunk) captured.body = JSON.parse(chunk);
    },
  } as unknown as ServerResponse;
  const request = {
    method: 'GET',
    url: pathname,
    headers: cookie ? { cookie } : {},
    socket: { remoteAddress: '127.0.0.1' },
  } as unknown as IncomingMessage;
  const handled = await tryHandleAchievements(
    {},
    request,
    response,
    pathname,
    new URL(`http://localhost${pathname}`),
  );
  assert.equal(handled, true, `${pathname} was not handled`);
  return captured;
}

const BACKFILL = fileURLToPath(
  new URL('../../../scripts/backfill-achievements.mjs', import.meta.url),
);

async function runBackfill(...args: string[]): Promise<string> {
  const { stdout } = await promisify(execFile)(process.execPath, [BACKFILL, ...args], {
    env: { ...process.env, DATABASE_URL: TEST_DATABASE_URL },
  });
  return stdout;
}

definePersistenceTests('achievements', () => {
  const fogFactKeys = ['firstFogChessMistyWin', 'firstFogXiangqiMistyWin'] as const;
  for (const [variant, factKey, achievementId] of [
    ['dark-chess', 'firstFogChessMistyWin', 'fog-chess-legacy'],
    ['dark-xiangqi', 'firstFogXiangqiMistyWin', 'fog-xiangqi-legacy'],
  ] as const) {
    test(`${variant} legacy: only counted account wins against Misty qualify`, async () => {
      await seedUsers();
      const color = variant === 'dark-chess' ? 'white' : 'red';
      const misty: Seat = { color: 'black', subjectType: 'bot', subjectId: 'misty' };
      const base = {
        variant,
        mode: 'pve' as const,
        result: `${color}-wins`,
        endedAt: '2026-11-07T10:00:00Z',
        seats: [user('u_alice', color), misty],
      };
      const negatives = [
        { id: 'loss', result: 'black-wins' },
        { id: 'draw', result: 'draw' },
        {
          id: 'pvp',
          mode: 'pvp' as const,
          seats: [user('u_alice', color), user('u_bob', 'black')],
        },
        // Even a guest subject_id matching an account cannot earn for it.
        {
          id: 'guest',
          seats: [{ color, subjectType: 'guest' as const, subjectId: 'u_alice' }, misty],
        },
        { id: 'other_variant', variant: 'xiangqi' },
        { id: 'other_bot', seats: [user('u_alice', color), bot('black')] },
        {
          id: 'other_engine',
          seats: [
            user('u_alice', color),
            { ...misty, subjectType: 'engine-version' as const, subjectId: 'pikafish' },
          ],
        },
        { id: 'short', ply: 1 },
        { id: 'aborted', status: 'aborted' as const },
        { id: 'bot_failed', termination: 'engine-failure' },
        { id: 'prelaunch', endedAt: '2026-05-31T10:00:00Z' },
        // The badges close at midnight Pacific on 2026-12-08; the bots stay.
        { id: 'after_close', endedAt: '2026-12-08T08:00:00Z' },
        { id: 'excluded', seats: [user('u_dev', color), misty] },
      ];
      for (const entry of negatives) {
        await seedGame(`fog_${entry.id}`, { ...base, ...entry });
        assert.equal((await deriveAchievementFacts(fogFactKeys, null)).size, 0, entry.id);
      }

      // Both bot identities and the pre-profile engine rows.
      let hour = 10;
      for (const [subjectType, subjectId] of [
        ['bot', 'misty'],
        ['bot', 'misty-dark-chess'],
        ['engine-version', 'python-v2-legacy'],
      ] as const) {
        const roomId = `fog_${variant}_${subjectId}`;
        const endedAt = new Date(Date.UTC(2026, 10, 7, hour--)).toISOString();
        await seedGame(roomId, {
          ...base,
          endedAt,
          seats: [user('u_alice', color), { color: 'black', subjectType, subjectId }],
        });
        assert.deepEqual((await deriveAchievementFacts(fogFactKeys, ['u_alice'])).get('u_alice'), {
          [factKey]: { at: new Date(endedAt), sourceKind: 'game', sourceId: roomId },
        });
      }
      // Winning as black is eligible too; the earlier game wins over a later one.
      await seedGame('fog_black_win', {
        ...base,
        result: 'black-wins',
        endedAt: '2026-11-06T10:00:00Z',
        seats: [user('u_alice', 'black'), { ...misty, color }],
      });
      assert.equal(
        (await deriveAchievementFacts(fogFactKeys, null)).get('u_alice')?.[factKey]?.sourceId,
        'fog_black_win',
      );
      assert.equal((await deriveAchievementFacts(fogFactKeys, ['u_bob'])).size, 0);
      const wrote = await evaluateAchievements({ userIds: null });
      assert.deepEqual(
        wrote.newAwards.filter((award) => award.achievementId.startsWith('fog-')),
        [
          {
            userId: 'u_alice',
            achievementId,
            awardedAt: new Date('2026-11-06T10:00:00Z'),
            sourceKind: 'game',
            sourceId: 'fog_black_win',
          },
        ],
      );
    });
  }

  test('fog legacy: backfill still awards and profiles show historical wins after retirement', async () => {
    await seedUsers();
    for (const [variant, userId] of [
      ['dark-chess', 'u_alice'],
      ['dark-xiangqi', 'u_bob'],
      ['dark-chess', 'u_carol'],
      ['dark-xiangqi', 'u_carol'],
    ] as const) {
      await seedGame(`retired_${variant}_${userId}`, {
        variant,
        mode: 'pve',
        endedAt: '2026-11-07T10:00:00Z',
        result: variant === 'dark-chess' ? 'white-wins' : 'red-wins',
        seats: [
          user(userId, variant === 'dark-chess' ? 'white' : 'red'),
          { color: 'black', subjectType: 'bot', subjectId: 'misty' },
        ],
      });
    }
    // A separate process marks the real registry retired BEFORE loading the
    // fact SQL. This catches accidental reuse of playedHumanGame, including
    // SQL assembled at module initialization, without changing the live catalog.
    const retiredBackfill = async (...args: string[]) => {
      const { stdout } = await promisify(execFile)(
        process.execPath,
        [
          '--input-type=module',
          '--eval',
          `
          import { gameSpecForId, RETIRED_GAME_SPEC_IDS } from '@mistboard/game';
          import { pathToFileURL } from 'node:url';
          for (const id of ['dark-chess', 'dark-xiangqi']) {
            gameSpecForId(id).runtimeStatus = 'retired';
            if (!RETIRED_GAME_SPEC_IDS.includes(id)) RETIRED_GAME_SPEC_IDS.push(id);
          }
          // Under --eval, parseArgs reads process.argv.slice(1), so no script slot.
          process.argv = [process.execPath, ...${JSON.stringify(args)}];
          await import(pathToFileURL(${JSON.stringify(BACKFILL)}).href);
        `,
        ],
        { env: { ...process.env, DATABASE_URL: TEST_DATABASE_URL } },
      );
      return stdout;
    };
    const dry = await retiredBackfill();
    for (const id of ['fog-chess-legacy', 'fog-xiangqi-legacy']) {
      assert.match(dry, new RegExp(`${id}\\s+qualified\\s+2\\s+would award\\s+2`));
    }
    assert.deepEqual(await ledger(), []);
    const written = await retiredBackfill('--write');
    for (const id of ['fog-chess-legacy', 'fog-xiangqi-legacy']) {
      assert.match(written, new RegExp(`${id}\\s+qualified\\s+2\\s+awarded\\s+2`));
    }
    assert.deepEqual(
      (await ledger()).map((row) => [row.user, row.id, row.source]),
      [
        ['u_alice', 'fog-chess-legacy', 'retired_dark-chess_u_alice'],
        ['u_bob', 'fog-xiangqi-legacy', 'retired_dark-xiangqi_u_bob'],
        ['u_carol', 'fog-chess-legacy', 'retired_dark-chess_u_carol'],
        ['u_carol', 'fog-xiangqi-legacy', 'retired_dark-xiangqi_u_carol'],
      ],
    );
    assert.match(await retiredBackfill('--write'), /total new: 0/);
    assert.deepEqual((await getUserProfileByHandle('alice', null))?.achievements, [
      { id: 'fog-chess-legacy', awardedAt: new Date('2026-11-07T10:00:00Z') },
    ]);
    assert.deepEqual((await getUserProfileByHandle('bob', null))?.achievements, [
      { id: 'fog-xiangqi-legacy', awardedAt: new Date('2026-11-07T10:00:00Z') },
    ]);
    assert.deepEqual((await getUserAchievements('u_carol')).map((award) => award.id).sort(), [
      'fog-chess-legacy',
      'fog-xiangqi-legacy',
    ]);
  });

  for (const [variant, color, achievementId] of [
    ['dark-chess', 'white', 'fog-chess-legacy'],
    ['dark-xiangqi', 'red', 'fog-xiangqi-legacy'],
  ] as const) {
    test(`${variant} legacy: the game-end hook awards a counted win once`, async () => {
      await seedUsers();
      const heard: NewAchievementAward[] = [];
      installAchievementEvaluator((input) => evaluateAchievements(input));
      onAchievementsAwarded((awards) => heard.push(...awards));
      try {
        await recordGameEnd('live_fog_win', {
          variant,
          mode: 'pve',
          result: `${color}-wins`,
          termination: 'resignation',
          plyCount: 40,
          startedAt: new Date('2026-11-07T10:00:00Z'),
          endedAt: new Date('2026-11-07T10:10:00Z'),
          whiteClient: 'web',
          blackClient: 'engine',
          whiteName: 'alice',
          blackName: 'Misty',
          corpusId: null,
          rated: false,
          visibility: 'public',
          initialMs: 300_000,
          incrementMs: 5_000,
          participants: [
            {
              color,
              displayName: 'alice',
              subjectType: 'user',
              subjectId: 'u_alice',
              visibility: 'public',
            },
            {
              color: 'black',
              displayName: 'Misty',
              subjectType: 'bot',
              subjectId: 'misty-dark-chess',
              visibility: 'public',
            },
          ],
        });
        await drainAchievementTriggers();
      } finally {
        installAchievementEvaluator(null);
        onAchievementsAwarded(null);
      }
      assert.deepEqual(
        heard.filter((award) => award.achievementId.startsWith('fog-')),
        [
          {
            userId: 'u_alice',
            achievementId,
            awardedAt: new Date('2026-11-07T10:10:00Z'),
            sourceKind: 'game',
            sourceId: 'live_fog_win',
          },
        ],
      );
      assert.deepEqual((await evaluateAchievements({ userIds: null })).newAwards, []);
    });
  }

  test('evaluation derives first events from existing rows and a rerun awards nothing', async () => {
    await seedHistory();
    const dry = await evaluateAchievements({ userIds: null, dryRun: true });
    assert.equal(dry.newAwards.length, EXPECTED.length);
    assert.deepEqual(await ledger(), [], 'a dry run writes nothing');

    const wrote = await evaluateAchievements({ userIds: null });
    assert.equal(wrote.newAwards.length, EXPECTED.length);
    assert.deepEqual(await ledger(), EXPECTED);
    assert.equal(wrote.qualified['first-game'], 4);

    const again = await evaluateAchievements({ userIds: null });
    assert.deepEqual(again.newAwards, []);
    assert.equal(again.qualified['first-game'], 4, 'held awards still qualify');
    assert.deepEqual(await ledger(), EXPECTED);
  });

  test('an award is written once and the first date stands', async () => {
    await seedUsers();
    const award = (at: string): NewAchievementAward => ({
      userId: 'u_alice',
      achievementId: 'first-game',
      awardedAt: new Date(at),
      sourceKind: 'game',
      sourceId: at,
    });
    assert.equal((await awardAchievements([award('2026-08-01T00:00:00Z')])).length, 1);
    assert.deepEqual(await awardAchievements([award('2026-07-01T00:00:00Z')]), []);
    assert.deepEqual(await getUserAchievements('u_alice'), [
      { id: 'first-game', awardedAt: new Date('2026-08-01T00:00:00Z') },
    ]);
  });

  test('the live hooks award after commit, and the awarded slot hears each one', async () => {
    await seedUsers();
    const heard: NewAchievementAward[] = [];
    installAchievementEvaluator((input) => evaluateAchievements(input));
    onAchievementsAwarded((awards) => heard.push(...awards));
    try {
      await recordGameEnd('live_rated', {
        variant: 'xiangqi',
        mode: 'pvp',
        result: 'red-wins',
        termination: 'resignation',
        plyCount: 40,
        startedAt: new Date('2026-09-01T10:00:00Z'),
        endedAt: new Date('2026-09-01T10:10:00Z'),
        whiteClient: 'web',
        blackClient: 'web',
        whiteName: 'alice',
        blackName: 'bob',
        corpusId: null,
        rated: true,
        visibility: 'public',
        initialMs: 180_000,
        incrementMs: 2_000,
        participants: [
          {
            color: 'red',
            displayName: 'alice',
            subjectType: 'user',
            subjectId: 'u_alice',
            visibility: 'public',
          },
          {
            color: 'black',
            displayName: 'bob',
            subjectType: 'user',
            subjectId: 'u_bob',
            visibility: 'public',
          },
        ],
      });
      await recordPuzzleAttempt({
        userId: 'u_alice',
        puzzleId: 'xq-live',
        variant: 'xiangqi',
        solved: true,
        rated: true,
        seedRating: seedPuzzleRating(3),
      });
      const topic = await createForumTopic({
        id: 'topic_live',
        postId: 'post_live_1',
        categorySlug: 'general-discussion',
        authorAccountId: 'u_bob',
        authorRole: 'player',
        title: 'Good game',
        slug: 'good-game',
        bodyText: 'Thanks alice.',
        now: new Date('2026-09-01T11:00:00Z'),
      });
      assert.equal(topic.ok, true);
      await addForumPost({
        id: 'post_live_2',
        topicId: 'topic_live',
        authorAccountId: 'u_alice',
        bodyText: 'Thanks bob.',
        now: new Date('2026-09-01T11:05:00Z'),
      });
      await drainAchievementTriggers();
    } finally {
      installAchievementEvaluator(null);
      onAchievementsAwarded(null);
    }
    const ids = (rows: Array<{ user: string; id: string }>) =>
      rows.map((row) => `${row.user}:${row.id}`).sort();
    const expected = [
      'u_alice:first-forum-post',
      'u_alice:first-game',
      'u_alice:first-puzzle',
      'u_alice:first-pvp',
      'u_alice:first-rated',
      'u_bob:first-forum-post',
      'u_bob:first-game',
      'u_bob:first-pvp',
      'u_bob:first-rated',
    ];
    assert.deepEqual(ids(await ledger()), expected);
    assert.deepEqual(
      ids(heard.map((award) => ({ user: award.userId, id: award.achievementId }))),
      expected,
    );
    // The backfill finds nothing the live path missed.
    assert.deepEqual((await evaluateAchievements({ userIds: null })).newAwards, []);
  });

  test('with no evaluator installed, writers award nothing', async () => {
    await seedHistory();
    await drainAchievementTriggers();
    assert.deepEqual(await ledger(), []);
  });

  test('holder counts leave stats-excluded accounts out; they still earn', async () => {
    await seedHistory();
    await evaluateAchievements({ userIds: null });
    const catalog = await getAchievementCatalog();
    const holders = Object.fromEntries(catalog.achievements.map((a) => [a.id, a.holders]));
    assert.deepEqual(holders, {
      'first-game': 3,
      'first-pvp': 3,
      'first-rated': 2,
      'first-puzzle': 1,
      'first-forum-post': 0,
      'fog-chess-legacy': 0,
      'fog-xiangqi-legacy': 0,
    });
    assert.equal(catalog.accounts, 3);
    assert.equal((await getUserAchievements('u_dev')).length, 3, 'dev earned three');
  });

  test('the API serves the catalog and a profile gate, and never the source', async () => {
    await seedHistory();
    await evaluateAchievements({ userIds: null });

    const catalog = await callRoute('/api/achievements');
    assert.equal(catalog.status, 200);
    const body = catalog.body as {
      achievements: unknown[];
      families: Array<{ id: string; levels: Array<{ id: string; holders: number }> }>;
    };
    assert.equal(body.achievements.length, 7);
    assert.equal(body.families.length, ACHIEVEMENT_FAMILIES.length);
    const winsFamily = body.families.find((family) => family.id === 'wins');
    assert.deepEqual(
      winsFamily?.levels.map((level) => level.id),
      ['wins:10', 'wins:50', 'wins:100', 'wins:500'],
    );
    assert.equal(
      body.families.filter((family) => family.id.startsWith('bot-ladder-')).length,
      BOT_LADDERS.length,
    );

    const alice = await callRoute('/api/users/ALICE/achievements');
    assert.equal(alice.status, 200);
    // Three wins: g_bot, g_casual, g_rated (the short, retired and aborted
    // games never count).
    const aliceBody = alice.body as {
      achievements: unknown[];
      families: Array<{ id: string; level: number; count: number; nextThreshold: number | null }>;
    };
    assert.deepEqual(aliceBody.achievements, [
      { id: 'first-game', awardedAt: '2026-08-01T10:00:00.000Z' },
      { id: 'first-pvp', awardedAt: '2026-08-02T10:00:00.000Z' },
      { id: 'first-rated', awardedAt: '2026-08-03T10:00:00.000Z' },
      { id: 'first-puzzle', awardedAt: '2026-08-05T10:00:00.000Z' },
    ]);
    assert.equal(aliceBody.families.length, ACHIEVEMENT_FAMILIES.length);
    assert.deepEqual(
      aliceBody.families.find((family) => family.id === 'wins'),
      { id: 'wins', level: 0, count: 3, nextThreshold: 10 },
    );
    assert.equal((await callRoute('/api/users/carol/achievements')).status, 200);
    assert.equal((await callRoute('/api/users/nobody/achievements')).status, 404);
    assert.equal((await callRoute('/api/users/bad%20handle/achievements')).status, 400);

    const profile = await getUserProfileByHandle('alice', null);
    assert.deepEqual(
      profile?.achievements.map((a) => a.id),
      ['first-game', 'first-pvp', 'first-rated', 'first-puzzle'],
    );
    const carol = await getUserProfileByHandle('carol', null);
    assert.deepEqual(
      carol?.achievements.map((a) => a.id),
      ['first-game', 'first-pvp'],
    );
    // A closed account's achievements are 404, like its profile.
    await sql(`UPDATE users SET closed_at = now() WHERE id = 'u_carol'`);
    assert.equal((await callRoute('/api/users/carol/achievements')).status, 404);
  });

  test('the backfill script is a dry run by default and a second write is a no-op', async () => {
    await seedHistory();
    const dry = await runBackfill();
    assert.match(dry, /dry run/);
    assert.match(dry, /total new: 12/);
    assert.deepEqual(await ledger(), []);

    const wrote = await runBackfill('--write');
    assert.match(wrote, /first-game\s+qualified\s+4\s+awarded\s+4/);
    assert.deepEqual(await ledger(), EXPECTED);

    const again = await runBackfill('--write');
    assert.match(again, /total new: 0/);
    assert.deepEqual(await ledger(), EXPECTED);
  });

  test('wins: a jump awards every level crossed, each dated at its own game; a rerun awards nothing', async () => {
    await seedUsers();
    // 55 wins and 7 losses for bob; a win that never counts (ply 1) on top.
    await seedWins('u_bob', 'w', 55, { losses: 7 });
    await seedGame('g_bob_short', {
      mode: 'pve',
      ply: 1,
      endedAt: '2026-08-01T00:00:00Z',
      seats: [user('u_bob', 'red'), bot('black')],
    });

    const wrote = await evaluateAchievements({ userIds: null });
    const levels = (await ledger()).filter((row) => row.id.startsWith('wins:'));
    assert.deepEqual(levels, [
      { user: 'u_bob', id: 'wins:10', at: winAt(10), source: 'w_010' },
      { user: 'u_bob', id: 'wins:50', at: winAt(50), source: 'w_050' },
    ]);
    assert.equal(wrote.qualified['wins:10'], 1);
    assert.equal(wrote.qualified['wins:100'], undefined);

    const again = await evaluateAchievements({ userIds: null });
    assert.deepEqual(again.newAwards, []);
    assert.equal(again.qualified['wins:50'], 1, 'held levels still qualify');
    assert.deepEqual(
      (await ledger()).filter((row) => row.id.startsWith('wins:')),
      levels,
      'a rerun changes nothing',
    );

    const bob = await callRoute('/api/users/bob/achievements');
    const bobFamilies = (bob.body as { families: Array<{ id: string }> }).families;
    assert.deepEqual(
      bobFamilies.find((family) => family.id === 'wins'),
      { id: 'wins', level: 2, count: 55, nextThreshold: 100 },
    );
    const catalog = await getAchievementCatalog();
    assert.deepEqual(
      catalog.families[0]?.levels.map((level) => [level.id, level.holders]),
      [
        ['wins:10', 1],
        ['wins:50', 1],
        ['wins:100', 0],
        ['wins:500', 0],
      ],
    );
  });

  test('wins: the live hook awards a level at the game that crosses it, never on a loss', async () => {
    await seedUsers();
    await seedWins('u_alice', 'w', 9);
    const heard: NewAchievementAward[] = [];
    installAchievementEvaluator((input) => evaluateAchievements(input));
    onAchievementsAwarded((awards) => heard.push(...awards));
    const finish = (roomId: string, result: 'red-wins' | 'black-wins', minute: number) =>
      recordGameEnd(roomId, {
        variant: 'xiangqi',
        mode: 'pve',
        result,
        termination: 'resignation',
        plyCount: 40,
        startedAt: new Date(`2026-09-02T10:${String(minute).padStart(2, '0')}:00Z`),
        endedAt: new Date(`2026-09-02T10:${String(minute + 5).padStart(2, '0')}:00Z`),
        whiteClient: 'web',
        blackClient: 'engine',
        whiteName: 'alice',
        blackName: 'bot',
        corpusId: null,
        rated: false,
        visibility: 'public',
        initialMs: 300_000,
        incrementMs: 5_000,
        participants: [
          {
            color: 'red',
            displayName: 'alice',
            subjectType: 'user',
            subjectId: 'u_alice',
            visibility: 'public',
          },
          {
            color: 'black',
            displayName: 'bot',
            subjectType: 'bot',
            subjectId: 'bot-1',
            visibility: 'public',
          },
        ],
      });
    try {
      await finish('live_loss', 'black-wins', 0);
      await drainAchievementTriggers();
      assert.deepEqual(
        heard.filter((award) => award.achievementId.startsWith('wins:')),
        [],
        'a loss at nine wins awards nothing',
      );
      await finish('live_tenth', 'red-wins', 10);
      await drainAchievementTriggers();
    } finally {
      installAchievementEvaluator(null);
      onAchievementsAwarded(null);
    }
    const levels = heard.filter((award) => award.achievementId.startsWith('wins:'));
    assert.deepEqual(
      levels.map((award) => [award.userId, award.achievementId, award.sourceId]),
      [['u_alice', 'wins:10', 'live_tenth']],
    );
    assert.deepEqual((await evaluateAchievements({ userIds: null })).newAwards, []);
  });

  test('the backfill prints one line per level and its dry run counts each', async () => {
    await seedUsers();
    await seedWins('u_bob', 'w', 55);
    await seedWins('u_alice', 'a', 12, { from: '2026-09-10T00:00:00Z' });
    const dry = await runBackfill();
    assert.match(dry, /wins:10\s+qualified\s+2\s+would award\s+2/);
    assert.match(dry, /wins:50\s+qualified\s+1\s+would award\s+1/);
    assert.match(dry, /wins:100\s+qualified\s+0\s+would award\s+0/);
    assert.match(dry, /wins:500\s+qualified\s+0/);
    assert.equal((await ledger()).length, 0);
    const wrote = await runBackfill('--write');
    assert.match(wrote, /wins:10\s+qualified\s+2\s+awarded\s+2/);
    const again = await runBackfill('--write');
    assert.match(again, /wins:50\s+qualified\s+1\s+awarded\s+0\s+held\s+1/);
  });

  test('bot ladders: starts fresh at BOT_LADDER_LAUNCH_AT, derives beaten rungs, skips cleanly, and ignores pre-launch/off-ladder/losses', async () => {
    await seedUsers();
    // Pre-launch win against Pikafish must NOT qualify (fresh start at BOT_LADDER_LAUNCH_AT).
    await seedGame('xq_prelaunch_pikafish', {
      variant: 'xiangqi',
      mode: 'pve',
      result: 'red-wins',
      endedAt: '2026-12-09T00:59:59Z',
      seats: [
        user('u_alice', 'red'),
        {
          color: 'black',
          subjectType: 'bot',
          subjectId: 'pikafish',
          engineId: 'pikafish-xiangqi-level-8',
        },
      ],
    });
    // Alice beats Xiangqi Level 5 first (skips 1-4) at launch, then Level 2 later.
    await seedGame('xq_l5_first', {
      variant: 'xiangqi',
      mode: 'pve',
      result: 'red-wins',
      endedAt: '2026-12-09T01:00:00Z',
      seats: [
        user('u_alice', 'red'),
        {
          color: 'black',
          subjectType: 'bot',
          subjectId: 'fairy-stockfish-level-5',
          engineId: 'fairy-stockfish-xiangqi-level-5',
        },
      ],
    });
    await seedGame('xq_l2_later', {
      variant: 'xiangqi',
      mode: 'pve',
      result: 'red-wins',
      endedAt: '2026-12-09T10:00:00Z',
      seats: [
        user('u_alice', 'red'),
        {
          color: 'black',
          subjectType: 'bot',
          subjectId: 'fairy-stockfish-level-2',
          engineId: 'fairy-stockfish-xiangqi-level-2',
        },
      ],
    });
    // General Blunder is off-ladder: awards nothing for Bob.
    await seedGame('xq_blunder', {
      variant: 'xiangqi',
      mode: 'pve',
      result: 'red-wins',
      endedAt: '2026-12-09T11:00:00Z',
      seats: [
        user('u_bob', 'red'),
        {
          color: 'black',
          subjectType: 'bot',
          subjectId: 'general-blunder',
          engineId: 'fairy-stockfish-xiangqi-worst',
        },
      ],
    });
    // Loss against Pikafish awards nothing for Bob.
    await seedGame('xq_loss', {
      variant: 'xiangqi',
      mode: 'pve',
      result: 'black-wins',
      endedAt: '2026-12-09T12:00:00Z',
      seats: [
        user('u_bob', 'red'),
        {
          color: 'black',
          subjectType: 'bot',
          subjectId: 'pikafish',
          engineId: 'pikafish-xiangqi-level-8',
        },
      ],
    });
    // A win after taking a move back earns Bob nothing.
    await seedGame('xq_undo', {
      variant: 'xiangqi',
      mode: 'pve',
      result: 'red-wins',
      endedAt: '2026-12-09T13:00:00Z',
      seats: [
        user('u_bob', 'red'),
        {
          color: 'black',
          subjectType: 'bot',
          subjectId: 'fairy-stockfish-level-2',
          engineId: 'fairy-stockfish-xiangqi-level-2',
        },
      ],
    });
    await sql(
      `INSERT INTO events (room_id, seq, type, payload) VALUES ('xq_undo', 9, 'position-restored', '{}')`,
    );
    // Nor does a win because the bot failed to move.
    await seedGame('xq_bot_failed', {
      variant: 'xiangqi',
      mode: 'pve',
      result: 'red-wins',
      termination: 'engine-failure',
      endedAt: '2026-12-09T14:00:00Z',
      seats: [
        user('u_bob', 'red'),
        {
          color: 'black',
          subjectType: 'bot',
          subjectId: 'fairy-stockfish-level-2',
          engineId: 'fairy-stockfish-xiangqi-level-2',
        },
      ],
    });
    // Banqi multi-level Misty uses engine_id ('misty-banqi' = Level 7).
    await seedGame('bq_l7', {
      variant: 'banqi',
      mode: 'pve',
      result: 'red-wins',
      endedAt: '2026-12-10T10:00:00Z',
      seats: [
        user('u_alice', 'red'),
        { color: 'black', subjectType: 'bot', subjectId: 'misty', engineId: 'misty-banqi' },
      ],
    });
    // Legacy Fog Chess ('fog') single-bot Misty without engine_id.
    await seedGame('fog_misty', {
      variant: 'fog',
      mode: 'pve',
      result: 'white-wins',
      endedAt: '2026-12-11T10:00:00Z',
      seats: [
        user('u_alice', 'white'),
        { color: 'black', subjectType: 'bot', subjectId: 'misty', engineId: null },
      ],
    });
    // A variant with no ladder (retired Atomic) never earns a bot-ladder award.
    await seedGame('atomic_l1', {
      variant: 'atomic-xiangqi',
      mode: 'pve',
      result: 'red-wins',
      endedAt: '2026-12-11T12:00:00Z',
      seats: [
        user('u_bob', 'red'),
        {
          color: 'black',
          subjectType: 'bot',
          subjectId: 'fairy-stockfish-level-1',
          engineId: 'fairy-stockfish-atomic-level-1',
        },
      ],
    });
    // The per-level bots award every rung up to the one beaten.
    await seedGame('cc_l3', {
      variant: 'chinese-checkers',
      mode: 'pve',
      result: 'red-wins',
      endedAt: '2026-12-11T13:00:00Z',
      seats: [
        user('u_alice', 'red'),
        {
          color: 'blue',
          subjectType: 'bot',
          subjectId: 'chinese-checkers-level-3',
          engineId: 'chinese-checkers-level-3',
        },
      ],
    });
    await seedGame('go_l2', {
      variant: 'go',
      mode: 'pve',
      result: 'black-wins',
      endedAt: '2026-12-11T14:00:00Z',
      seats: [
        user('u_alice', 'black'),
        {
          color: 'white',
          subjectType: 'bot',
          subjectId: 'go-bot-level-2',
          engineId: 'go-bot-level-2',
        },
      ],
    });

    const first = await evaluateAchievements({ userIds: null });
    assert.equal(
      first.newAwards.filter(
        (a) => a.userId === 'u_bob' && a.achievementId.startsWith('bot-ladder-'),
      ).length,
      0,
      'off-ladder bot, loss, a win after an undo, a bot failure and ladderless variant award nothing',
    );
    const aliceLadders = (await ledger()).filter(
      (row) => row.user === 'u_alice' && row.id.startsWith('bot-ladder-'),
    );
    assert.deepEqual(
      aliceLadders
        .filter((row) => row.id.startsWith('bot-ladder-xiangqi:'))
        .map((row) => [row.id, row.source, row.at]),
      [1, 2, 3, 4, 5].map((r) => [
        `bot-ladder-xiangqi:${r}`,
        'xq_l5_first',
        '2026-12-09T01:00:00.000Z',
      ]),
    );
    assert.equal(aliceLadders.filter((row) => row.id.startsWith('bot-ladder-banqi:')).length, 7);
    assert.deepEqual(
      aliceLadders.filter((row) => row.source === 'cc_l3').map((row) => row.id),
      [1, 2, 3].map((r) => `bot-ladder-chinese-checkers:${r}`),
    );
    assert.deepEqual(
      aliceLadders.filter((row) => row.source === 'go_l2').map((row) => row.id),
      [1, 2].map((r) => `bot-ladder-go:${r}`),
    );
    assert.deepEqual(
      aliceLadders
        .filter((row) => row.id.startsWith('bot-ladder-dark-chess:'))
        .map((row) => [row.id, row.source]),
      [['bot-ladder-dark-chess:1', 'fog_misty']],
    );

    // Idempotent rerun.
    assert.deepEqual((await evaluateAchievements({ userIds: null })).newAwards, []);

    // Profile achievements API reports bot-ladder progress.
    const page = await callRoute('/api/users/alice/achievements');
    const families = (
      page.body as {
        families: Array<{ id: string; level: number; count: number; nextThreshold: number | null }>;
      }
    ).families;
    assert.deepEqual(
      families.find((f) => f.id === 'bot-ladder-xiangqi'),
      { id: 'bot-ladder-xiangqi', level: 5, count: 5, nextThreshold: 6 },
    );
    assert.deepEqual(
      families.find((f) => f.id === 'bot-ladder-dark-chess'),
      { id: 'bot-ladder-dark-chess', level: 1, count: 1, nextThreshold: null },
    );
  });

  test('GET /api/achievements/game/:roomId returns collapsed unlocked bot-ladder rung for the signed-in winner', async () => {
    await seedUsers();
    const sessionId = 'sess_alice_ladder';
    const token = 'tok_alice_ladder';
    await createAccountSession({
      id: sessionId,
      userId: 'u_alice',
      tokenHash: sha256(token),
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    });
    const cookie = `mistboard_session=${sessionId}.${token}`;

    // Signed out gets 401.
    assert.equal((await callRoute('/api/achievements/game/xq_live_l5')).status, 401);

    installAchievementEvaluator((input) => evaluateAchievements(input));
    try {
      await recordGameEnd('xq_live_l5', {
        variant: 'xiangqi',
        mode: 'pve',
        result: 'red-wins',
        termination: 'checkmate',
        plyCount: 34,
        startedAt: new Date('2026-12-09T10:00:00Z'),
        endedAt: new Date('2026-12-09T10:05:00Z'),
        whiteClient: 'web',
        blackClient: 'engine',
        whiteName: 'alice',
        blackName: 'Fairy-Stockfish Level 5',
        corpusId: null,
        rated: false,
        visibility: 'public',
        initialMs: 300_000,
        incrementMs: 5_000,
        participants: [
          {
            color: 'red',
            displayName: 'alice',
            subjectType: 'user',
            subjectId: 'u_alice',
            visibility: 'public',
          },
          {
            color: 'black',
            displayName: 'Fairy-Stockfish Level 5',
            subjectType: 'bot',
            subjectId: 'fairy-stockfish-level-5',
            engineId: 'fairy-stockfish-xiangqi-level-5',
            visibility: 'public',
          },
        ],
      });

      // Route awaits drainAchievementTriggers() so it never races the async hook.
      const resp = await callRoute('/api/achievements/game/xq_live_l5', cookie);
      assert.equal(resp.status, 200);
      const body = resp.body as {
        handle: string;
        recorded: boolean;
        unlocked: Array<{ id: string }>;
      };
      assert.equal(body.handle, 'alice');
      assert.equal(body.recorded, true);
      // Rungs 1..5 collapse to the highest rung (5), alongside first-game.
      assert.deepEqual(body.unlocked.map((u) => u.id).sort(), [
        'bot-ladder-xiangqi:5',
        'first-game',
      ]);
    } finally {
      installAchievementEvaluator(null);
    }
  });
});
