/**
 * #1466: the correspondence invite sweep runs every minute, and without an
 * index its filter read every row of events. Migration 242 adds a partial
 * index whose WHERE is the sweep's static predicate. These tests pin that the
 * planner uses it on a table where a full scan would be the alternative, that
 * the check can tell the difference (the index dropped, the plan changes), and
 * that the sweep still returns the same rooms.
 */

import { DAY_MS } from '@mistboard/game';
import { listExpiredCorrespondenceInvites } from './persistence.js';
import { CORRESPONDENCE_SEEK_TTL_MS } from './persistence-correspondence-seeks.js';
import { EXPIRED_CORRESPONDENCE_INVITES_SQL } from './persistence-room-deadlines.js';
import {
  assert,
  definePersistenceTests,
  pg,
  TEST_DATABASE_URL,
  test,
} from './persistence-test-support.js';

const INDEX = 'events_correspondence_invites_idx';

type PlanNode = {
  'Node Type': string;
  Alias?: string;
  'Index Name'?: string;
  Plans?: PlanNode[];
};

definePersistenceTests('correspondence invite sweep index (#1466)', () => {
  test('the sweep reads the partial index, not all of events, and finds the same rooms', async () => {
    const now = Date.now();
    const old = now - CORRESPONDENCE_SEEK_TTL_MS - DAY_MS;
    const young = now - CORRESPONDENCE_SEEK_TTL_MS + DAY_MS;
    const correspondence = { initialMs: 3 * DAY_MS, incrementMs: 0, daysPerMove: 3 };
    const live = { initialMs: 300_000, incrementMs: 3_000 };

    await withClient(async (client) => {
      // 1,000 old live rooms of 20 events each: the rows a scan without the
      // index would have to read and throw away.
      await client.query(
        `INSERT INTO events (room_id, seq, type, payload)
         SELECT 'filler-' || (g / 20), g % 20,
                CASE WHEN g % 20 = 0 THEN 'room-created' ELSE 'move-played' END,
                jsonb_build_object('at', $1::bigint, 'gameSpecId', 'xiangqi', 'timeControl', $2::jsonb)
         FROM generate_series(0, 19999) AS g`,
        [old, JSON.stringify(live)],
      );
      const rooms: Array<[string, number, object, number, boolean]> = [
        ['corr-expired', old, correspondence, 1, false],
        ['corr-unseated', old, correspondence, 0, false],
        ['corr-young', young, correspondence, 1, false],
        ['corr-accepted', old, correspondence, 2, false],
        ['corr-moved', old, correspondence, 1, true],
        ['live-old', old, live, 1, false],
      ];
      for (const [roomId, at, timeControl, seats, moved] of rooms) {
        const events: Array<[string, object]> = [
          ['room-created', { at, roomId, gameSpecId: 'xiangqi', timeControl }],
        ];
        for (const seat of ['red', 'black'].slice(0, seats)) {
          events.push(['seat-assigned', { at, roomId, seat }]);
        }
        if (moved) events.push(['move-played', { at, roomId }]);
        for (const [seq, [type, payload]] of events.entries()) {
          await client.query(
            'INSERT INTO events (room_id, seq, type, payload) VALUES ($1, $2, $3, $4)',
            [roomId, seq, type, JSON.stringify(payload)],
          );
        }
      }
      await client.query('ANALYZE events');

      const valid = await client.query<{ indisvalid: boolean }>(
        `SELECT indisvalid FROM pg_index WHERE indexrelid = $1::regclass`,
        [INDEX],
      );
      assert.equal(valid.rows[0]?.indisvalid, true, `${INDEX} exists and is valid`);

      const params = [now - CORRESPONDENCE_SEEK_TTL_MS, 50];
      assert.equal(
        await sweepScan(client, params),
        INDEX,
        'the sweep scans the partial index; its predicate must match the query text',
      );

      // The planted failure: without the index the same query names another
      // access path, so the assertion above can fail.
      await client.query('BEGIN');
      try {
        await client.query(`DROP INDEX ${INDEX}`);
        assert.notEqual(await sweepScan(client, params), INDEX);
      } finally {
        await client.query('ROLLBACK');
      }
    });

    const found = await listExpiredCorrespondenceInvites(new Date(now));
    assert.deepEqual(found, [
      { roomId: 'corr-expired', gameSpecId: 'xiangqi' },
      { roomId: 'corr-unseated', gameSpecId: 'xiangqi' },
    ]);
  });
});

// The access path of the sweep's outer scan of events (alias `created`): the
// index it reads, or the node type when it reads none.
async function sweepScan(client: pg.Client, params: unknown[]): Promise<string> {
  const result = await client.query<{ 'QUERY PLAN': Array<{ Plan: PlanNode }> }>(
    `EXPLAIN (FORMAT JSON) ${EXPIRED_CORRESPONDENCE_INVITES_SQL}`,
    params,
  );
  const outer = findAlias(result.rows[0]!['QUERY PLAN'][0]!.Plan, 'created');
  assert.ok(outer, 'the plan scans events as created');
  const index = outer['Index Name'] ?? outer.Plans?.find((p) => p['Index Name'])?.['Index Name'];
  return index ?? outer['Node Type'];
}

function findAlias(node: PlanNode, alias: string): PlanNode | null {
  if (node.Alias === alias) return node;
  for (const child of node.Plans ?? []) {
    const found = findAlias(child, alias);
    if (found) return found;
  }
  return null;
}

async function withClient(run: (client: pg.Client) => Promise<void>): Promise<void> {
  const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
  await client.connect();
  try {
    await run(client);
  } finally {
    await client.end();
  }
}
