import {
  CHINESE_CHECKERS_SPEC_ID,
  correspondenceTimeControl,
  FFQ_BANQI_SPEC_ID,
  GAME_SPECS,
  GO_SPEC_ID,
  isPublicGameSpec,
  ratingPoolForSpec,
} from '@mistboard/game';
import {
  abortRunningGame,
  createUser,
  getBestRatings,
  getGameSummary,
  getLeaderboard,
  getLeaderboardSummary,
  getMostActivePlayers,
  getUserGamesPage,
  getUserProfileByHandle,
  getUserRatingHistory,
  queryGames,
  recordGameEnd,
  recordGameStart,
} from './persistence.js';
import type { ProfileBucketRating } from './persistence-profiles.js';
import {
  assert,
  definePersistenceTests,
  pg,
  TEST_DATABASE_URL,
  test,
} from './persistence-test-support.js';
import type { RatingVariant } from './rating-buckets.js';
import { bucketForGame } from './rating-buckets.js';

test('Three Kingdoms Banqi uses its own bullet, blitz, rapid and correspondence pools', () => {
  for (const [initialMs, incrementMs, timeClass] of [
    [60_000, 1_000, 'bullet'],
    [180_000, 2_000, 'blitz'],
    [300_000, 5_000, 'rapid'],
    [600_000, 5_000, 'rapid'],
  ] as const) {
    assert.deepEqual(bucketForGame({ variant: 'three-kingdoms-banqi', initialMs, incrementMs }), {
      variant: 'three_kingdoms_banqi',
      timeClass,
    });
  }
  // Rated correspondence since 2026-12-01: its own pool, never a live class.
  assert.deepEqual(
    bucketForGame({ variant: 'three-kingdoms-banqi', ...correspondenceTimeControl(1) }),
    { variant: 'three_kingdoms_banqi', timeClass: 'correspondence' },
  );
});

test('Chinese checkers uses its own live pools and its own correspondence pool (#1232)', () => {
  for (const [initialMs, incrementMs, timeClass] of [
    [60_000, 1_000, 'bullet'],
    [180_000, 2_000, 'blitz'],
    [300_000, 5_000, 'rapid'],
    [600_000, 5_000, 'rapid'],
  ] as const) {
    assert.deepEqual(bucketForGame({ variant: CHINESE_CHECKERS_SPEC_ID, initialMs, incrementMs }), {
      variant: 'chinese_checkers',
      timeClass,
    });
  }
  assert.deepEqual(
    bucketForGame({ variant: CHINESE_CHECKERS_SPEC_ID, ...correspondenceTimeControl(3) }),
    { variant: 'chinese_checkers', timeClass: 'correspondence' },
  );
});

test('Go uses its own live pools and its own correspondence pool (#1231)', () => {
  for (const [initialMs, incrementMs, timeClass] of [
    [60_000, 1_000, 'bullet'],
    [180_000, 2_000, 'blitz'],
    [300_000, 5_000, 'rapid'],
    [600_000, 5_000, 'rapid'],
  ] as const) {
    assert.deepEqual(bucketForGame({ variant: GO_SPEC_ID, initialMs, incrementMs }), {
      variant: 'go',
      timeClass,
    });
  }
  assert.deepEqual(bucketForGame({ variant: GO_SPEC_ID, ...correspondenceTimeControl(3) }), {
    variant: 'go',
    timeClass: 'correspondence',
  });
});

// Rated 2026-12-12 (migration 233): every offered Fanfanqi preset rates in its
// own pool, never plain banqi's. Planted: before, bucketForGame returned null.
test('Fanfanqi uses its own live pools for every offered preset and its own correspondence pool', () => {
  for (const [initialMs, incrementMs, timeClass] of [
    [60_000, 1_000, 'bullet'],
    [180_000, 2_000, 'blitz'],
    [300_000, 5_000, 'rapid'],
    [600_000, 5_000, 'rapid'],
    [1_800_000, 20_000, 'classical'],
  ] as const) {
    assert.deepEqual(bucketForGame({ variant: FFQ_BANQI_SPEC_ID, initialMs, incrementMs }), {
      variant: 'ffq_banqi',
      timeClass,
    });
  }
  assert.deepEqual(bucketForGame({ variant: FFQ_BANQI_SPEC_ID, ...correspondenceTimeControl(3) }), {
    variant: 'ffq_banqi',
    timeClass: 'correspondence',
  });
});

async function poolRows(client: InstanceType<typeof pg.Client>, timeClass: string) {
  const result = await client.query<{ user_id: string; elo_rating: number }>(
    'SELECT user_id, elo_rating FROM user_ratings WHERE time_class = $1 ORDER BY user_id',
    [timeClass],
  );
  return result.rows;
}

async function poolVariants(client: InstanceType<typeof pg.Client>, timeClass: string) {
  const result = await client.query<{ variant: string }>(
    'SELECT DISTINCT variant FROM user_ratings WHERE time_class = $1 ORDER BY variant',
    [timeClass],
  );
  return result.rows.map((row) => row.variant);
}

