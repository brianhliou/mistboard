import { createUser } from './persistence.js';
import { getPool } from './persistence-db.js';
import { assert, definePersistenceTests, test } from './persistence-test-support.js';
import {
  bestPuzzleStreak,
  loadPuzzleStreak,
  noteStreakPace,
  savePuzzleStreak,
  startPuzzleStreak,
} from './puzzle-streak.js';

definePersistenceTests('puzzle streak runs', () => {
  test('streak state round-trips, rejects a stale write, and retains an account best across runs', async () => {
    const user = await createUser({
      id: 'streak-run-owner',
      handle: 'streak-run-owner',
      displayName: 'Streak solver',
      email: 'streak-run@example.com',
      emailVerifiedAt: new Date(),
      now: new Date(),
    });
    const run = await startPuzzleStreak(['p1', 'p2'], user.id);
    const stale = await loadPuzzleStreak(run.id);
    assert.ok(stale);
    run.state.score = 1;
    run.state.results.push({ id: 'p1', outcome: 'solved' });
    noteStreakPace(run.state, run.state.servedAt! + 2_000);
    assert.equal(await savePuzzleStreak(run), true);
    assert.equal(await savePuzzleStreak(stale), false);
    const restored = await loadPuzzleStreak(run.id);
    assert.equal(restored!.state.score, 1);
    assert.equal(restored!.userId, user.id);
    await startPuzzleStreak(['p1'], user.id);
    assert.equal(await bestPuzzleStreak(user.id), 1);
    assert.equal(await bestPuzzleStreak(null), null);
  });

  test('a streak best reads the paced score, and a run stored before it its score (#1457)', async () => {
    const user = await createUser({
      id: 'streak-pace-owner',
      handle: 'streak-pace-owner',
      displayName: 'Streak pace',
      email: 'streak-pace@example.com',
      emailVerifiedAt: new Date(),
      now: new Date(),
    });
    const fast = await startPuzzleStreak(['p1', 'p2', 'p3'], user.id, 0);
    for (const [i, id] of fast.state.ids.entries()) {
      fast.state.score++;
      fast.state.results.push({ id, outcome: 'solved' });
      noteStreakPace(fast.state, 500 * (i + 1));
    }
    assert.equal(await savePuzzleStreak(fast), true);
    assert.equal(await bestPuzzleStreak(user.id), 0);
    await getPool().query(
      `INSERT INTO puzzle_streak_runs (id, user_id, state)
       VALUES (gen_random_uuid(), $1, '{"ids":[],"score":2,"results":[]}'::jsonb)`,
      [user.id],
    );
    assert.equal(await bestPuzzleStreak(user.id), 2);
  });
});
