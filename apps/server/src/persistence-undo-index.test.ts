/**
 * usedUndo asks each game for a position-restored event. Without an index on
 * the type it read every event of every game, and the admin numbers never
 * finished loading. These tests pin that the planner uses the partial index
 * of migration 249, and that the check can tell when it does not.
 */

import { usedUndo } from './persistence-counted-games.js';
import {
  assert,
  definePersistenceTests,
  pg,
  TEST_DATABASE_URL,
  test,
} from './persistence-test-support.js';

const INDEX = 'events_position_restored_idx';

definePersistenceTests('undo lookup index', () => {
  test('usedUndo reads the partial index and finds only the games with an undo', async () => {
    const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
    await client.connect();
    try {
      await client.query(
        `INSERT INTO events (room_id, seq, type, payload)
         SELECT 'undo-' || (g / 50), g % 50,
                CASE WHEN g IN (49, 149) THEN 'position-restored' ELSE 'move-played' END, '{}'
         FROM generate_series(0, 19999) AS g`,
      );
      await client.query('ANALYZE events');
      const sql = `SELECT g.room_id FROM (SELECT 'undo-' || n AS room_id FROM generate_series(0, 399) n) g
        WHERE ${usedUndo('g')} ORDER BY 1`;
      const plan = async () =>
        JSON.stringify((await client.query(`EXPLAIN (FORMAT JSON) ${sql}`)).rows[0]);

      const found = await client.query<{ room_id: string }>(sql);
      assert.deepEqual(
        found.rows.map((row) => row.room_id),
        ['undo-0', 'undo-2'],
      );
      assert.ok((await plan()).includes(INDEX), 'the undo check reads the partial index');

      // The planted failure: with the index gone the plan names something else.
      await client.query('BEGIN');
      await client.query(`DROP INDEX ${INDEX}`);
      assert.ok(!(await plan()).includes(INDEX));
      await client.query('ROLLBACK');
    } finally {
      await client.end();
    }
  });
});