definePersistenceTests('ratings', () => {
  // #1232: red against blue. Before the blue seat was mapped, a rated Chinese
  // checkers game looked for a black seat, found none, and moved nobody; a Blue
  // win would also have scored as a draw. Planted: each assertion below fails
  // on that mapping.
  test('Chinese checkers rates both seats in its own pool; draws, casual, PvE and bots do not leak', async () => {
    const now = new Date();
    for (const id of ['ccred', 'ccblue', 'ccother']) {
      await createUser({
        id,
        email: `${id}@example.com`,
        emailVerifiedAt: now,
        handle: id,
        displayName: id,
        now,
      });
    }
    const seats = (red: string, blue: string) =>
      (['red', 'blue'] as const).map((color) => {
        const id = color === 'red' ? red : blue;
        return {
          color,
          displayName: id,
          subjectType: 'user' as const,
          subjectId: id,
          visibility: 'public' as const,
        };
      });
    const summary = {
      variant: CHINESE_CHECKERS_SPEC_ID,
      mode: 'pvp' as const,
      rated: true,
      result: 'blue-wins' as const,
      termination: 'race' as const,
      plyCount: 40,
      startedAt: now,
      endedAt: now,
      initialMs: 180_000,
      incrementMs: 2_000,
      whiteClient: null,
      blackClient: null,
      whiteName: null,
      blackName: null,
      corpusId: null,
      visibility: 'public' as const,
      participants: seats('ccred', 'ccblue'),
    };
    const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
    await client.connect();
    try {
      const ratings = async () =>
        (
          await client.query<{
            user_id: string;
            variant: string;
            time_class: string;
            elo_rating: number;
            games_played: number;
          }>(
            `SELECT user_id, variant, time_class, elo_rating, games_played FROM user_ratings
             WHERE user_id IN ('ccred', 'ccblue', 'ccother') ORDER BY user_id, time_class`,
          )
        ).rows;

      // A rated live game: Blue won, so Blue gains and Red loses, in the CC pool.
      await recordGameEnd('cc-rated-blitz', summary);
      const afterWin = await ratings();
      assert.deepEqual(
        afterWin.map((row) => [row.user_id, row.variant, row.time_class]),
        [
          ['ccblue', 'chinese_checkers', 'blitz'],
          ['ccred', 'chinese_checkers', 'blitz'],
        ],
      );
      assert.ok(afterWin.find((row) => row.user_id === 'ccblue')!.elo_rating > 1500);
      assert.ok(afterWin.find((row) => row.user_id === 'ccred')!.elo_rating < 1500);
      const participants = await client.query<{ color: string; elo_after: number | null }>(
        'SELECT color, elo_after FROM game_participants WHERE game_id = $1 ORDER BY color',
        ['cc-rated-blitz'],
      );
      assert.deepEqual(
        participants.rows.map((row) => [row.color, row.elo_after !== null]),
        [
          ['blue', true],
          ['red', true],
        ],
      );

      // A move-limit draw is rated as a draw: both seats move (the lower-rated
      // Red gains), and each plays a second rated game.
      await recordGameEnd('cc-rated-draw', {
        ...summary,
        result: 'draw',
        termination: 'draw',
      });
      const afterDraw = await ratings();
      const redDraw = afterDraw.find((row) => row.user_id === 'ccred')!;
      const blueDraw = afterDraw.find((row) => row.user_id === 'ccblue')!;
      assert.equal(redDraw.games_played, 2);
      assert.equal(blueDraw.games_played, 2);
      assert.ok(redDraw.elo_rating > afterWin.find((row) => row.user_id === 'ccred')!.elo_rating);
      assert.ok(blueDraw.elo_rating < afterWin.find((row) => row.user_id === 'ccblue')!.elo_rating);

      // Casual, PvE (even a malformed rated one) and a bot seat move nobody.
      await recordGameEnd('cc-casual', { ...summary, rated: false });
      await recordGameEnd('cc-pve', { ...summary, mode: 'pve' });
      await recordGameEnd('cc-bot', {
        ...summary,
        mode: 'pve',
        participants: [
          seats('ccred', 'ccblue')[0]!,
          {
            color: 'blue' as const,
            displayName: 'Level 1',
            subjectType: 'bot' as const,
            subjectId: 'chinese-checkers-level-1',
            visibility: 'public' as const,
          },
        ],
      });
      assert.deepEqual(await ratings(), afterDraw);

      // Rated correspondence writes the CC correspondence pool, never a live one.
      await recordGameEnd('cc-rated-correspondence', {
        ...summary,
        participants: seats('ccother', 'ccblue'),
        result: 'red-wins',
        ...correspondenceTimeControl(3),
      });
      const afterCorrespondence = await ratings();
      const correspondenceRows = afterCorrespondence.filter(
        (row) => row.time_class === 'correspondence',
      );
      assert.deepEqual(
        correspondenceRows.map((row) => [row.user_id, row.variant]),
        [
          ['ccblue', 'chinese_checkers'],
          ['ccother', 'chinese_checkers'],
        ],
      );
      assert.ok(correspondenceRows.find((row) => row.user_id === 'ccother')!.elo_rating > 1500);
      assert.deepEqual(
        afterCorrespondence.filter((row) => row.time_class !== 'correspondence'),
        afterDraw,
        'the live blitz pool is untouched by a correspondence game',
      );

      // Launched (#1232): the pool is on the ladders and the profile rail.
      const ladders = await getLeaderboardSummary({ timeClass: 'blitz' });
      assert.ok(ladders.some((entry) => entry.variant === 'chinese_checkers'));
      const profile = await getUserProfileByHandle('ccblue', null);
      assert.ok(profile?.ratings.some((rating) => rating.variant === 'chinese_checkers'));
    } finally {
      await client.end();
    }
  });

  // #1231: black against white, komi 7, so a scored tie (jigo) is a draw.
  // Planted: a pool missing from the user_ratings CHECK (migration 226) fails
  // the first write; a jigo stored as a win fails the draw assertions.
  test('Go rates both seats in its own pool; a jigo is a draw; casual, PvE and bots do not move it', async () => {
    const now = new Date();
    for (const id of ['goblack', 'gowhite', 'goother']) {
      await createUser({
        id,
        email: `${id}@example.com`,
        emailVerifiedAt: now,
        handle: id,
        displayName: id,
        now,
      });
    }
    const seats = (black: string, white: string) =>
      (['black', 'white'] as const).map((color) => {
        const id = color === 'black' ? black : white;
        return {
          color,
          displayName: id,
          subjectType: 'user' as const,
          subjectId: id,
          visibility: 'public' as const,
        };
      });
    const summary = {
      variant: GO_SPEC_ID,
      mode: 'pvp' as const,
      rated: true,
      result: 'white-wins' as const,
      termination: 'points' as const,
      plyCount: 60,
      startedAt: now,
      endedAt: now,
      initialMs: 180_000,
      incrementMs: 2_000,
      whiteClient: null,
      blackClient: null,
      whiteName: null,
      blackName: null,
      corpusId: null,
      visibility: 'public' as const,
      participants: seats('goblack', 'gowhite'),
    };
    const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
    await client.connect();
    try {
      const ratings = async () =>
        (
          await client.query<{
            user_id: string;
            variant: string;
            time_class: string;
            elo_rating: number;
            games_played: number;
          }>(
            `SELECT user_id, variant, time_class, elo_rating, games_played FROM user_ratings
             WHERE user_id IN ('goblack', 'gowhite', 'goother') ORDER BY user_id, time_class`,
          )
        ).rows;

      // A rated live game won on points by White: White gains, Black loses.
      await recordGameEnd('go-rated-blitz', summary);
      const afterWin = await ratings();
      assert.deepEqual(
        afterWin.map((row) => [row.user_id, row.variant, row.time_class]),
        [
          ['goblack', 'go', 'blitz'],
          ['gowhite', 'go', 'blitz'],
        ],
      );
      const blackWin = afterWin.find((row) => row.user_id === 'goblack')!;
      const whiteWin = afterWin.find((row) => row.user_id === 'gowhite')!;
      assert.ok(whiteWin.elo_rating > 1500);
      assert.ok(blackWin.elo_rating < 1500);
      const participants = await client.query<{ color: string; elo_after: number | null }>(
        'SELECT color, elo_after FROM game_participants WHERE game_id = $1 ORDER BY color',
        ['go-rated-blitz'],
      );
      assert.deepEqual(
        participants.rows.map((row) => [row.color, row.elo_after !== null]),
        [
          ['black', true],
          ['white', true],
        ],
      );

      // A jigo is rated as a draw: both seats play a second rated game and the
      // lower-rated Black gains from it.
      await recordGameEnd('go-rated-jigo', { ...summary, result: 'draw' });
      const afterDraw = await ratings();
      const blackDraw = afterDraw.find((row) => row.user_id === 'goblack')!;
      const whiteDraw = afterDraw.find((row) => row.user_id === 'gowhite')!;
      assert.equal(blackDraw.games_played, 2);
      assert.equal(whiteDraw.games_played, 2);
      assert.ok(blackDraw.elo_rating > blackWin.elo_rating, 'Black gains from the draw');
      assert.ok(whiteDraw.elo_rating < whiteWin.elo_rating, 'White loses from the draw');
      assert.equal(
        blackDraw.elo_rating - blackWin.elo_rating,
        whiteWin.elo_rating - whiteDraw.elo_rating,
        'a draw moves both seats by the same amount',
      );

      // Casual, PvE (even a malformed rated one) and a bot seat move nobody.
      await recordGameEnd('go-casual', { ...summary, rated: false });
      await recordGameEnd('go-pve', { ...summary, mode: 'pve' });
      await recordGameEnd('go-bot', {
        ...summary,
        mode: 'pve',
        participants: [
          seats('goblack', 'gowhite')[0]!,
          {
            color: 'white' as const,
            displayName: 'Level 3',
            subjectType: 'bot' as const,
            subjectId: 'go-bot-level-3',
            visibility: 'public' as const,
          },
        ],
      });
      assert.deepEqual(await ratings(), afterDraw);

      // Rated correspondence writes the Go correspondence pool, never a live one.
      await recordGameEnd('go-rated-correspondence', {
        ...summary,
        participants: seats('goother', 'gowhite'),
        result: 'black-wins',
        ...correspondenceTimeControl(3),
      });
      const afterCorrespondence = await ratings();
      const correspondenceRows = afterCorrespondence.filter(
        (row) => row.time_class === 'correspondence',
      );
      assert.deepEqual(
        correspondenceRows.map((row) => [row.user_id, row.variant]),
        [
          ['goother', 'go'],
          ['gowhite', 'go'],
        ],
      );
      assert.ok(correspondenceRows.find((row) => row.user_id === 'goother')!.elo_rating > 1500);
      assert.deepEqual(
        afterCorrespondence.filter((row) => row.time_class !== 'correspondence'),
        afterDraw,
        'the live blitz pool is untouched by a correspondence game',
      );

      // The pool is on the ladders and the profile rail only once Go is public (#1231).
      const listed = isPublicGameSpec(GO_SPEC_ID);
      const ladders = await getLeaderboardSummary({ timeClass: 'blitz' });
      assert.equal(
        ladders.some((entry) => entry.variant === 'go'),
        listed,
      );
      const profile = await getUserProfileByHandle('gowhite', null);
      assert.ok(profile);
      assert.equal(
        profile.ratings.some((rating) => rating.variant === 'go'),
        listed,
      );
    } finally {
      await client.end();
    }
  });

  // Rated 2026-12-12. Planted: without migration 233 the first rated write
  // fails the user_ratings CHECK; before the spec was rated, nobody moved.
  test('Fanfanqi rates both seats in its own pool; casual, PvE and bots do not move it', async () => {
    const now = new Date();
    for (const id of ['ffqred', 'ffqblack', 'ffqother']) {
      await createUser({
        id,
        email: `${id}@example.com`,
        emailVerifiedAt: now,
        handle: id,
        displayName: id,
        now,
      });
    }
    const seats = (red: string, black: string) =>
      (['red', 'black'] as const).map((color) => {
        const id = color === 'red' ? red : black;
        return {
          color,
          displayName: id,
          subjectType: 'user' as const,
          subjectId: id,
          visibility: 'public' as const,
        };
      });
    const summary = {
      variant: FFQ_BANQI_SPEC_ID,
      mode: 'pvp' as const,
      rated: true,
      result: 'red-wins' as const,
      termination: 'points' as const,
      plyCount: 40,
      startedAt: now,
      endedAt: now,
      initialMs: 180_000,
      incrementMs: 2_000,
      whiteClient: null,
      blackClient: null,
      whiteName: null,
      blackName: null,
      corpusId: null,
      visibility: 'public' as const,
      participants: seats('ffqred', 'ffqblack'),
    };
    const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
    await client.connect();
    try {
      const ratings = async () =>
        (
          await client.query<{
            user_id: string;
            variant: string;
            time_class: string;
            elo_rating: number;
            games_played: number;
          }>(
            `SELECT user_id, variant, time_class, elo_rating, games_played FROM user_ratings
             WHERE user_id IN ('ffqred', 'ffqblack', 'ffqother') ORDER BY user_id, time_class`,
          )
        ).rows;

      await recordGameEnd('ffq-rated-blitz', summary);
      const afterWin = await ratings();
      assert.deepEqual(
        afterWin.map((row) => [row.user_id, row.variant, row.time_class]),
        [
          ['ffqblack', 'ffq_banqi', 'blitz'],
          ['ffqred', 'ffq_banqi', 'blitz'],
        ],
      );
      assert.ok(afterWin.find((row) => row.user_id === 'ffqred')!.elo_rating > 1500);
      assert.ok(afterWin.find((row) => row.user_id === 'ffqblack')!.elo_rating < 1500);
      const participants = await client.query<{ color: string; elo_after: number | null }>(
        'SELECT color, elo_after FROM game_participants WHERE game_id = $1 ORDER BY color',
        ['ffq-rated-blitz'],
      );
      assert.deepEqual(
        participants.rows.map((row) => [row.color, row.elo_after !== null]),
        [
          ['black', true],
          ['red', true],
        ],
      );

      // Casual, PvE (even a malformed rated one) and a bot seat move nobody.
      await recordGameEnd('ffq-casual', { ...summary, rated: false });
      await recordGameEnd('ffq-pve', { ...summary, mode: 'pve' });
      await recordGameEnd('ffq-bot', {
        ...summary,
        mode: 'pve',
        participants: [
          seats('ffqred', 'ffqblack')[0]!,
          {
            color: 'black' as const,
            displayName: 'Level 1',
            subjectType: 'bot' as const,
            subjectId: 'misty-ffq-banqi-level-1',
            visibility: 'public' as const,
          },
        ],
      });
      assert.deepEqual(await ratings(), afterWin);

      // Rated correspondence writes the Fanfanqi correspondence pool only.
      await recordGameEnd('ffq-rated-correspondence', {
        ...summary,
        participants: seats('ffqother', 'ffqblack'),
        ...correspondenceTimeControl(3),
      });
      const afterCorrespondence = await ratings();
      assert.deepEqual(
        afterCorrespondence
          .filter((row) => row.time_class === 'correspondence')
          .map((row) => [row.user_id, row.variant]),
        [
          ['ffqblack', 'ffq_banqi'],
          ['ffqother', 'ffq_banqi'],
        ],
      );
      assert.deepEqual(
        afterCorrespondence.filter((row) => row.time_class !== 'correspondence'),
        afterWin,
        'the live blitz pool is untouched by a correspondence game',
      );

      // Public spec: the pool is on the ladders and the profile rail.
      const listed = isPublicGameSpec(FFQ_BANQI_SPEC_ID);
      const ladders = await getLeaderboardSummary({ timeClass: 'blitz' });
      assert.equal(
        ladders.some((entry) => entry.variant === 'ffq_banqi'),
        listed,
      );
      const profile = await getUserProfileByHandle('ffqred', null);
      assert.ok(profile);
      assert.equal(
        profile.ratings.some((rating) => rating.variant === 'ffq_banqi'),
        listed,
      );
    } finally {
      await client.end();
    }
  });

  test('Three Kingdoms Banqi moves both accounts into its public pool; PvE never moves ratings', async () => {
    const now = new Date();
    for (const id of ['tkfirst', 'tksecond']) {
      await createUser({
        id,
        email: `${id}@example.com`,
        emailVerifiedAt: now,
        handle: id,
        displayName: id,
        now,
      });
    }
    const summary = {
      variant: 'three-kingdoms-banqi',
      mode: 'pvp' as const,
      rated: true,
      result: 'red-wins' as const,
      termination: 'resignation' as const,
      plyCount: 3,
      startedAt: now,
      endedAt: now,
      initialMs: 180_000,
      incrementMs: 2_000,
      whiteClient: null,
      blackClient: null,
      whiteName: null,
      blackName: null,
      corpusId: null,
      visibility: 'public' as const,
      participants: (['red', 'black'] as const).map((color, index) => ({
        color,
        displayName: index === 0 ? 'tkfirst' : 'tksecond',
        subjectType: 'user' as const,
        subjectId: index === 0 ? 'tkfirst' : 'tksecond',
        visibility: 'public' as const,
      })),
    };
    await recordGameEnd('tk-rated-pvp', summary);
    const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
    await client.connect();
    try {
      const ratings = () =>
        client.query<{ user_id: string; elo_rating: number }>(
          'SELECT user_id, elo_rating FROM user_ratings ORDER BY user_id',
        );
      const before = (await ratings()).rows;
      assert.equal(before.length, 2);
      assert.ok(before.find((row) => row.user_id === 'tkfirst')!.elo_rating > 1500);
      assert.ok(before.find((row) => row.user_id === 'tksecond')!.elo_rating < 1500);
      const profile = await getUserProfileByHandle('tkfirst', null);
      const row = profile?.ratings.find((rating) => rating.variant === 'three_kingdoms_banqi');
      assert.equal(row?.ratedGamesPlayed, 1);
      assert.equal(row?.totalGamesPlayed, 1);
      assert.ok((row?.eloRating ?? 0) > 1500);
      assert.ok(!profile?.ratings.some((rating) => rating.variant === 'banqi'));
      const ladder = await getLeaderboard({ variant: 'three_kingdoms_banqi', timeClass: 'blitz' });
      const ladders = await getLeaderboardSummary({ timeClass: 'blitz' });
      assert.ok(ladders.some((entry) => entry.variant === 'three_kingdoms_banqi'));
      for (const payload of [profile, ladder, ladders]) {
        assert.doesNotMatch(JSON.stringify(payload), /"(?:board|setup|deal|events|snapshot)"\s*:/);
      }
      // Even a malformed rated PvE summary with two account participants may
      // not move either account. The real room factory also forces casual.
      await recordGameEnd('tk-pve', { ...summary, mode: 'pve' });
      assert.deepEqual((await ratings()).rows, before);
      // A finished rated correspondence game (2026-12-01) moves both accounts in
      // TK's own correspondence pool and leaves the live blitz rows alone.
      await recordGameEnd('tk-correspondence', {
        ...summary,
        ...correspondenceTimeControl(1),
      });
      assert.deepEqual(await poolRows(client, 'blitz'), before);
      const correspondence = await poolRows(client, 'correspondence');
      assert.deepEqual(
        correspondence.map((row) => row.user_id),
        ['tkfirst', 'tksecond'],
      );
      assert.deepEqual(await poolVariants(client, 'correspondence'), ['three_kingdoms_banqi']);
      assert.ok(correspondence[0]!.elo_rating > 1500);
      assert.ok(correspondence[1]!.elo_rating < 1500);
    } finally {
      await client.end();
    }
  });

  test('a finished rated Gomoku correspondence game moves both accounts in its own correspondence pool', async () => {
    const now = new Date();
    for (const id of ['gkblack', 'gkwhite']) {
      await createUser({
        id,
        email: `${id}@example.com`,
        emailVerifiedAt: now,
        handle: id,
        displayName: id,
        now,
      });
    }
    await recordGameEnd('gomoku-rated-correspondence', {
      variant: 'gomoku',
      mode: 'pvp' as const,
      rated: true,
      result: 'black-wins' as const,
      termination: 'resignation' as const,
      plyCount: 9,
      startedAt: now,
      endedAt: now,
      ...correspondenceTimeControl(3),
      whiteClient: null,
      blackClient: null,
      whiteName: null,
      blackName: null,
      corpusId: null,
      visibility: 'public' as const,
      participants: (['black', 'white'] as const).map((color) => ({
        color,
        displayName: color === 'black' ? 'gkblack' : 'gkwhite',
        subjectType: 'user' as const,
        subjectId: color === 'black' ? 'gkblack' : 'gkwhite',
        visibility: 'public' as const,
      })),
    });
    const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
    await client.connect();
    try {
      assert.deepEqual(await poolVariants(client, 'correspondence'), ['gomoku']);
      const rows = await poolRows(client, 'correspondence');
      assert.deepEqual(
        rows.map((row) => row.user_id),
        ['gkblack', 'gkwhite'],
      );
      assert.ok(rows[0]!.elo_rating > 1500, 'black won');
      assert.ok(rows[1]!.elo_rating < 1500);
      for (const timeClass of ['bullet', 'blitz', 'rapid']) {
        assert.deepEqual(await poolRows(client, timeClass), [], timeClass);
      }
    } finally {
      await client.end();
    }
  });

  test('a rated 30+20 game moves both accounts in the Classical pool and reaches its ladder (#1375)', async () => {
    const now = new Date();
    for (const id of ['clred', 'clblack']) {
      await createUser({
        id,
        email: `${id}@example.com`,
        emailVerifiedAt: now,
        handle: id,
        displayName: id,
        profileVisibility: 'public',
        now,
      });
    }
    const game = {
      variant: 'xiangqi',
      mode: 'pvp' as const,
      result: 'red-wins' as const,
      termination: 'resignation' as const,
      plyCount: 40,
      startedAt: now,
      endedAt: now,
      whiteClient: null,
      blackClient: null,
      whiteName: null,
      blackName: null,
      corpusId: null,
      visibility: 'public' as const,
      participants: (['red', 'black'] as const).map((color) => ({
        color,
        displayName: `cl${color}`,
        subjectType: 'user' as const,
        subjectId: `cl${color}`,
        visibility: 'public' as const,
      })),
    };
    await recordGameEnd('classical-rated', {
      ...game,
      rated: true,
      initialMs: 1_800_000,
      incrementMs: 20_000,
    });
    await recordGameEnd('classical-custom', {
      ...game,
      rated: false,
      initialMs: 5_400_000,
      incrementMs: 30_000,
    });
    await recordGameEnd('classical-not-correspondence', {
      ...game,
      rated: false,
      ...correspondenceTimeControl(3),
    });
    const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
    await client.connect();
    try {
      const rows = await poolRows(client, 'classical');
      assert.deepEqual(
        rows.map((row) => row.user_id),
        ['clblack', 'clred'],
      );
      assert.ok(rows[1]!.elo_rating > 1500, 'red won');
      for (const timeClass of ['bullet', 'blitz', 'rapid', 'correspondence']) {
        assert.deepEqual(await poolRows(client, timeClass), [], timeClass);
      }
    } finally {
      await client.end();
    }
    const board = await getLeaderboard({ variant: 'xiangqi', timeClass: 'classical', limit: 10 });
    assert.deepEqual(
      board.map((entry) => entry.handle),
      ['clred', 'clblack'],
    );
    // The games filter names a custom pace by the same speed the game page does.
    const listed = await queryGames({ timeClass: 'classical' });
    assert.deepEqual(listed.games.map((entry) => entry.roomId).sort(), [
      'classical-custom',
      'classical-rated',
    ]);
  });

  test('rated PvP game updates both players Glicko ratings', async () => {
    const now = new Date();
    await createUser({
      id: 'user_white',
      email: 'w@example.com',
      emailVerifiedAt: now,
      handle: 'whiteplayer',
      displayName: 'White',
      now,
    });
    await createUser({
      id: 'user_black',
      email: 'b@example.com',
      emailVerifiedAt: now,
      handle: 'blackplayer',
      displayName: 'Black',
      now,
    });

    await recordGameEnd('rated-pvp-1', {
      variant: 'dark-chess',
      mode: 'pvp',
      rated: true,
      result: 'white-wins',
      termination: 'king-captured',
      plyCount: 30,
      startedAt: now,
      endedAt: now,
      initialMs: 180000, // 3+2 → blitz bucket
      incrementMs: 2000,
      whiteClient: 'browser',
      blackClient: 'browser',
      whiteName: 'White',
      blackName: 'Black',
      corpusId: null,
      participants: [
        {
          color: 'white',
          displayName: 'White',
          subjectType: 'user',
          subjectId: 'user_white',
          visibility: 'public',
        },
        {
          color: 'black',
          displayName: 'Black',
          subjectType: 'user',
          subjectId: 'user_black',
          visibility: 'public',
        },
      ],
      visibility: 'public',
    });

    const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
    await client.connect();
    try {
      const { rows } = await client.query<{
        user_id: string;
        elo_rating: number;
        rating_deviation: number;
        volatility: string;
        games_played: number;
      }>(
        `SELECT user_id, elo_rating, rating_deviation, volatility, games_played
         FROM user_ratings WHERE variant = 'fog' AND time_class = 'blitz'`,
      );
      assert.equal(rows.length, 2, 'both players got a rating row');
      const white = rows.find((r) => r.user_id === 'user_white')!;
      const black = rows.find((r) => r.user_id === 'user_black')!;
      // Winner rises above the 1500 base, loser falls below it.
      assert.ok(white.elo_rating > 1500, `white rating ${white.elo_rating}`);
      assert.ok(black.elo_rating < 1500, `black rating ${black.elo_rating}`);
      // RD tightened from the 350 default; volatility persisted.
      assert.ok(white.rating_deviation < 350, `white RD ${white.rating_deviation}`);
      assert.ok(Number(white.volatility) > 0, 'volatility stored');
      assert.equal(white.games_played, 1);

      // The per-game rating-event log (game_participants) recorded before/after.
      const { rows: parts } = await client.query<{
        elo_before: number;
        elo_after: number;
        rd_after: number;
      }>(
        `SELECT elo_before, elo_after, rd_after FROM game_participants
         WHERE game_id = 'rated-pvp-1' AND color = 'white'`,
      );
      assert.equal(parts[0]!.elo_before, 1500);
      assert.ok(parts[0]!.elo_after > 1500);
      assert.ok(parts[0]!.rd_after < 350);
    } finally {
      await client.end();
    }

    // The game summary exposes the rating delta so the game page can show +/-.
    const summary = await getGameSummary('rated-pvp-1');
    const wp = summary?.participants?.find((p) => p.color === 'white');
    assert.equal(wp?.ratingBefore, 1500, 'summary exposes ratingBefore');
    assert.ok((wp?.ratingAfter ?? 0) > 1500, 'summary exposes ratingAfter');
  });

  test('rated standard Xiangqi PvP game rates red and black users in the xiangqi bucket', async () => {
    // Regression for the #151 flip: xiangqi seats are red/black, and until the
    // ratedParticipantColorsForVariant entry existed the rating block searched
    // for a 'white' participant, found none, and SILENTLY rated nobody while
    // the games row still said rated=true.
    const now = new Date();
    await createUser({
      id: 'user_xq_red',
      email: 'xq-red@example.com',
      emailVerifiedAt: now,
      handle: 'xqred',
      displayName: 'XQ Red',
      now,
    });
    await createUser({
      id: 'user_xq_black',
      email: 'xq-black@example.com',
      emailVerifiedAt: now,
      handle: 'xqblack',
      displayName: 'XQ Black',
      now,
    });

    await recordGameEnd('rated-xq-1', {
      variant: 'xiangqi',
      mode: 'pvp',
      rated: true,
      result: 'black-wins',
      termination: 'resignation',
      plyCount: 3,
      startedAt: now,
      endedAt: now,
      initialMs: 180000,
      incrementMs: 2000,
      whiteClient: null,
      blackClient: null,
      whiteName: null,
      blackName: null,
      corpusId: null,
      participants: [
        {
          color: 'red',
          displayName: 'XQ Red',
          subjectType: 'user',
          subjectId: 'user_xq_red',
          visibility: 'public',
        },
        {
          color: 'black',
          displayName: 'XQ Black',
          subjectType: 'user',
          subjectId: 'user_xq_black',
          visibility: 'public',
        },
      ],
      visibility: 'public',
    });

    const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
    await client.connect();
    try {
      const { rows } = await client.query<{
        user_id: string;
        elo_rating: number;
        games_played: number;
      }>(
        `SELECT user_id, elo_rating, games_played
         FROM user_ratings WHERE variant = 'xiangqi' AND time_class = 'blitz'`,
      );
      assert.equal(rows.length, 2, 'both xiangqi players got a rating row');
      const red = rows.find((r) => r.user_id === 'user_xq_red')!;
      const black = rows.find((r) => r.user_id === 'user_xq_black')!;
      assert.ok(black.elo_rating > 1500, `black rating ${black.elo_rating}`);
      assert.ok(red.elo_rating < 1500, `red rating ${red.elo_rating}`);
      assert.equal(black.games_played, 1);
    } finally {
      await client.end();
    }
  });

  test('rated PvP game rates both seats in its own pool for every rated variant', async () => {
    // The rating block found its two seats through a hand-kept spec-id list of
    // red/black variants. Every variant missing from it (atomic, duck, dark
    // xiangqi, jungle, flip jungle) recorded rated=true and moved nobody's
    // rating, the same silent skip as the #151 xiangqi regression above. Every
    // rated spec is driven here, so a new rated variant is covered on arrival.
    const now = new Date();
    const ratedSpecs = GAME_SPECS.filter((spec) => ratingPoolForSpec(spec.id) !== null);
    assert.ok(ratedSpecs.length > 0);
    for (const [index, spec] of ratedSpecs.entries()) {
      const pool = ratingPoolForSpec(spec.id)!;
      const [firstColor, secondColor] = spec.board.startsWith('chess-')
        ? (['white', 'black'] as const)
        : spec.id === CHINESE_CHECKERS_SPEC_ID
          ? (['red', 'blue'] as const)
          : (['red', 'black'] as const);
      const firstId = `user_pool_${index}_first`;
      const secondId = `user_pool_${index}_second`;
      for (const [slot, id] of [firstId, secondId].entries()) {
        await createUser({
          id,
          email: `${id}@example.com`,
          emailVerifiedAt: now,
          handle: `pool${index}${slot === 0 ? 'a' : 'b'}`,
          displayName: id,
          now,
        });
      }
      const roomId = `rated-pool-${spec.id}`;
      await recordGameEnd(roomId, {
        variant: spec.id,
        mode: 'pvp',
        rated: true,
        result: secondColor === 'blue' ? 'blue-wins' : 'black-wins',
        termination: 'resignation',
        plyCount: 3,
        startedAt: now,
        endedAt: now,
        initialMs: 180000,
        incrementMs: 2000,
        whiteClient: null,
        blackClient: null,
        whiteName: null,
        blackName: null,
        corpusId: null,
        participants: [
          {
            color: firstColor,
            displayName: firstId,
            subjectType: 'user',
            subjectId: firstId,
            visibility: 'public',
          },
          {
            color: secondColor,
            displayName: secondId,
            subjectType: 'user',
            subjectId: secondId,
            visibility: 'public',
          },
        ],
        visibility: 'public',
      });

      const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
      await client.connect();
      try {
        const { rows } = await client.query<{ user_id: string; elo_rating: number }>(
          `SELECT user_id, elo_rating FROM user_ratings
           WHERE variant = $1 AND time_class = 'blitz' AND user_id = ANY($2)`,
          [pool, [firstId, secondId]],
        );
        assert.equal(rows.length, 2, `${spec.id}: both seats got a ${pool} rating row`);
        const first = rows.find((row) => row.user_id === firstId)!;
        const second = rows.find((row) => row.user_id === secondId)!;
        assert.ok(second.elo_rating > 1500, `${spec.id}: winner ${second.elo_rating}`);
        assert.ok(first.elo_rating < 1500, `${spec.id}: loser ${first.elo_rating}`);
        const participants = await client.query<{ elo_after: number | null }>(
          'SELECT elo_after FROM game_participants WHERE game_id = $1',
          [roomId],
        );
        assert.equal(
          participants.rows.filter((row) => row.elo_after !== null).length,
          2,
          `${spec.id}: both participant rows carry the rating event`,
        );
      } finally {
        await client.end();
      }
    }
  });

  test('rated game rates on a forfeit (abandonment) termination', async () => {
    // Rating is termination-independent: any completed rated PvP game rates.
    // Forfeit (abandonment) is a real win, so it must move ratings like any other.
    const now = new Date();
    await createUser({
      id: 'ff_w',
      email: 'ffw@e.com',
      emailVerifiedAt: now,
      handle: 'ffwhite',
      displayName: 'FFW',
      now,
    });
    await createUser({
      id: 'ff_b',
      email: 'ffb@e.com',
      emailVerifiedAt: now,
      handle: 'ffblack',
      displayName: 'FFB',
      now,
    });
    await recordGameEnd('rated-forfeit', {
      variant: 'dark-chess',
      mode: 'pvp',
      rated: true,
      result: 'white-wins',
      termination: 'abandonment',
      plyCount: 12,
      startedAt: now,
      endedAt: now,
      initialMs: 180000,
      incrementMs: 2000,
      whiteClient: 'b',
      blackClient: 'b',
      whiteName: 'FFW',
      blackName: 'FFB',
      corpusId: null,
      participants: [
        {
          color: 'white',
          displayName: 'FFW',
          subjectType: 'user',
          subjectId: 'ff_w',
          visibility: 'public',
        },
        {
          color: 'black',
          displayName: 'FFB',
          subjectType: 'user',
          subjectId: 'ff_b',
          visibility: 'public',
        },
      ],
      visibility: 'public',
    });

    const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
    await client.connect();
    try {
      const { rows } = await client.query<{ user_id: string; elo_rating: number }>(
        `SELECT user_id, elo_rating FROM user_ratings WHERE variant = 'fog' AND time_class = 'blitz'`,
      );
      assert.equal(rows.length, 2, 'forfeit rated both players');
      assert.ok(rows.find((r) => r.user_id === 'ff_w')!.elo_rating > 1500, 'forfeit winner gained');
      assert.ok(rows.find((r) => r.user_id === 'ff_b')!.elo_rating < 1500, 'forfeit loser lost');
    } finally {
      await client.end();
    }
  });

  test('aborted game does not affect ratings', async () => {
    // Aborts go through abortRunningGame (status='aborted'), never recordGameEnd,
    // so they must never touch ratings — even for a rated PvP room of two accounts.
    const now = new Date();
    await createUser({
      id: 'ab_w',
      email: 'abw@e.com',
      emailVerifiedAt: now,
      handle: 'abwhite',
      displayName: 'ABW',
      now,
    });
    await createUser({
      id: 'ab_b',
      email: 'abb@e.com',
      emailVerifiedAt: now,
      handle: 'abblack',
      displayName: 'ABB',
      now,
    });
    await recordGameStart('rated-aborted', {
      variant: 'dark-chess',
      mode: 'pvp',
      startedAt: now,
      whiteClient: 'b',
      blackClient: 'b',
      whiteName: 'ABW',
      blackName: 'ABB',
      corpusId: null,
    });
    const aborted = await abortRunningGame('rated-aborted', {
      abortedReason: 'user-abort',
      termination: 'abandoned',
    });
    assert.equal(aborted, true, 'running game was aborted');

    const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
    await client.connect();
    try {
      const { rows } = await client.query(`SELECT 1 FROM user_ratings WHERE user_id = ANY($1)`, [
        ['ab_w', 'ab_b'],
      ]);
      assert.equal(rows.length, 0, 'aborted game created no rating rows');
    } finally {
      await client.end();
    }
  });

  test('leaderboard shows provisional players (marked) ranked low by conservative rating', async () => {
    const now = new Date();
    await createUser({
      id: 'u_hi',
      email: 'hi@e.com',
      emailVerifiedAt: now,
      handle: 'settledhi',
      displayName: 'Hi',
      profileVisibility: 'public',
      now,
    });
    await createUser({
      id: 'u_lo',
      email: 'lo@e.com',
      emailVerifiedAt: now,
      handle: 'settledlo',
      displayName: 'Lo',
      profileVisibility: 'public',
      now,
    });
    await createUser({
      id: 'u_pv',
      email: 'pv@e.com',
      emailVerifiedAt: now,
      handle: 'provis',
      displayName: 'Pv',
      profileVisibility: 'public',
      now,
    });

    const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
    await client.connect();
    try {
      // Conservative (rating - 2*RD): hi=1480, lo=1430, pv=1300.
      // pv has the highest RAW rating (1900) but RD 300 (provisional) → it sorts
      // LAST by conservative rating and is marked provisional, not hidden.
      await client.query(
        `INSERT INTO user_ratings (user_id, variant, time_class, elo_rating, rating_deviation, volatility, games_played, last_rated_at)
         VALUES
          ('u_hi','fog','blitz',1600,60,0.06,20,now()),
          ('u_lo','fog','blitz',1550,60,0.06,20,now()),
          ('u_pv','fog','blitz',1900,300,0.06,3,now())`,
      );
    } finally {
      await client.end();
    }

    const board = await getLeaderboard({ variant: 'fog', timeClass: 'blitz', limit: 100 });
    assert.equal(board.length, 3, 'provisional player is shown, not hidden');
    assert.equal(board[0]!.handle, 'settledhi', 'highest conservative rating ranks first');
    assert.equal(board[0]!.provisional, false);
    assert.equal(board[1]!.handle, 'settledlo');
    assert.equal(board[2]!.handle, 'provis', 'provisional sorts last despite highest raw rating');
    assert.equal(board[2]!.provisional, true);
    assert.equal(
      board[2]!.eloRating,
      1900,
      'displays actual rating (with "?" client-side), not conservative',
    );
    assert.equal(board[0]!.rank, 1);
  });

  test('ladders leave out stats-excluded accounts (operator and QA test games)', async () => {
    const now = new Date();
    for (const [id, handle] of [
      ['lx_real', 'lx-real'],
      ['lx_test', 'lx-test'],
    ] as const) {
      await createUser({
        id,
        email: `${id}@lx.com`,
        emailVerifiedAt: now,
        handle,
        displayName: handle,
        profileVisibility: 'public',
        now,
      });
    }
    const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
    await client.connect();
    try {
      await client.query(`UPDATE users SET stats_excluded_at = now() WHERE id = 'lx_test'`);
      await client.query(
        `INSERT INTO user_ratings (user_id, variant, time_class, elo_rating, rating_deviation, volatility, games_played, last_rated_at)
         VALUES
          ('lx_real','jieqi','bullet',1500,200,0.06,1,now()),
          ('lx_test','jieqi','bullet',1900,60,0.06,40,now())`,
      );
    } finally {
      await client.end();
    }

    const board = await getLeaderboard({ variant: 'jieqi', timeClass: 'bullet', limit: 100 });
    assert.deepEqual(
      board.map((entry) => entry.handle),
      ['lx-real'],
    );
    const summary = await getLeaderboardSummary({ timeClass: 'bullet' });
    assert.deepEqual(
      summary.find((ladder) => ladder.variant === 'jieqi')?.leaderboard.map((e) => e.handle),
      ['lx-real'],
    );
  });

  test('leaderboard summary groups top-N per variant and hides private profiles', async () => {
    const now = new Date();
    const mk = (id: string, handle: string, visibility?: 'public' | 'private') =>
      createUser({
        id,
        email: `${id}@sum.com`,
        emailVerifiedAt: now,
        handle,
        displayName: handle,
        ...(visibility ? { profileVisibility: visibility } : {}),
        now,
      });
    await mk('sum_a', 'sum-alpha', 'public');
    await mk('sum_b', 'sum-beta', 'public');
    await mk('sum_c', 'sum-gamma', 'public');
    await mk('sum_p', 'sum-private', 'private');

    const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
    await client.connect();
    try {
      // Jungle: three settled players + a private one that must not appear.
      // Jungle flip: one player, proving grouping keeps ladders separate.
      await client.query(
        `INSERT INTO user_ratings (user_id, variant, time_class, elo_rating, rating_deviation, volatility, games_played, last_rated_at)
         VALUES
          ('sum_a','jungle','blitz',1700,60,0.06,20,now()),
          ('sum_b','jungle','blitz',1600,60,0.06,20,now()),
          ('sum_c','jungle','blitz',1500,60,0.06,20,now()),
          ('sum_p','jungle','blitz',1900,60,0.06,20,now()),
          ('sum_a','jungle_flip','blitz',1400,60,0.06,10,now())`,
      );
    } finally {
      await client.end();
    }

    // limitPerVariant=2 cuts the jungle ladder after two visible rows.
    const summary = await getLeaderboardSummary({ timeClass: 'blitz', limitPerVariant: 2 });
    const jungle = summary.find((ladder) => ladder.variant === 'jungle');
    assert.ok(jungle, 'jungle ladder present');
    assert.deepEqual(
      jungle.leaderboard.map((entry) => entry.handle),
      ['sum-alpha', 'sum-beta'],
      'top-2 visible players in conservative-rating order; private profile excluded',
    );
    assert.equal(jungle.leaderboard[0]!.rank, 1);
    assert.equal(jungle.leaderboard[1]!.rank, 2);

    const flip = summary.find((ladder) => ladder.variant === 'jungle_flip');
    assert.ok(flip, 'jungle_flip ladder present');
    assert.deepEqual(
      flip.leaderboard.map((entry) => entry.handle),
      ['sum-alpha'],
      'ladders group independently per variant',
    );
  });

  test('getBestRatings picks each user best blitz pool', async () => {
    const now = new Date();
    await createUser({
      id: 'best_a',
      email: 'best_a@e.com',
      emailVerifiedAt: now,
      handle: 'best-alpha',
      displayName: 'best-alpha',
      now,
    });

    const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
    await client.connect();
    try {
      // Two pools: jungle (higher elo, provisional RD) must win over fog.
      // A rapid row with an even higher elo must be ignored (wrong time class).
      await client.query(
        `INSERT INTO user_ratings (user_id, variant, time_class, elo_rating, rating_deviation, volatility, games_played)
         VALUES
          ('best_a','fog','blitz',1500,60,0.06,10),
          ('best_a','jungle','blitz',1650,300,0.06,2),
          ('best_a','fog','rapid',1900,60,0.06,10)`,
      );
    } finally {
      await client.end();
    }

    const best = await getBestRatings(['best_a', 'best_missing'], 'blitz');
    assert.equal(best.size, 1, 'unknown ids produce no entries');
    const entry = best.get('best_a');
    assert.ok(entry);
    assert.equal(entry.variant, 'jungle');
    assert.equal(entry.eloRating, 1650);
    assert.equal(entry.provisional, true, 'high RD marks the figure provisional');
  });

  test('getMostActivePlayers counts completed games and hides private profiles', async () => {
    const now = new Date();
    const mk = (id: string, handle: string, visibility: 'public' | 'private') =>
      createUser({
        id,
        email: `${id}@act.com`,
        emailVerifiedAt: now,
        handle,
        displayName: handle,
        profileVisibility: visibility,
        now,
      });
    await mk('act_a', 'act-alpha', 'public');
    await mk('act_b', 'act-beta', 'public');
    await mk('act_p', 'act-private', 'private');

    const endGame = (roomId: string, whiteId: string, blackId: string | null) =>
      recordGameEnd(roomId, {
        variant: 'jungle',
        mode: 'pvp',
        result: 'white-wins',
        termination: 'resignation',
        plyCount: 10,
        startedAt: now,
        endedAt: now,
        whiteClient: 'browser',
        blackClient: 'browser',
        whiteName: null,
        blackName: null,
        corpusId: null,
        participants: [
          {
            color: 'white',
            displayName: 'W',
            subjectType: 'user',
            subjectId: whiteId,
            visibility: 'public',
          },
          blackId
            ? {
                color: 'black',
                displayName: 'B',
                subjectType: 'user',
                subjectId: blackId,
                visibility: 'public',
              }
            : {
                color: 'black',
                displayName: 'Guest',
                subjectType: 'guest',
                subjectId: null,
                visibility: 'public',
              },
        ],
        visibility: 'public',
      });

    // act_a: 2 games; act_b: 1 game; act_p: 1 game but private profile.
    await endGame('act-game-1', 'act_a', 'act_b');
    await endGame('act-game-2', 'act_a', null);
    await endGame('act-game-3', 'act_p', null);

    // Wide limit: this suite shares one database, so other tests' users are
    // also on the board; assert on our fixtures, not absolute positions.
    const active = await getMostActivePlayers(50);
    const handles = active.map((entry) => entry.handle);
    assert.ok(!handles.includes('act-private'), 'private profile excluded');
    const alpha = active.find((entry) => entry.handle === 'act-alpha');
    const beta = active.find((entry) => entry.handle === 'act-beta');
    assert.ok(alpha && beta);
    assert.equal(alpha.gamesPlayed, 2);
    assert.equal(beta.gamesPlayed, 1);
    assert.ok(alpha.rank < beta.rank, 'more games ranks higher');
  });

  test('getMostActivePlayers leaves out stats-excluded accounts', async () => {
    const now = new Date();
    for (const [id, handle] of [
      ['actx_op', 'actx-operator'],
      ['actx_real', 'actx-real'],
    ] as const) {
      await createUser({
        id,
        email: `${id}@actx.com`,
        emailVerifiedAt: now,
        handle,
        displayName: handle,
        profileVisibility: 'public',
        now,
      });
    }
    for (let i = 0; i < 3; i += 1) {
      await recordGameEnd(`actx-game-${i}`, {
        variant: 'jungle',
        mode: 'pvp',
        result: 'white-wins',
        termination: 'resignation',
        plyCount: 10,
        startedAt: now,
        endedAt: now,
        whiteClient: 'browser',
        blackClient: 'browser',
        whiteName: null,
        blackName: null,
        corpusId: null,
        participants: [
          {
            color: 'white',
            displayName: 'Op',
            subjectType: 'user',
            subjectId: 'actx_op',
            visibility: 'public',
          },
          {
            color: 'black',
            displayName: 'Real',
            subjectType: 'user',
            subjectId: 'actx_real',
            visibility: 'public',
          },
        ],
        visibility: 'public',
      });
    }
    const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
    await client.connect();
    try {
      await client.query(`UPDATE users SET stats_excluded_at = now() WHERE id = 'actx_op'`);
    } finally {
      await client.end();
    }

    const active = await getMostActivePlayers(50);
    const handles = active.map((entry) => entry.handle);
    assert.ok(!handles.includes('actx-operator'), 'stats-excluded account left off');
    const real = active.find((entry) => entry.handle === 'actx-real');
    assert.ok(real, 'its opponent stays on the board');
    assert.equal(
      real.gamesPlayed,
      3,
      'games against an excluded account still count for the opponent',
    );
  });

  test('getUserProfileByHandle lists completed account-attributed games', async () => {
    const now = new Date('2026-05-08T10:00:00.000Z');
    await createUser({
      id: 'user_profile',
      email: 'profile@example.com',
      emailVerifiedAt: now,
      handle: 'profile-player',
      displayName: 'Profile Player',
      profileVisibility: 'public',
      now,
    });
    await recordGameEnd('profile-game', {
      variant: 'dark-chess',
      mode: 'pvp',
      result: 'white-wins',
      termination: 'king-captured',
      plyCount: 9,
      startedAt: now,
      endedAt: new Date(now.getTime() + 60_000),
      whiteClient: 'profile-browser',
      blackClient: 'guest-browser',
      whiteName: null,
      blackName: null,
      corpusId: null,
      participants: [
        {
          color: 'white',
          displayName: 'Profile Player',
          subjectType: 'user',
          subjectId: 'user_profile',
          visibility: 'public',
        },
        {
          color: 'black',
          displayName: 'Guest',
          subjectType: 'guest',
          subjectId: null,
          visibility: 'public',
        },
      ],
    });
    await recordGameEnd('profile-dxq-game', {
      variant: 'dark-xiangqi',
      mode: 'pve',
      result: 'red-wins',
      termination: 'resignation',
      plyCount: 12,
      startedAt: now,
      endedAt: new Date(now.getTime() + 120_000),
      whiteClient: null,
      blackClient: null,
      whiteName: null,
      blackName: null,
      corpusId: null,
      rated: false,
      visibility: 'public',
      initialMs: 180_000,
      incrementMs: 2_000,
      participants: [
        {
          color: 'red',
          displayName: 'Profile Player',
          subjectType: 'user',
          subjectId: 'user_profile',
          visibility: 'public',
        },
        {
          color: 'black',
          displayName: 'Misty DXQ 1.2',
          subjectType: 'engine-version',
          subjectId: 'python-fdx-v1.2',
          visibility: 'public',
        },
      ],
    });

    const profile = await getUserProfileByHandle('profile-player', null);
    assert.equal(profile?.user.handle, 'profile-player');
    assert.equal(profile?.games.length, 2);
    assert.equal(profile?.gamesTotal, 2);
    assert.equal(profile?.games[0]?.roomId, 'profile-dxq-game');
    assert.equal(profile?.games[0]?.playerColor, 'red');
    assert.equal(profile?.games[0]?.participants[0]?.subjectType, 'user');
    const dxqRating = profile?.ratings.find((rating) => rating.variant === 'dark_xiangqi');
    assert.equal(dxqRating?.timeClass, 'blitz');
    assert.equal(dxqRating?.eloRating, null);
    assert.equal(dxqRating?.ratedGamesPlayed, 0);
    assert.equal(dxqRating?.totalGamesPlayed, 1);
    const fogRating = profile?.ratings.find((rating) => rating.variant === 'fog');
    assert.equal(fogRating?.timeClass, 'blitz');
    assert.equal(fogRating?.eloRating, null);
    assert.equal(fogRating?.ratedGamesPlayed, 0);
    assert.equal(fogRating?.totalGamesPlayed, 1);
  });

  test('getUserRatingHistory returns visible rated blitz points for one bucket', async () => {
    const now = new Date('2026-05-08T10:30:00.000Z');
    await createUser({
      id: 'user_history_player',
      email: 'history-player@example.com',
      emailVerifiedAt: now,
      handle: 'history-player',
      displayName: 'History Player',
      profileVisibility: 'public',
      now,
    });
    await createUser({
      id: 'user_history_opponent',
      email: 'history-opponent@example.com',
      emailVerifiedAt: now,
      handle: 'history-opponent',
      displayName: 'History Opponent',
      profileVisibility: 'public',
      now,
    });

    for (const [roomId, endedAt, visibility] of [
      ['history-public', new Date(now.getTime() + 60_000), 'public'],
      ['history-private', new Date(now.getTime() + 120_000), 'private'],
    ] as const) {
      await recordGameEnd(roomId, {
        variant: 'dark-chess',
        mode: 'pvp',
        rated: true,
        result: 'white-wins',
        termination: 'king-captured',
        plyCount: 30,
        startedAt: now,
        endedAt,
        initialMs: 180_000,
        incrementMs: 2_000,
        whiteClient: 'browser',
        blackClient: 'browser',
        whiteName: 'History Player',
        blackName: 'History Opponent',
        corpusId: null,
        visibility,
        participants: [
          {
            color: 'white',
            displayName: 'History Player',
            subjectType: 'user',
            subjectId: 'user_history_player',
            visibility,
          },
          {
            color: 'black',
            displayName: 'History Opponent',
            subjectType: 'user',
            subjectId: 'user_history_opponent',
            visibility,
          },
        ],
      });
    }

    await recordGameEnd('history-bullet-ignored', {
      variant: 'dark-chess',
      mode: 'pvp',
      rated: true,
      result: 'white-wins',
      termination: 'king-captured',
      plyCount: 18,
      startedAt: now,
      endedAt: new Date(now.getTime() + 180_000),
      initialMs: 60_000,
      incrementMs: 1_000,
      whiteClient: 'browser',
      blackClient: 'browser',
      whiteName: 'History Player',
      blackName: 'History Opponent',
      corpusId: null,
      visibility: 'public',
      participants: [
        {
          color: 'white',
          displayName: 'History Player',
          subjectType: 'user',
          subjectId: 'user_history_player',
          visibility: 'public',
        },
        {
          color: 'black',
          displayName: 'History Opponent',
          subjectType: 'user',
          subjectId: 'user_history_opponent',
          visibility: 'public',
        },
      ],
    });

    const publicHistory = await getUserRatingHistory('history-player', null, 'fog');
    assert.equal(publicHistory?.timeClass, 'blitz');
    assert.equal(publicHistory?.points.length, 1);
    assert.equal(publicHistory?.points[0]?.roomId, 'history-public');
    assert.equal(publicHistory?.points[0]?.ratingBefore, 1500);
    assert.ok((publicHistory?.points[0]?.ratingAfter ?? 0) > 1500);

    const ownerHistory = await getUserRatingHistory('history-player', 'user_history_player', 'fog');
    assert.deepEqual(
      ownerHistory?.points.map((point) => point.roomId),
      ['history-public', 'history-private'],
      'owner sees private history points, but bullet stays outside the public bucket',
    );

    const emptyBucket = await getUserRatingHistory('history-player', null, 'dark_xiangqi');
    assert.deepEqual(emptyBucket?.points, []);
    assert.equal(await getUserRatingHistory('missing-history-player', null, 'fog'), null);
  });

  test('getUserProfileByHandle counts launched variant activity buckets', async () => {
    const now = new Date('2026-05-08T12:00:00.000Z');
    await createUser({
      id: 'user_variant_profile',
      email: 'variant-profile@example.com',
      emailVerifiedAt: now,
      handle: 'variant-profile',
      displayName: 'Variant Profile',
      profileVisibility: 'public',
      now,
    });

    const variants: Array<{
      roomId: string;
      variant: string;
      bucket: RatingVariant;
      firstColor: 'white' | 'black' | 'red';
      secondColor: 'white' | 'black' | 'red';
      result: 'white-wins' | 'black-wins' | 'red-wins' | 'draw';
    }> = [
      {
        roomId: 'profile-dark-xiangqi',
        variant: 'dark-xiangqi',
        bucket: 'dark_xiangqi',
        firstColor: 'red',
        secondColor: 'black',
        result: 'red-wins',
      },
      {
        roomId: 'profile-jieqi',
        variant: 'jieqi',
        bucket: 'jieqi',
        firstColor: 'red',
        secondColor: 'black',
        result: 'black-wins',
      },
      {
        roomId: 'profile-banqi',
        variant: 'banqi',
        bucket: 'banqi',
        firstColor: 'red',
        secondColor: 'black',
        result: 'red-wins',
      },
    ];

    for (let i = 0; i < variants.length; i++) {
      const entry = variants[i]!;
      await recordGameEnd(entry.roomId, {
        variant: entry.variant,
        mode: 'pvp',
        result: entry.result,
        termination: 'resignation',
        plyCount: 12 + i,
        startedAt: now,
        endedAt: new Date(now.getTime() + (i + 1) * 60_000),
        whiteClient: null,
        blackClient: null,
        whiteName: null,
        blackName: null,
        corpusId: null,
        rated: false,
        visibility: 'public',
        initialMs: 180_000,
        incrementMs: 2_000,
        participants: [
          {
            color: entry.firstColor,
            displayName: 'Variant Profile',
            subjectType: 'user',
            subjectId: 'user_variant_profile',
            visibility: 'public',
          },
          {
            color: entry.secondColor,
            displayName: 'Guest',
            subjectType: 'guest',
            subjectId: null,
            visibility: 'public',
          },
        ],
      });
    }

    const profile = await getUserProfileByHandle('variant-profile', null);
    assert.equal(profile?.gamesTotal, variants.length);
    const profileRatings: readonly ProfileBucketRating[] = profile?.ratings ?? [];
    for (const entry of variants) {
      const rating = profileRatings.find((candidate) => candidate.variant === entry.bucket);
      assert.equal(rating?.timeClass, 'blitz', entry.variant);
      assert.equal(rating?.eloRating, null, entry.variant);
      assert.equal(rating?.ratedGamesPlayed, 0, entry.variant);
      assert.equal(rating?.totalGamesPlayed, 1, entry.variant);
    }
  });

  test('getUserGamesPage scopes history to a rating pool, legacy variant strings included', async () => {
    const now = new Date('2026-05-10T10:00:00.000Z');
    await createUser({
      id: 'user_pool',
      email: 'pool@example.com',
      emailVerifiedAt: now,
      handle: 'pool-player',
      displayName: 'Pool Player',
      profileVisibility: 'public',
      now,
    });
    const play = async (roomId: string, variant: string, minutes: number) => {
      await recordGameEnd(roomId, {
        variant,
        mode: 'pvp',
        result: 'white-wins',
        termination: 'king-captured',
        plyCount: 9,
        startedAt: now,
        endedAt: new Date(now.getTime() + minutes * 60_000),
        whiteClient: 'pool-browser',
        blackClient: 'guest-browser',
        whiteName: null,
        blackName: null,
        corpusId: null,
        participants: [
          {
            color: 'white',
            displayName: 'Pool Player',
            subjectType: 'user',
            subjectId: 'user_pool',
            visibility: 'public',
          },
          {
            color: 'black',
            displayName: 'Guest',
            subjectType: 'guest',
            subjectId: null,
            visibility: 'public',
          },
        ],
      });
    };

    await play('pool-xq-1', 'xiangqi', 1);
    await play('pool-jq-1', 'jieqi', 2);
    await play('pool-xq-2', 'xiangqi', 3);
    // Pre-rename string for the fog pool. A filter built from the spec id
    // alone would drop this row while the rating rail still counted it.
    await play('pool-legacy-1', 'fog', 4);

    const all = await getUserGamesPage('pool-player', null, 0, 20);
    assert.equal(all?.total, 4);

    const xiangqi = await getUserGamesPage('pool-player', null, 0, 20, {
      ratingVariant: 'xiangqi',
    });
    assert.equal(xiangqi?.total, 2);
    assert.deepEqual(
      xiangqi?.games.map((game) => game.roomId),
      ['pool-xq-2', 'pool-xq-1'],
    );

    const jieqi = await getUserGamesPage('pool-player', null, 0, 20, { ratingVariant: 'jieqi' });
    assert.equal(jieqi?.total, 1);
    assert.equal(jieqi?.games[0]?.roomId, 'pool-jq-1');

    // The legacy row answers to its pool, not to its literal variant string.
    const fog = await getUserGamesPage('pool-player', null, 0, 20, { ratingVariant: 'fog' });
    assert.equal(fog?.total, 1);
    assert.equal(fog?.games[0]?.roomId, 'pool-legacy-1');

    // total is the FILTERED total, so "Load more" stops at the right place.
    const firstPage = await getUserGamesPage('pool-player', null, 0, 1, {
      ratingVariant: 'xiangqi',
    });
    assert.equal(firstPage?.total, 2);
    assert.equal(firstPage?.games.length, 1);
    assert.equal(firstPage?.games[0]?.roomId, 'pool-xq-2');

    // A pool the player has never touched is empty, not unfiltered.
    const banqi = await getUserGamesPage('pool-player', null, 0, 20, { ratingVariant: 'banqi' });
    assert.equal(banqi?.total, 0);
    assert.deepEqual(banqi?.games, []);
  });

  test('getUserGamesPage paginates a user games newest-first with a stable total', async () => {
    const now = new Date('2026-05-09T10:00:00.000Z');
    await createUser({
      id: 'user_pager',
      email: 'pager@example.com',
      emailVerifiedAt: now,
      handle: 'pager-player',
      displayName: 'Pager Player',
      profileVisibility: 'public',
      now,
    });
    for (let i = 0; i < 3; i++) {
      await recordGameEnd(`pager-game-${i}`, {
        variant: 'dark-chess',
        mode: 'pvp',
        result: 'white-wins',
        termination: 'king-captured',
        plyCount: 9,
        startedAt: now,
        endedAt: new Date(now.getTime() + (i + 1) * 60_000),
        whiteClient: 'pager-browser',
        blackClient: 'guest-browser',
        whiteName: null,
        blackName: null,
        corpusId: null,
        participants: [
          {
            color: 'white',
            displayName: 'Pager Player',
            subjectType: 'user',
            subjectId: 'user_pager',
            visibility: 'public',
          },
          {
            color: 'black',
            displayName: 'Guest',
            subjectType: 'guest',
            subjectId: null,
            visibility: 'public',
          },
        ],
      });
    }

    // total reflects all matches regardless of the page window; rows are
    // newest-first (pager-game-2 has the latest endedAt).
    const page1 = await getUserGamesPage('pager-player', null, 0, 2);
    assert.equal(page1?.total, 3);
    assert.equal(page1?.games.length, 2);
    assert.equal(page1?.games[0]?.roomId, 'pager-game-2');
    assert.equal(page1?.games[1]?.roomId, 'pager-game-1');

    const page2 = await getUserGamesPage('pager-player', null, 2, 2);
    assert.equal(page2?.total, 3);
    assert.equal(page2?.games.length, 1);
    assert.equal(page2?.games[0]?.roomId, 'pager-game-0');

    assert.equal(await getUserGamesPage('no-such-handle', null, 0, 2), null);
  });
});
