import type { Glicko2 } from './glicko.js';
import { createUser } from './persistence.js';
import { getPool } from './persistence-db.js';
import { recordPuzzleAttempt } from './persistence-puzzle-ratings.js';
import { assert, definePersistenceTests, test } from './persistence-test-support.js';
import { newPlayerPuzzleRating, ratePuzzleAttempt, seedPuzzleRating } from './puzzle-rating.js';
import { applyReplayDelta, recomputePuzzleRatings } from './puzzle-rating-recompute.js';
import { getPuzzleStore } from './puzzle-store.js';

definePersistenceTests('puzzle rating recompute (#1457)', () => {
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

  const near = (actual: Glicko2 | undefined, expected: Glicko2, label: string) => {
    assert.ok(actual, label);
    assert.ok(Math.abs(actual.rating - expected.rating) < 1e-6, `${label} rating`);
    assert.ok(Math.abs(actual.rd - expected.rd) < 1e-6, `${label} rd`);
    assert.ok(Math.abs(actual.volatility - expected.volatility) < 1e-9, `${label} volatility`);
  };

  const table = async (name: string, order: string) =>
    (await getPool().query(`SELECT * FROM ${name} ORDER BY ${order}`)).rows;
  const ratingOf = async (puzzleId: string): Promise<Glicko2> => {
    const { rows } = await getPool().query(
      'SELECT rating, rating_deviation, volatility FROM puzzle_ratings WHERE puzzle_id = $1',
      [puzzleId],
    );
    return {
      rating: Number(rows[0].rating),
      rd: Number(rows[0].rating_deviation),
      volatility: Number(rows[0].volatility),
    };
  };

  test('replays rated attempts without the excluded account, in order, writing only touched puzzles', async () => {
    const store = await getPuzzleStore();
    const [a, b, c, d] = store.puzzles.slice(0, 4);
    assert.ok(a && b && c && d, 'need four seed puzzles');
    const seed = (p: typeof a) =>
      seedPuzzleRating(p.solution.length, store.difficultyById.get(p.id));
    for (const id of ['rc-human-1', 'rc-human-2', 'rc-bot']) await mkUser(id);

    // Booked in this order, then stamped with matching times so created_at
    // carries the order. The cut-off falls between the bot's first and second.
    const base = Date.parse('2026-12-10T00:00:00Z');
    const since = new Date(base + 30_000);
    const book: [string, typeof a, boolean, number][] = [
      ['rc-bot', c, true, 0], // before the cut-off: stays in the replay
      ['rc-human-1', a, true, 60_000],
      ['rc-bot', a, true, 120_000],
      ['rc-human-2', a, false, 180_000],
      ['rc-bot', b, true, 240_000],
      ['rc-human-2', d, true, 300_000],
    ];
    for (const [userId, puzzle, solved, offset] of book) {
      await recordPuzzleAttempt({
        userId,
        puzzleId: puzzle.id,
        variant: puzzle.variant,
        solved,
        rated: true,
        seedRating: seed(puzzle),
      });
      await getPool().query(
        'UPDATE puzzle_attempts SET created_at = $3 WHERE user_id = $1 AND puzzle_id = $2',
        [userId, puzzle.id, new Date(base + offset)],
      );
    }

    const ratingsBefore = await table('puzzle_ratings', 'puzzle_id');
    const usersBefore = await table('user_puzzle_ratings', 'user_id, variant');
    const attemptsBefore = await table('puzzle_attempts', 'user_id, puzzle_id');

    // A: human-1 solves, (bot dropped), human-2 misses; both meet A as new players.
    const afterSolve = ratePuzzleAttempt(newPlayerPuzzleRating(), seed(a), true).puzzle;
    const expectedA = ratePuzzleAttempt(newPlayerPuzzleRating(), afterSolve, false).puzzle;

    const dry = await recomputePuzzleRatings({ excludeUsers: ['@rc-bot'], since });
    assert.equal(dry.applied, false);
    assert.equal(dry.attemptsExcluded, 2);
    assert.equal(dry.attemptsReplayed, 4);
    assert.deepEqual(dry.changed.map((row) => row.puzzleId).sort(), [a.id, b.id].sort());
    near(dry.changed.find((row) => row.puzzleId === a.id)?.after, expectedA, 'A');
    // Only the bot rated B, so it returns to its seed.
    near(dry.changed.find((row) => row.puzzleId === b.id)?.after, seed(b), 'B');
    assert.deepEqual(await table('puzzle_ratings', 'puzzle_id'), ratingsBefore, 'dry run wrote');

    // Order matters: with human-2's miss first, both replays run in the new
    // order and their difference lands on the stored (live-order) rating.
    await getPool().query(
      `UPDATE puzzle_attempts SET created_at = $2
       WHERE user_id = 'rc-human-2' AND puzzle_id = $1`,
      [a.id, new Date(base + 50_000)],
    );
    const storedA = await ratingOf(a.id);
    const afterMiss = ratePuzzleAttempt(newPlayerPuzzleRating(), seed(a), false).puzzle;
    const reordered = ratePuzzleAttempt(newPlayerPuzzleRating(), afterMiss, true).puzzle;
    const botAfterC = ratePuzzleAttempt(newPlayerPuzzleRating(), seed(c), true).user;
    const reorderedAll = ratePuzzleAttempt(botAfterC, reordered, true).puzzle;
    const reorderedExpected = applyReplayDelta(storedA, reorderedAll, reordered);
    assert.ok(
      Math.abs(reorderedExpected.rating - expectedA.rating) > 1e-3,
      'fixture is order-sensitive',
    );
    const swapped = await recomputePuzzleRatings({ excludeUsers: ['rc-bot'], since });
    near(
      swapped.changed.find((row) => row.puzzleId === a.id)?.after,
      reorderedExpected,
      'A reordered',
    );
    await getPool().query(
      `UPDATE puzzle_attempts SET created_at = $2
       WHERE user_id = 'rc-human-2' AND puzzle_id = $1`,
      [a.id, new Date(base + 180_000)],
    );

    const applied = await recomputePuzzleRatings({
      excludeUsers: ['@rc-bot'],
      since,
      apply: true,
    });
    assert.equal(applied.applied, true);
    near(await ratingOf(a.id), expectedA, 'A written');
    near(await ratingOf(b.id), seed(b), 'B written');
    // C (bot before the cut-off) and D (never touched) keep their rows whole.
    const after = await table('puzzle_ratings', 'puzzle_id');
    for (const id of [c.id, d.id]) {
      assert.deepEqual(
        after.find((row) => row.puzzle_id === id),
        ratingsBefore.find((row) => row.puzzle_id === id),
        id,
      );
    }
    // Plays and solves stay as booked; players and attempts are not touched.
    for (const id of [a.id, b.id]) {
      const was = ratingsBefore.find((row) => row.puzzle_id === id)!;
      const now = after.find((row) => row.puzzle_id === id)!;
      assert.equal(now.plays, was.plays);
      assert.equal(now.solves, was.solves);
    }
    assert.deepEqual(await table('user_puzzle_ratings', 'user_id, variant'), usersBefore);
    assert.deepEqual(await table('puzzle_attempts', 'user_id, puzzle_id'), attemptsBefore);

    // Not idempotent: the bot's attempts are still on record, so a second run
    // takes their effect off again. The script's applied-run log refuses that.
    const again = await recomputePuzzleRatings({ excludeUsers: ['@rc-bot'], since });
    const firstA = applied.changed.find((row) => row.puzzleId === a.id);
    const againA = again.changed.find((row) => row.puzzleId === a.id);
    assert.ok(firstA && againA && Math.abs(firstA.shift - againA.shift) < 1e-6, 'same delta again');
  });

  test('a puzzle rated from a different prior moves only by the excluded account', async () => {
    const store = await getPuzzleStore();
    const e = store.puzzles[4];
    assert.ok(e, 'need a fifth seed puzzle');
    const seed = seedPuzzleRating(e.solution.length, store.difficultyById.get(e.id));
    // Prod rated this puzzle from a prior the replay no longer knows (the seed
    // changed since): 300 points above today's seed.
    const prior: Glicko2 = { ...seed, rating: seed.rating + 300 };
    for (const id of ['rp-human-1', 'rp-human-2', 'rp-bot']) await mkUser(id);
    const base = Date.parse('2026-12-13T00:00:00Z');
    const book: [string, boolean, number][] = [
      ['rp-human-1', true, 0],
      ['rp-bot', true, 60_000],
      ['rp-human-2', false, 120_000],
    ];
    for (const [userId, solved, offset] of book) {
      await recordPuzzleAttempt({
        userId,
        puzzleId: e.id,
        variant: e.variant,
        solved,
        rated: true,
        seedRating: prior,
      });
      await getPool().query(
        'UPDATE puzzle_attempts SET created_at = $3 WHERE user_id = $1 AND puzzle_id = $2',
        [userId, e.id, new Date(base + offset)],
      );
    }
    const stored = await ratingOf(e.id);

    // Both replays start from today's seed; only their difference is applied.
    const solvedOnce = ratePuzzleAttempt(newPlayerPuzzleRating(), seed, true).puzzle;
    const botSolved = ratePuzzleAttempt(newPlayerPuzzleRating(), solvedOnce, true).puzzle;
    const withAll = ratePuzzleAttempt(newPlayerPuzzleRating(), botSolved, false).puzzle;
    const without = ratePuzzleAttempt(newPlayerPuzzleRating(), solvedOnce, false).puzzle;
    const expected: Glicko2 = {
      rating: stored.rating + (without.rating - withAll.rating),
      rd: Math.min(350, stored.rd + (without.rd - withAll.rd)),
      volatility: stored.volatility + (without.volatility - withAll.volatility),
    };

    const report = await recomputePuzzleRatings({
      excludeUsers: ['@rp-bot'],
      since: new Date(base),
      apply: true,
    });
    const row = report.changed.find((r) => r.puzzleId === e.id);
    near(row?.after, expected, 'E');
    near(await ratingOf(e.id), expected, 'E written');
    // The bot's solve pulled the puzzle down; dropping it lifts the stored value.
    assert.ok(row && row.shift > 0 && row.shift < 100, `shift ${row?.shift}`);
    // The value prod would hold had the bot never played, from prod's own
    // prior. Glicko steps depend on the gap to the player, so a delta taken
    // from the seed only approximates it, but far better than writing the
    // seed replay, which lands near the seed instead.
    const truth = ratePuzzleAttempt(
      newPlayerPuzzleRating(),
      ratePuzzleAttempt(newPlayerPuzzleRating(), prior, true).puzzle,
      false,
    ).puzzle;
    const deltaError = Math.abs(row.after.rating - truth.rating);
    const seedError = Math.abs(without.rating - truth.rating);
    assert.ok(seedError > 100, `seed replay misses by ${seedError}`);
    assert.ok(deltaError < seedError / 3, `delta misses by ${deltaError}`);
  });

  test('without a cut-off every attempt by the account drops out, and an unknown account is refused', async () => {
    const store = await getPuzzleStore();
    const [c] = store.puzzles.slice(2, 3);
    assert.ok(c);
    await mkUser('rc-bot-2');
    await recordPuzzleAttempt({
      userId: 'rc-bot-2',
      puzzleId: c.id,
      variant: c.variant,
      solved: true,
      rated: true,
      seedRating: seedPuzzleRating(c.solution.length, store.difficultyById.get(c.id)),
    });
    const report = await recomputePuzzleRatings({ excludeUsers: ['rc-bot-2'] });
    assert.equal(report.attemptsExcluded, 1);
    assert.deepEqual(
      report.changed.map((row) => row.puzzleId),
      [c.id],
    );
    await assert.rejects(recomputePuzzleRatings({ excludeUsers: ['@nobody-here'] }), /no account/);
  });
});
