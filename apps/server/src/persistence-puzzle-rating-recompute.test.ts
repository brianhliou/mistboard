import type { Glicko2 } from './glicko.js';
import { createUser } from './persistence.js';
import { getPool } from './persistence-db.js';
import { recordPuzzleAttempt } from './persistence-puzzle-ratings.js';
import { assert, definePersistenceTests, test } from './persistence-test-support.js';
import { newPlayerPuzzleRating, ratePuzzleAttempt, seedPuzzleRating } from './puzzle-rating.js';
import { recomputePuzzleRatings } from './puzzle-rating-recompute.js';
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

    // Order matters: with human-2's miss first, A ends elsewhere.
    await getPool().query(
      `UPDATE puzzle_attempts SET created_at = $2
       WHERE user_id = 'rc-human-2' AND puzzle_id = $1`,
      [a.id, new Date(base + 50_000)],
    );
    const afterMiss = ratePuzzleAttempt(newPlayerPuzzleRating(), seed(a), false).puzzle;
    const reordered = ratePuzzleAttempt(newPlayerPuzzleRating(), afterMiss, true).puzzle;
    assert.ok(Math.abs(reordered.rating - expectedA.rating) > 1e-3, 'fixture is order-sensitive');
    const swapped = await recomputePuzzleRatings({ excludeUsers: ['rc-bot'], since });
    near(swapped.changed.find((row) => row.puzzleId === a.id)?.after, reordered, 'A reordered');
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

    // A second run finds nothing left to change.
    const again = await recomputePuzzleRatings({ excludeUsers: ['@rc-bot'], since, apply: true });
    assert.equal(again.changed.length, 0);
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
