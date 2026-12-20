import { randomUUID } from 'node:crypto';
import { createUser } from './persistence.js';
import { getPool } from './persistence-db.js';
import { recordPuzzleQualityEvent } from './persistence-puzzle-quality.js';
import {
  getPuzzleRating,
  getUserPuzzleRating,
  listAttemptedPuzzleIds,
  listFailedPuzzleAttempts,
  listPuzzleAttemptHistory,
  RATED_ATTEMPTS_PER_HOUR,
  recordPuzzleAttempt,
} from './persistence-puzzle-ratings.js';
import { assert, definePersistenceTests, test } from './persistence-test-support.js';
import { newPlayerPuzzleRating, seedPuzzleRating } from './puzzle-rating.js';
import { getPuzzleStore } from './puzzle-store.js';

definePersistenceTests('puzzle-ratings', () => {
  const now = new Date();
  const mkUser = (id: string, handle: string) =>
    createUser({
      id,
      email: `${handle}@example.com`,
      emailVerifiedAt: now,
      handle,
      displayName: handle,
      now,
    });

  test('a rated solve raises the user and lowers the puzzle', async () => {
    await mkUser('u1', 'solver');
    const res = await recordPuzzleAttempt({
      userId: 'u1',
      puzzleId: 'p-1',
      variant: 'fortress-xiangqi',
      solved: true,
      rated: true,
      seedRating: seedPuzzleRating(3), // mate-in-2 -> 1600
    });
    assert.ok(res);
    assert.equal(res.firstAttempt, true);
    assert.equal(res.ratingChanged, true);
    assert.ok(res.userRatingDelta > 0);

    const user = await getUserPuzzleRating('u1', 'fortress-xiangqi');
    assert.ok(user);
    assert.ok(user.rating > 1500);
    assert.equal(user.solved, 1);
    assert.equal(user.attempts, 1);

    const puzzle = await getPuzzleRating('p-1');
    assert.ok(puzzle);
    assert.ok(puzzle.rating < 1600);
    assert.equal(puzzle.plays, 1);
    assert.equal(puzzle.solves, 1);
  });

  test('a repeat attempt is idempotent', async () => {
    await mkUser('u2', 'repeater');
    const seed = seedPuzzleRating(1);
    await recordPuzzleAttempt({
      userId: 'u2',
      puzzleId: 'p-2',
      variant: 'mini-xiangqi',
      solved: true,
      rated: true,
      seedRating: seed,
    });
    const firstRating = (await getUserPuzzleRating('u2', 'mini-xiangqi'))?.rating;

    const second = await recordPuzzleAttempt({
      userId: 'u2',
      puzzleId: 'p-2',
      variant: 'mini-xiangqi',
      solved: false,
      rated: true,
      seedRating: seed,
    });
    assert.ok(second);
    assert.equal(second.firstAttempt, false);
    assert.equal(second.ratingChanged, false);
    assert.equal(second.userRatingDelta, 0);

    const after = await getUserPuzzleRating('u2', 'mini-xiangqi');
    assert.equal(after?.rating, firstRating);
    assert.equal(after?.attempts, 1); // repeat did not re-count
  });

  test('an unrated attempt counts as a play but moves no ratings', async () => {
    await mkUser('u3', 'casual');
    const res = await recordPuzzleAttempt({
      userId: 'u3',
      puzzleId: 'p-3',
      variant: 'fortress-xiangqi',
      solved: true,
      rated: false,
      seedRating: seedPuzzleRating(3),
    });
    assert.ok(res);
    assert.equal(res.ratingChanged, false);
    assert.equal(res.userRatingDelta, 0);

    const user = await getUserPuzzleRating('u3', 'fortress-xiangqi');
    assert.equal(user?.rating, 1800); // the new-player start, unchanged
    assert.equal(user?.attempts, 1); // still counted
    assert.equal(user?.solved, 1);

    const puzzle = await getPuzzleRating('p-3');
    assert.equal(puzzle?.rating, 1600); // seed unchanged
    assert.equal(puzzle?.plays, 1);
  });

  test('failing lowers the user and raises the puzzle', async () => {
    await mkUser('u4', 'failer');
    const res = await recordPuzzleAttempt({
      userId: 'u4',
      puzzleId: 'p-4',
      variant: 'mini-xiangqi',
      solved: false,
      rated: true,
      seedRating: seedPuzzleRating(1), // 1300
    });
    assert.ok(res);
    assert.ok(res.userRatingDelta < 0);

    const puzzle = await getPuzzleRating('p-4');
    assert.ok(puzzle);
    assert.ok(puzzle.rating > 1300);
  });

  test('a first rating row starts a new player at 1800, not the 1500 column default', async () => {
    await mkUser('u6', 'newcomer');
    const res = await recordPuzzleAttempt({
      userId: 'u6',
      puzzleId: 'p-6',
      variant: 'xiangqi',
      solved: true,
      rated: true,
      seedRating: seedPuzzleRating(5), // 1900
    });
    assert.ok(res);
    // The delta is measured from the start the row was seeded with.
    assert.equal(res.userRating - res.userRatingDelta, 1800);
    const user = await getUserPuzzleRating('u6', 'xiangqi');
    assert.ok(user);
    assert.ok(user.rating > 1800);
    assert.equal(user.provisional, true);
  });

  test('user puzzle ratings are per variant', async () => {
    await mkUser('u5', 'multi');
    await recordPuzzleAttempt({
      userId: 'u5',
      puzzleId: 'mx-1',
      variant: 'mini-xiangqi',
      solved: true,
      rated: true,
      seedRating: seedPuzzleRating(1),
    });
    const mini = await getUserPuzzleRating('u5', 'mini-xiangqi');
    const fortress = await getUserPuzzleRating('u5', 'fortress-xiangqi');
    assert.ok(mini);
    assert.equal(fortress, null); // untouched variant has no rating yet
  });

  test('history matches stored first outcomes, orders tied timestamps, and isolates accounts', async () => {
    await mkUser('history-owner', 'history-owner');
    await mkUser('history-other', 'history-other');
    const attempt = (puzzleId: string, solved: boolean, rated = true, variant = 'xiangqi') =>
      recordPuzzleAttempt({
        userId: 'history-owner',
        puzzleId,
        variant,
        solved,
        rated,
        seedRating: seedPuzzleRating(3),
      });
    // Insert out of chronological/tie-break order, and include an unrated
    // failure. A retry must not replace the stored first outcome or rating.
    await attempt('history-b', false);
    await attempt('history-a', true);
    await attempt('history-c', false, false);
    await attempt('history-a', false);
    await attempt('history-jungle', true, true, 'jungle');
    await recordPuzzleAttempt({
      userId: 'history-other',
      puzzleId: 'other-private',
      variant: 'xiangqi',
      solved: true,
      rated: true,
      seedRating: seedPuzzleRating(1),
    });
    await getPool().query(
      `UPDATE puzzle_attempts SET created_at = '2026-10-26T12:00:00Z'
       WHERE user_id = $1`,
      ['history-owner'],
    );
    const stored = await getPool().query<{
      puzzle_id: string;
      solved: boolean;
      rated: boolean;
      user_rating_before: number;
      user_rating_after: number;
      created_at: Date;
    }>(
      `SELECT * FROM puzzle_attempts WHERE user_id = $1 AND variant = $2
       ORDER BY created_at, puzzle_id`,
      ['history-owner', 'xiangqi'],
    );
    const first = await listPuzzleAttemptHistory('history-owner', 'xiangqi', 2, 0);
    const last = await listPuzzleAttemptHistory('history-owner', 'xiangqi', 2, 2);
    assert.equal(first.nextOffset, 2);
    assert.equal(last.nextOffset, null);
    assert.deepEqual(
      [...first.attempts, ...last.attempts],
      stored.rows.map((row) => ({
        puzzleId: row.puzzle_id,
        variant: 'xiangqi',
        solved: row.solved,
        rated: row.rated,
        ratingBefore: row.user_rating_before,
        ratingAfter: row.user_rating_after,
        ratingDelta: row.user_rating_after - row.user_rating_before,
        createdAt: row.created_at.toISOString(),
      })),
    );
    assert.deepEqual(
      first.attempts.map((row) => row.puzzleId),
      ['history-a', 'history-b'],
    );
    assert.equal(first.attempts[0]?.solved, true);
    assert.equal(last.attempts[0]?.ratingDelta, 0);
    assert.equal((await getUserPuzzleRating('history-owner', 'xiangqi'))?.attempts, 3);
    const other = await listPuzzleAttemptHistory('history-other', 'xiangqi', 50, 0);
    assert.deepEqual(
      other.attempts.map((row) => row.puzzleId),
      ['other-private'],
    );
    const jungle = await listPuzzleAttemptHistory('history-owner', 'jungle', 50, 0);
    assert.deepEqual(
      jungle.attempts.map((row) => row.puzzleId),
      ['history-jungle'],
    );
  });

  test('newest history cursor survives newer inserts and preserves PostgreSQL timestamp precision', async () => {
    await mkUser('cursor-owner', 'cursor-owner');
    const insert = async (puzzleId: string, createdAt: string) => {
      await getPool().query(
        `INSERT INTO puzzle_attempts (user_id, puzzle_id, variant, solved, rated, created_at)
         VALUES ($1, $2, 'xiangqi', TRUE, FALSE, $3::timestamptz)`,
        ['cursor-owner', puzzleId, createdAt],
      );
    };
    for (const id of ['a', 'c', 'b']) await insert(id, '2026-10-26T12:00:00.000001Z');
    // Same millisecond, different microsecond: a JS Date cursor would skip a-c.
    for (const id of ['d', 'f', 'e']) await insert(id, '2026-10-26T12:00:00.000002Z');
    const first = await listPuzzleAttemptHistory('cursor-owner', 'xiangqi', 2, 0, 'newest');
    assert.deepEqual(
      first.attempts.map((entry) => entry.puzzleId),
      ['f', 'e'],
    );
    assert.equal(typeof first.nextCursor, 'string');
    for (const id of ['new-a', 'new-b', 'new-c']) await insert(id, '2026-10-27T12:00:00Z');
    const collected = [...first.attempts];
    let next = first.nextCursor;
    for (let pageNumber = 0; next && pageNumber < 3; pageNumber++) {
      const [createdAt, puzzleId] = JSON.parse(Buffer.from(next, 'base64url').toString('utf8'));
      const page = await listPuzzleAttemptHistory('cursor-owner', 'xiangqi', 2, 0, 'newest', {
        createdAt,
        puzzleId,
      });
      collected.push(...page.attempts);
      next = page.nextCursor;
    }
    assert.equal(next, null);
    assert.deepEqual(
      collected.map((entry) => entry.puzzleId),
      ['f', 'e', 'd', 'c', 'b', 'a'],
    );
    assert.equal(new Set(collected.map((entry) => entry.puzzleId)).size, collected.length);
  });

  test('a clean later visit repairs a rated or unrated failure without rewriting its first outcome', async () => {
    const puzzle = (await getPuzzleStore()).puzzles.find((puzzle) => puzzle.variant === 'xiangqi')!;
    for (const rated of [true, false]) {
      const userId = `repair-${rated}`;
      await mkUser(userId, userId);
      const input = {
        userId,
        puzzleId: puzzle.id,
        variant: 'xiangqi',
        solved: false,
        rated,
        seedRating: seedPuzzleRating(3),
      };
      const sessionId = randomUUID();
      const visit = {
        puzzleId: input.puzzleId,
        variant: input.variant,
        sessionId,
        player: { userId, deviceId: null },
      };
      await recordPuzzleQualityEvent({ ...visit, event: 'view' });
      const failed = await recordPuzzleAttempt(input);
      assert.equal(failed?.repairedAt, null);
      const original = await getPool().query(
        `SELECT solved, rated, user_rating_before, user_rating_after, created_at
         FROM puzzle_attempts WHERE user_id = $1 AND puzzle_id = $2`,
        [userId, input.puzzleId],
      );
      const userBefore = await getUserPuzzleRating(userId, input.variant);
      const puzzleBefore = await getPuzzleRating(input.puzzleId);
      const unresolved = await listFailedPuzzleAttempts(userId);
      assert.equal(unresolved.length, 1);
      assert.equal(unresolved[0].puzzleId, input.puzzleId);
      assert.equal(unresolved[0].failedAt, original.rows[0].created_at.toISOString());
      assert.equal(unresolved[0].repairedAt, null);

      // Finishing in the failed visit cannot repair it, even without a quality
      // wrong counter. A later visit with a hint or reveal is not clean either.
      await recordPuzzleQualityEvent({ ...visit, event: 'solve' });
      assert.equal(
        (await recordPuzzleAttempt({ ...input, solved: true, qualitySessionId: sessionId }))
          ?.repairedAt,
        null,
      );
      assert.equal((await recordPuzzleAttempt({ ...input, solved: true }))?.repairedAt, null);
      for (const event of ['wrong', 'hint', 'reveal'] as const) {
        const assistedVisit = { ...visit, sessionId: randomUUID() };
        await recordPuzzleQualityEvent({ ...assistedVisit, event });
        await recordPuzzleQualityEvent({ ...assistedVisit, event: 'solve' });
        assert.equal(
          (
            await recordPuzzleAttempt({
              ...input,
              solved: true,
              qualitySessionId: assistedVisit.sessionId,
            })
          )?.repairedAt,
          null,
        );
      }

      const cleanVisit = { ...visit, sessionId: randomUUID() };
      await recordPuzzleQualityEvent({ ...cleanVisit, event: 'solve' });
      const retryInput = { ...input, solved: true, qualitySessionId: cleanVisit.sessionId };
      // Simultaneous solves serialize on the rating locks. Only the first
      // repair time lands, and neither retry re-rates either participant.
      const retries = await Promise.all([
        recordPuzzleAttempt({ ...retryInput, rated: !rated }),
        recordPuzzleAttempt({ ...retryInput, rated: true }),
      ]);
      assert.ok(retries[0]?.repairedAt);
      for (const retry of retries) {
        assert.equal(retry?.firstAttempt, false);
        assert.equal(retry?.ratingChanged, false);
        assert.equal(retry?.userRatingDelta, 0);
        assert.equal(retry?.repairedAt, retries[0].repairedAt);
      }
      assert.deepEqual(await getUserPuzzleRating(userId, input.variant), userBefore);
      assert.deepEqual(await getPuzzleRating(input.puzzleId), puzzleBefore);
      const after = await getPool().query(
        `SELECT solved, rated, user_rating_before, user_rating_after, created_at
         FROM puzzle_attempts WHERE user_id = $1 AND puzzle_id = $2`,
        [userId, input.puzzleId],
      );
      assert.deepEqual(after.rows, original.rows);
      assert.deepEqual(await listFailedPuzzleAttempts(userId), []);
      assert.deepEqual(await listFailedPuzzleAttempts(userId, { repaired: true }), [
        { ...unresolved[0], repairedAt: retries[0].repairedAt },
      ]);
      assert.deepEqual(await listAttemptedPuzzleIds(userId), [input.puzzleId]);

      // A subsequent mistake cannot clear or move the first repair time.
      assert.equal((await recordPuzzleAttempt(input))?.repairedAt, retries[0].repairedAt);
    }
  });

  test('failed queues isolate accounts and variants and exclude original solves', async () => {
    await mkUser('queue-user', 'queue-user');
    await mkUser('other-user', 'other-user');
    const input = {
      userId: 'queue-user',
      variant: 'xiangqi',
      solved: false,
      rated: false,
      seedRating: seedPuzzleRating(1),
    };
    await recordPuzzleAttempt({ ...input, puzzleId: 'xiangqi-fail' });
    await recordPuzzleAttempt({ ...input, puzzleId: 'jungle-fail', variant: 'jungle' });
    await recordPuzzleAttempt({ ...input, puzzleId: 'first-solve', solved: true });
    await recordPuzzleAttempt({ ...input, puzzleId: 'other-fail', userId: 'other-user' });
    assert.deepEqual(
      (await listFailedPuzzleAttempts('queue-user', { variant: 'xiangqi' })).map(
        (failure) => failure.puzzleId,
      ),
      ['xiangqi-fail'],
    );
    assert.deepEqual(
      (await listFailedPuzzleAttempts('other-user')).map((failure) => failure.puzzleId),
      ['other-fail'],
    );
    // Solving an original success again never puts it into the repair history.
    assert.equal(
      (await recordPuzzleAttempt({ ...input, puzzleId: 'first-solve', solved: true }))?.repairedAt,
      null,
    );
    assert.deepEqual(await listFailedPuzzleAttempts('queue-user', { repaired: true }), []);
    assert.deepEqual(await listFailedPuzzleAttempts('queue-user', { variant: 'banqi' }), []);
  });

  // #1457: the pace rules the attempt route turns on. A visit's start is the
  // server's viewed_at, so the tests open a visit and move that time back.
  type Seeded = { id: string; variant: string };
  const openVisit = async (userId: string, puzzle: Seeded, secondsAgo: number): Promise<string> => {
    const sessionId = randomUUID();
    const puzzleId = puzzle.id;
    await recordPuzzleQualityEvent({
      puzzleId,
      sessionId,
      variant: puzzle.variant,
      event: 'view',
      player: { userId, deviceId: null },
    });
    await getPool().query(
      `UPDATE puzzle_quality_sessions
       SET viewed_at = now() - make_interval(secs => $3)
       WHERE puzzle_id = $1 AND session_id = $2::uuid`,
      [puzzleId, sessionId, secondsAgo],
    );
    return sessionId;
  };
  // The cap counts across variants, so the larger tests draw from every
  // seed puzzle (the seed has fewer than a hundred in any one variant).
  const seedPuzzles = async (count: number): Promise<Seeded[]> => {
    const puzzles = (await getPuzzleStore()).puzzles;
    assert.ok(puzzles.length >= count, `need ${count} seed puzzles, have ${puzzles.length}`);
    return puzzles.slice(0, count).map(({ id, variant }) => ({ id, variant }));
  };
  const paced = (userId: string, puzzle: Seeded, solved: boolean, sessionId?: string) =>
    recordPuzzleAttempt({
      userId,
      puzzleId: puzzle.id,
      variant: puzzle.variant,
      solved,
      rated: true,
      seedRating: seedPuzzleRating(3),
      enforcePace: true,
      ...(sessionId ? { qualitySessionId: sessionId } : {}),
    });

  test('a solve under two seconds from opening is recorded but moves no rating (#1457)', async () => {
    const [fast, slow, unseen] = await seedPuzzles(3);
    await mkUser('pace-floor', 'pace-floor');
    const seed = seedPuzzleRating(3);

    const quick = await paced('pace-floor', fast!, true, await openVisit('pace-floor', fast!, 0.5));
    assert.equal(quick?.firstAttempt, true);
    assert.equal(quick?.ratingChanged, false);
    assert.equal(quick?.ratingWithheld, 'too-fast');
    assert.equal(quick?.userRatingDelta, 0);
    const quickRow = await getPool().query(
      `SELECT solved, rated FROM puzzle_attempts WHERE user_id = $1 AND puzzle_id = $2`,
      ['pace-floor', fast!.id],
    );
    assert.deepEqual(quickRow.rows, [{ solved: true, rated: false }]);
    assert.equal((await getPuzzleRating(fast!.id))?.rating, seed.rating);
    const untouched = await getUserPuzzleRating('pace-floor', fast!.variant);
    assert.equal(untouched?.solved, 1);
    assert.equal(untouched?.glicko.rating, newPlayerPuzzleRating().rating);

    // No visit the server saw open is no start time: unrated too.
    const blind = await paced('pace-floor', unseen!, true);
    assert.equal(blind?.ratingWithheld, 'too-fast');
    assert.equal(blind?.ratingChanged, false);

    const steady = await paced('pace-floor', slow!, true, await openVisit('pace-floor', slow!, 3));
    assert.equal(steady?.ratingChanged, true);
    assert.equal(steady?.ratingWithheld, undefined);
    assert.ok((steady?.userRatingDelta ?? 0) > 0);
    assert.ok(((await getPuzzleRating(slow!.id))?.rating ?? Infinity) < seed.rating);
  });

  test('a fast miss still books its loss under the floor (#1457)', async () => {
    const [puzzle] = await seedPuzzles(1);
    await mkUser('pace-miss', 'pace-miss');
    const miss = await paced(
      'pace-miss',
      puzzle!,
      false,
      await openVisit('pace-miss', puzzle!, 0.2),
    );
    assert.equal(miss?.ratingChanged, true);
    assert.ok((miss?.userRatingDelta ?? 0) < 0);
  });

  test('past the hourly cap rated attempts are recorded unrated (#1457)', async () => {
    const puzzles = await seedPuzzles(RATED_ATTEMPTS_PER_HOUR + 2);
    await mkUser('pace-cap', 'pace-cap');
    const seed = seedPuzzleRating(3);
    const changed: boolean[] = [];
    for (const puzzle of puzzles.slice(0, RATED_ATTEMPTS_PER_HOUR + 1)) {
      const result = await paced('pace-cap', puzzle, true, await openVisit('pace-cap', puzzle, 5));
      changed.push(result?.ratingChanged ?? false);
      if (!result?.ratingChanged) assert.equal(result?.ratingWithheld, 'hourly-cap');
    }
    assert.equal(changed.filter(Boolean).length, RATED_ATTEMPTS_PER_HOUR);
    assert.equal(changed.at(-1), false);
    const capped = puzzles[RATED_ATTEMPTS_PER_HOUR]!;
    assert.equal((await getPuzzleRating(capped.id))?.rating, seed.rating);
    assert.ok(((await getPuzzleRating(puzzles[0]!.id))?.rating ?? Infinity) < seed.rating);
    const booked = await getPool().query(
      `SELECT count(*)::int AS attempts, count(*) FILTER (WHERE rated)::int AS rated
       FROM puzzle_attempts WHERE user_id = $1`,
      ['pace-cap'],
    );
    assert.deepEqual(booked.rows[0], {
      attempts: RATED_ATTEMPTS_PER_HOUR + 1,
      rated: RATED_ATTEMPTS_PER_HOUR,
    });

    // The window rolls: rated attempts older than an hour free the cap.
    await getPool().query(
      `UPDATE puzzle_attempts SET created_at = created_at - interval '61 minutes'
       WHERE user_id = $1`,
      ['pace-cap'],
    );
    const last = puzzles[RATED_ATTEMPTS_PER_HOUR + 1]!;
    const after = await paced('pace-cap', last, true, await openVisit('pace-cap', last, 5));
    assert.equal(after?.ratingChanged, true);
  });

  test('concurrent attempts cannot book past the hourly cap together (#1457)', async () => {
    const puzzles = await seedPuzzles(RATED_ATTEMPTS_PER_HOUR + 10);
    await mkUser('pace-race', 'pace-race');
    const sessions = await Promise.all(puzzles.map((p) => openVisit('pace-race', p, 5)));
    const results = await Promise.all(
      puzzles.map((p, i) => paced('pace-race', p, true, sessions[i])),
    );
    assert.equal(results.filter((r) => r?.ratingChanged).length, RATED_ATTEMPTS_PER_HOUR);
  });

  test('direct callers without the pace rules still rate fast attempts', async () => {
    const [puzzle] = await seedPuzzles(1);
    await mkUser('pace-off', 'pace-off');
    const result = await recordPuzzleAttempt({
      userId: 'pace-off',
      puzzleId: puzzle!.id,
      variant: 'xiangqi',
      solved: true,
      rated: true,
      seedRating: seedPuzzleRating(3),
    });
    assert.equal(result?.ratingChanged, true);
  });
});
