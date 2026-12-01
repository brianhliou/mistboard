/**
 * Rated correspondence for Gomoku and Three Kingdoms Banqi (decided 2026-12-01), end to
 * end short of Postgres: the seek route takes a rated post and a rated accept, the
 * real seek factory seats a rated room, and a finished rated correspondence game of
 * the variant buckets into the variant's own 'correspondence' pool. The rating write
 * on that bucket is pinned against Postgres in persistence-ratings.test.ts.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { correspondenceTimeControl, ratingPoolForSpec } from '@mistboard/game';
import type { UserAccount } from './persistence.js';
import { close, getPool, init } from './persistence-db.js';
import { bucketForGame } from './rating-buckets.js';
import { acceptSeekResult, createSeekResult } from './routes/correspondence-seeks.js';
import './variant-tenant/register-tenants.js';
import { correspondenceTenantForSpecId } from './variant-tenant/registry.js';

const FLAGS: Record<string, string> = {
  MISTBOARD_CORRESPONDENCE_ENABLED: 'true',
  MISTBOARD_RATED_ENABLED: 'true',
  MISTBOARD_CORRESPONDENCE_RATED_ENABLED: 'true',
  MISTBOARD_GOMOKU_ENABLED: 'true',
  MISTBOARD_THREE_KINGDOMS_BANQI_ENABLED: 'true',
};

const player = { id: 'accepter', accountRole: 'player' } as UserAccount;
const ctx = { refusesCreate: () => false, drainDeadlineMs: () => null };

for (const [spec, pool] of [
  ['gomoku', 'gomoku'],
  ['three-kingdoms-banqi', 'three_kingdoms_banqi'],
] as const) {
  test(`${spec}: a rated correspondence seek is posted, accepted into a rated room, and rates in its own correspondence pool`, async (t) => {
    for (const [name, value] of Object.entries(FLAGS)) {
      const prior = process.env[name];
      process.env[name] = value;
      t.after(() => {
        if (prior === undefined) delete process.env[name];
        else process.env[name] = prior;
      });
    }
    const registration = correspondenceTenantForSpecId(spec);
    assert.ok(registration?.createCorrespondenceGameForSeek, `${spec} has a seek factory`);
    t.after(() => registration.clearRooms());

    // The real factory, before the pool is mocked: a rated seek seats a rated room.
    const real = await registration.createCorrespondenceGameForSeek({
      timeControl: correspondenceTimeControl(3),
      first: { userId: 'creator' },
      second: { userId: player.id },
      rated: true,
    });
    assert.ok(real.ok, `${spec} factory created the room`);
    assert.equal(real.room.rated, true, `${spec} factory kept rated`);

    init('postgres://mistboard@127.0.0.1:9/never-connect');
    t.after(close);
    const inserted: unknown[] = [];
    let consumed = 0;
    t.mock.method(getPool(), 'query', async (sql: string, args: unknown[]) => {
      // No first move owed elsewhere, no grants or blocks to consult.
      if (sql.includes('AS opponent_name')) return { rows: [] };
      if (sql.includes('account_role AS')) return { rows: [] };
      if (sql.includes('FROM user_relations')) return { rows: [] };
      if (sql.includes('AS marked')) return { rows: [{ marked: false }] };
      if (sql.includes('AS locked')) return { rows: [{ locked: false }] };
      if (sql.includes('stats_excluded_at')) return { rows: [{ excluded: false }] };
      if (sql.startsWith('INSERT INTO correspondence_seeks')) {
        assert.equal(args[2], spec);
        inserted.push(args[8]);
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith('DELETE FROM correspondence_seeks')) {
        consumed++;
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes('FROM correspondence_seeks WHERE id'))
        return {
          rows: [
            {
              id: `seek_rated_${spec}`,
              creator_user_id: 'creator',
              game_spec_id: spec,
              days_per_move: 3,
              preferred_color: 'first',
              target_user_id: null,
              visibility: 'public',
              expires_at: new Date(Date.now() + 86_400_000),
              rated: true,
            },
          ],
        };
      if (sql.includes('FROM correspondence_seeks')) return { rows: [] };
      if (sql.includes('correspondence_seek_outcomes')) return { rows: [], rowCount: 1 };
      // Start-email and name lookups find nobody, keeping the route test local.
      if (sql.includes('FROM users')) return { rows: [] };
      assert.fail(`unexpected ${spec} correspondence SQL: ${sql}`);
    });

    // Post: 201 with the seek stored rated, not refused or downgraded.
    const posted = await createSeekResult(
      { ...ctx },
      { id: 'poster', accountRole: 'player' } as UserAccount,
      { gameSpecId: spec, daysPerMove: 3, rated: true },
      'board',
    );
    assert.equal(posted.status, 201, JSON.stringify(posted.body));
    assert.equal((posted.body.seek as { rated: boolean }).rated, true);
    assert.deepEqual(inserted, [true]);

    // Accept: the factory is asked for a rated room, and the result says rated.
    const original = registration.createCorrespondenceGameForSeek;
    let askedRated: boolean | undefined;
    registration.createCorrespondenceGameForSeek = async (args) => {
      askedRated = args.rated;
      return { ok: true, room: { ...real.room, rated: args.rated === true }, seats: real.seats };
    };
    t.after(() => {
      registration.createCorrespondenceGameForSeek = original;
    });
    const accepted = await acceptSeekResult(ctx, player, `seek_rated_${spec}`);
    assert.equal(accepted.status, 201, JSON.stringify(accepted.body));
    assert.equal(askedRated, true);
    assert.equal(consumed, 1);

    // The finished game's bucket: the variant's own correspondence pool.
    assert.equal(ratingPoolForSpec(spec), pool);
    assert.deepEqual(bucketForGame({ variant: spec, ...correspondenceTimeControl(3) }), {
      variant: pool,
      timeClass: 'correspondence',
    });
  });
}
