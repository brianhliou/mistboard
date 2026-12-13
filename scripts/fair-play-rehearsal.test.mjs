import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import { deciles, openReadOnlyClient } from './fair-play-rehearsal.mjs';
import { DEFAULT_TEST_DATABASE_URL } from './test-database-url.mjs';

function fakeClient(readOnlyAnswer) {
  const calls = [];
  class FakeClient {
    async connect() {
      calls.push('connect');
    }
    async query(sql) {
      calls.push(sql);
      return sql.startsWith('SHOW')
        ? { rows: [{ default_transaction_read_only: readOnlyAnswer }] }
        : { rows: [] };
    }
    async end() {
      calls.push('end');
    }
  }
  return { FakeClient, calls };
}

test('the rehearsal sets its session read-only before any read', async () => {
  const { FakeClient, calls } = fakeClient('on');
  await openReadOnlyClient('postgres://unused', FakeClient);
  assert.deepEqual(calls, [
    'connect',
    'SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY',
    'SHOW default_transaction_read_only',
  ]);
});

test('the rehearsal refuses a session that did not become read-only', async () => {
  const { FakeClient, calls } = fakeClient('off');
  await assert.rejects(
    openReadOnlyClient('postgres://unused', FakeClient),
    /did not become read-only/,
  );
  assert.equal(calls.at(-1), 'end');
});

test('deciles run from the minimum to the maximum', () => {
  assert.equal(deciles([]), null);
  const d = deciles([0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100]);
  assert.deepEqual(d, [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100]);
});

// A planted write through the rehearsal's connection must fail, and the same
// write through an ordinary connection must succeed (the positive control), on
// the local test database. A regular table: Postgres lets a read-only
// transaction write a temporary one. Skipped when no local test database
// answers.
const url = process.env.TEST_DATABASE_URL ?? DEFAULT_TEST_DATABASE_URL;
async function reachable() {
  const probe = new pg.Client({ connectionString: url, connectionTimeoutMillis: 1500 });
  try {
    await probe.connect();
    await probe.end();
    return true;
  } catch {
    return false;
  }
}
const haveDb = await reachable();

test('a write through the rehearsal connection fails (SQLSTATE 25006)', {
  skip: haveDb ? false : `no local test database at ${url.replace(/:[^:@/]+@/, ':***@')}`,
  timeout: 30_000,
}, async () => {
  const table = `public.fair_play_rehearsal_ro_${randomUUID().replaceAll('-', '')}`;
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  try {
    await admin.query(`CREATE TABLE ${table} (value INTEGER)`);
    const readOnly = await openReadOnlyClient(url);
    try {
      await assert.rejects(readOnly.query(`INSERT INTO ${table} (value) VALUES (1)`), (error) => {
        assert.equal(error.code, '25006');
        return true;
      });
      await assert.rejects(readOnly.query(`CREATE TABLE ${table}_b (value INTEGER)`), (error) => {
        assert.equal(error.code, '25006');
        return true;
      });
      // Reads still work.
      const { rows } = await readOnly.query(`SELECT count(*)::int AS n FROM ${table}`);
      assert.equal(rows[0].n, 0);
    } finally {
      await readOnly.end();
    }
    // Positive control: the same insert on an ordinary connection lands.
    await admin.query(`INSERT INTO ${table} (value) VALUES (1)`);
    const { rows } = await admin.query(`SELECT count(*)::int AS n FROM ${table}`);
    assert.equal(rows[0].n, 1);
  } finally {
    await admin.query(`DROP TABLE IF EXISTS ${table}`);
    await admin.end();
  }
});
