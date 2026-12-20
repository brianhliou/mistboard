import { resetAccountPuzzleRuns } from './account-puzzle-reset.js';
import { createUser } from './persistence.js';
import { getPool } from './persistence-db.js';
import { getUserProfileByHandle } from './persistence-profiles.js';
import { recordPuzzleAttempt } from './persistence-puzzle-ratings.js';
import { assert, definePersistenceTests, test } from './persistence-test-support.js';
import { newPlayerPuzzleRating, seedPuzzleRating } from './puzzle-rating.js';
import { getPuzzleStore } from './puzzle-store.js';
import { bestPuzzleStorm } from './puzzle-storm.js';
import { bestPuzzleStreak } from './puzzle-streak.js';

definePersistenceTests('account puzzle reset (#1457)', () => {
  const now = new Date();
  const mkUser = (id: string) =>
    createUser({
      id,
      email: `${id}@example.com`,
      emailVerifiedAt: now,
      handle: id,
      displayName: id,
      now,
    });
  const table = async (name: string, order: string) =>
    (await getPool().query(`SELECT * FROM ${name} ORDER BY ${order}`)).rows;
  const userRating = async (userId: string) => {
    const { rows } = await getPool().query(
      `SELECT variant, rating, rating_deviation, volatility, attempts, solved
       FROM user_puzzle_ratings WHERE user_id = $1 ORDER BY variant`,
      [userId],
    );
    return rows.map((r) => ({
      variant: r.variant as string,
      rating: Number(r.rating),
      rd: Number(r.rating_deviation),
      volatility: Number(r.volatility),
      attempts: Number(r.attempts),
      solved: Number(r.solved),
    }));
  };

  const SINCE = new Date('2026-12-12T12:00:00Z');

  async function fixture() {
    const store = await getPuzzleStore();
    const variant = store.puzzles[0]!.variant;
    const puzzles = store.puzzles.filter((p) => p.variant === variant).slice(0, 10);
    assert.equal(puzzles.length, 10, 'need ten seed puzzles of one variant');
    for (const id of ['rp-bot', 'rp-fresh', 'rp-other']) await mkUser(id);

    const attempt = async (
      userId: string,
      puzzle: (typeof puzzles)[number],
      solved: boolean,
      at: string,
    ) => {
      await recordPuzzleAttempt({
        userId,
        puzzleId: puzzle.id,
        variant,
        solved,
        rated: true,
        seedRating: seedPuzzleRating(puzzle.solution.length, store.difficultyById.get(puzzle.id)),
      });
      await getPool().query(
        'UPDATE puzzle_attempts SET created_at = $3 WHERE user_id = $1 AND puzzle_id = $2',
        [userId, puzzle.id, new Date(at)],
      );
    };

    // Before the cut-off: the bot plays puzzles 0-2, nobody touches them again,
    // so the replay meets the same puzzle ratings the live update did.
    await attempt('rp-bot', puzzles[0]!, true, '2026-12-10T10:00:00Z');
    await attempt('rp-bot', puzzles[1]!, false, '2026-12-10T10:05:00Z');
    await attempt('rp-bot', puzzles[2]!, true, '2026-12-11T09:00:00Z');
    const atCutoff = (await userRating('rp-bot'))[0]!;
    // From the cut-off: the bot solves a run of puzzles; another account and a
    // fresh account (nothing before the cut-off) play too.
    for (let i = 3; i < 9; i++) {
      await attempt('rp-bot', puzzles[i]!, true, `2026-12-1${i < 6 ? 3 : 5}T0${i}:00:00Z`);
    }
    await attempt('rp-fresh', puzzles[3]!, true, '2026-12-14T08:00:00Z');
    await attempt('rp-fresh', puzzles[9]!, true, '2026-12-14T08:01:00Z');
    await attempt('rp-other', puzzles[4]!, false, '2026-12-14T09:00:00Z');

    const storm = async (
      id: string,
      userId: string,
      day: string,
      createdAt: string,
      state: object,
    ) => {
      await getPool().query(
        `INSERT INTO puzzle_storm_runs (id, user_id, day, state, created_at)
         VALUES ($1, $2, $3::date, $4::jsonb, $5)`,
        [id, userId, day, JSON.stringify(state), new Date(createdAt)],
      );
    };
    const stormBest = (userId: string, day: string, score: number) =>
      getPool().query('INSERT INTO puzzle_storm_bests (user_id, day, score) VALUES ($1, $2, $3)', [
        userId,
        day,
        score,
      ]);
    const streak = (id: string, userId: string, createdAt: string, state: object) =>
      getPool().query(
        `INSERT INTO puzzle_streak_runs (id, user_id, state, created_at)
         VALUES ($1, $2, $3::jsonb, $4)`,
        [id, userId, JSON.stringify(state), new Date(createdAt)],
      );
    const run = (score: number, extra: object = {}) => ({
      ids: [],
      score,
      finished: true,
      moves: [],
      results: [{ id: 'x', outcome: 'solved' }],
      ...extra,
    });
    const u = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

    // Storm: a pre-cut-off day kept, a cut-off day falling back to its earlier
    // run, a later day removed. One run predates pacedScore, one has it.
    await storm(u(1), 'rp-bot', '2026-12-10', '2026-12-10T08:00:00Z', run(40));
    await stormBest('rp-bot', '2026-12-10', 40);
    await storm(u(2), 'rp-bot', '2026-12-12', '2026-12-12T06:00:00Z', run(25));
    await storm(u(3), 'rp-bot', '2026-12-12', '2026-12-12T13:00:00Z', run(1000));
    await stormBest('rp-bot', '2026-12-12', 1000);
    await storm(
      u(4),
      'rp-bot',
      '2026-12-15',
      '2026-12-15T10:00:00Z',
      run(1000, { servedAt: 1, pacedScore: 1000 }),
    );
    await stormBest('rp-bot', '2026-12-15', 1000);
    await storm(u(5), 'rp-other', '2026-12-15', '2026-12-15T11:00:00Z', run(50));
    await stormBest('rp-other', '2026-12-15', 50);
    // Streak: a pre-cut-off best kept, a 1000 voided, an empty run left alone.
    await streak(u(11), 'rp-bot', '2026-12-09T08:00:00Z', run(20));
    await streak(
      u(12),
      'rp-bot',
      '2026-12-16T08:00:00Z',
      run(1000, { servedAt: 1, pacedScore: 1000, finished: false }),
    );
    await streak(u(13), 'rp-bot', '2026-12-16T09:00:00Z', run(0));
    await streak(u(14), 'rp-other', '2026-12-16T10:00:00Z', run(60));
    return { variant, atCutoff };
  }

  const readers = async (userId: string, handle: string) => {
    const profile = await getUserProfileByHandle(handle, null);
    assert.ok(profile, 'profile');
    return {
      storm: (await bestPuzzleStorm(userId, '2026-12-15')).best,
      stormDay12: (await bestPuzzleStorm(userId, '2026-12-12')).dailyBest,
      streak: await bestPuzzleStreak(userId),
      profileStorm: profile.puzzleModes.storm.best,
      profileStreak: profile.puzzleModes.streak.best,
      profileRating: profile.puzzleRatings[0]?.rating,
    };
  };

  test('dry run reports before and after and writes nothing', async () => {
    const { atCutoff } = await fixture();
    const tables = [
      ['user_puzzle_ratings', 'user_id, variant'],
      ['puzzle_attempts', 'user_id, puzzle_id'],
      ['puzzle_ratings', 'puzzle_id'],
      ['puzzle_storm_runs', 'id'],
      ['puzzle_storm_bests', 'user_id, day'],
      ['puzzle_streak_runs', 'id'],
    ] as const;
    const before = await Promise.all(tables.map(([t, o]) => table(t, o)));

    const report = await resetAccountPuzzleRuns({ user: '@rp-bot', since: SINCE });
    assert.equal(report.applied, false);
    assert.equal(report.userId, 'rp-bot');
    assert.equal(report.ratings.length, 1);
    assert.equal(report.ratings[0]!.source, 'attempt-history');
    assert.equal(report.ratings[0]!.ratedBefore, 3);
    assert.equal(report.ratings[0]!.ratedSince, 6);
    assert.equal(report.ratings[0]!.after.rating, Math.round(atCutoff.rating));
    assert.equal(report.storm.bestBefore, 1000);
    assert.equal(report.storm.bestAfter, 40);
    assert.deepEqual(report.storm.days, [
      { day: '2026-12-12', before: 1000, after: 25 },
      { day: '2026-12-15', before: 1000, after: null },
    ]);
    assert.deepEqual(
      report.storm.runs.map((r) => [r.runId.slice(-2), r.bestScore, r.pacedScoreBefore]),
      [
        ['03', 1000, null],
        ['04', 1000, 1000],
      ],
    );
    assert.equal(report.streak.bestBefore, 1000);
    assert.equal(report.streak.bestAfter, 20);
    assert.deepEqual(
      report.streak.runs.map((r) => [r.runId.slice(-2), r.finishedBefore]),
      [['12', false]],
    );

    const after = await Promise.all(tables.map(([t, o]) => table(t, o)));
    assert.deepEqual(after, before, 'a dry run writes nothing');
  });

  test('apply restores the cut-off rating and takes post-cut-off bests off every reader', async () => {
    const { variant, atCutoff } = await fixture();
    const attemptsBefore = await table('puzzle_attempts', 'user_id, puzzle_id');
    const puzzleRatingsBefore = await table('puzzle_ratings', 'puzzle_id');
    const otherBefore = await userRating('rp-other');
    const botBefore = (await userRating('rp-bot'))[0]!;
    const otherRunsBefore = (
      await getPool().query(
        `SELECT 'storm' AS t, id, state FROM puzzle_storm_runs WHERE user_id = 'rp-other'
         UNION ALL SELECT 'streak', id, state FROM puzzle_streak_runs WHERE user_id = 'rp-other'
         ORDER BY id`,
      )
    ).rows;
    const otherReadBefore = await readers('rp-other', 'rp-other');

    const readBefore = await readers('rp-bot', 'rp-bot');
    assert.equal(readBefore.storm, 1000);
    assert.equal(readBefore.streak, 1000);
    assert.equal(readBefore.profileStorm, 1000);
    assert.equal(readBefore.profileStreak, 1000);
    assert.ok(botBefore.rating > atCutoff.rating, 'the run raised the rating');

    const report = await resetAccountPuzzleRuns({ user: 'rp-bot', since: SINCE, apply: true });
    assert.equal(report.applied, true);

    // Rating: the value at the cut-off (attempt rows store it rounded), with
    // the deviation and volatility the live update had then.
    const bot = (await userRating('rp-bot'))[0]!;
    assert.equal(bot.variant, variant);
    assert.ok(Math.abs(bot.rating - atCutoff.rating) <= 0.5, `rating ${bot.rating}`);
    assert.ok(Math.abs(bot.rd - atCutoff.rd) < 1, `rd ${bot.rd} vs ${atCutoff.rd}`);
    assert.ok(Math.abs(bot.volatility - atCutoff.volatility) < 1e-4, 'volatility');
    assert.equal(bot.attempts, botBefore.attempts, 'attempt count kept');
    assert.equal(bot.solved, botBefore.solved, 'solved count kept');

    const read = await readers('rp-bot', 'rp-bot');
    assert.deepEqual(read, {
      storm: 40,
      stormDay12: 25,
      streak: 20,
      profileStorm: 40,
      profileStreak: 20,
      profileRating: Math.round(bot.rating),
    });

    // Runs stay, marked; the pre-cut-off ones are as they were.
    const { rows: runs } = await getPool().query(
      `SELECT id, state FROM puzzle_storm_runs WHERE user_id = 'rp-bot'
       UNION ALL SELECT id, state FROM puzzle_streak_runs WHERE user_id = 'rp-bot' ORDER BY id`,
    );
    assert.equal(runs.length, 7, 'no run deleted');
    const byTail = new Map(runs.map((r) => [String(r.id).slice(-2), r.state]));
    for (const tail of ['03', '04', '12']) {
      const state = byTail.get(tail);
      assert.equal(state.pacedScore, 0, `${tail} pacedScore`);
      assert.equal(state.finished, true, `${tail} finished`);
      assert.equal(state.bestVoided.bestScore, 1000, `${tail} note`);
      assert.equal(state.score, 1000, `${tail} score kept`);
    }
    for (const tail of ['01', '02', '11', '13']) {
      assert.equal(byTail.get(tail).bestVoided, undefined, `${tail} untouched`);
    }

    // Fresh account (rated only after the cut-off) is not this run's target.
    const fresh = (await userRating('rp-fresh'))[0]!;
    assert.ok(fresh.rating !== newPlayerPuzzleRating().rating, 'other accounts keep their rating');
    assert.deepEqual(await userRating('rp-other'), otherBefore);
    assert.deepEqual(await readers('rp-other', 'rp-other'), otherReadBefore);
    assert.deepEqual(
      (
        await getPool().query(
          `SELECT 'storm' AS t, id, state FROM puzzle_storm_runs WHERE user_id = 'rp-other'
           UNION ALL SELECT 'streak', id, state FROM puzzle_streak_runs WHERE user_id = 'rp-other'
           ORDER BY id`,
        )
      ).rows,
      otherRunsBefore,
    );
    assert.deepEqual(await table('puzzle_attempts', 'user_id, puzzle_id'), attemptsBefore);
    assert.deepEqual(await table('puzzle_ratings', 'puzzle_id'), puzzleRatingsBefore);

    // A second run finds nothing left to take off.
    const again = await resetAccountPuzzleRuns({ user: 'rp-bot', since: SINCE });
    assert.equal(again.storm.runs.length, 0);
    assert.equal(again.streak.runs.length, 0);
    assert.equal(again.storm.days.length, 0);
    assert.equal(again.storm.bestBefore, 40);
    assert.equal(again.streak.bestBefore, 20);
  });

  test('an account with no rated attempt before the cut-off goes back to the new-player rating', async () => {
    await fixture();
    const report = await resetAccountPuzzleRuns({
      user: '@rp-fresh',
      since: SINCE,
      apply: true,
    });
    assert.equal(report.ratings[0]!.source, 'new-player');
    assert.deepEqual(report.ratings[0]!.after, newPlayerPuzzleRating());
    const fresh = (await userRating('rp-fresh'))[0]!;
    assert.equal(fresh.rating, newPlayerPuzzleRating().rating);
    assert.equal(fresh.rd, newPlayerPuzzleRating().rd);
    assert.equal(fresh.attempts, 2, 'attempts kept');
  });

  test('an unknown account is refused', async () => {
    await assert.rejects(
      resetAccountPuzzleRuns({ user: '@nobody-here', since: SINCE }),
      /no account matches/,
    );
  });
});
