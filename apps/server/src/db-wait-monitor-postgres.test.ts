// The stalls the monitor exists to tell apart, each made on purpose against a
// real Postgres. The network one goes through a proxy that stops passing
// answers on, which is the shape of the 2026-12-31 freezes.
import assert from 'node:assert/strict';
import { connect, createServer, type Server, type Socket } from 'node:net';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import pg from 'pg';
import { createDbProbe, startDbWaitMonitor } from './db-wait-monitor.js';
import { testDatabaseUrlFromEnv } from './test-database-url.js';

const DATABASE_URL = testDatabaseUrlFromEnv();
const skip = DATABASE_URL ? false : 'TEST_DATABASE_URL is not set';

type Line = Record<string, unknown> & { kind: string };

async function watched(
  options: { max: number; connectionString?: string },
  run: (pool: pg.Pool) => Promise<void>,
): Promise<Line[]> {
  const lines: Line[] = [];
  const pool = new pg.Pool({
    connectionString: options.connectionString ?? DATABASE_URL!,
    max: options.max,
  });
  pool.on('error', () => undefined);
  const { probe, close } = createDbProbe(DATABASE_URL!);
  const stop = startDbWaitMonitor({
    pool,
    probe,
    log: (fields) => lines.push(fields as Line),
    thresholdMs: 200,
    tickMs: 50,
    resampleMs: 200,
  });
  try {
    await run(pool);
    await sleep(300);
  } finally {
    stop();
    close();
    await pool.end();
  }
  return lines;
}

const verdicts = (lines: Line[]) =>
  lines.filter((line) => line.kind === 'db_wait_sample').map((line) => line.verdict);

test('quick queries log nothing, and results and errors pass through', { skip }, async () => {
  const lines = await watched({ max: 2 }, async (pool) => {
    assert.deepEqual((await pool.query('SELECT $1::int AS n', [4])).rows, [{ n: 4 }]);
    await assert.rejects(pool.query('SELECT nope'), /nope/);
    const fromCallback = await new Promise((resolve, reject) =>
      pool.query('SELECT 5 AS n', (error: Error | null, result: pg.QueryResult) =>
        error ? reject(error) : resolve(result.rows),
      ),
    );
    assert.deepEqual(fromCallback, [{ n: 5 }]);
    const client = await pool.connect();
    await client.query('BEGIN');
    await client.query('ROLLBACK');
    client.release();
  });
  assert.deepEqual(lines, []);
});

test('a slow query reads as the database', { skip }, async () => {
  const lines = await watched({ max: 2 }, async (pool) => {
    await pool.query("SELECT pg_sleep(0.8), 'secret' AS label");
  });
  assert.ok(verdicts(lines).length > 0);
  assert.ok(verdicts(lines).every((verdict) => verdict === 'database'));
  assert.ok(!JSON.stringify(lines).includes('secret'));
  const over = lines.at(-1)!;
  assert.equal(over.kind, 'db_wait');
  assert.ok((over.worst_wait_ms as number) >= 600);
});

test('a query behind a lock reads as a lock', { skip }, async () => {
  const lines = await watched({ max: 3 }, async (pool) => {
    const holder = await pool.connect();
    await holder.query('BEGIN');
    await holder.query('SELECT pg_advisory_xact_lock(20261231)');
    const blocked = pool.query('SELECT pg_advisory_xact_lock(20261231)');
    await sleep(700);
    await holder.query('COMMIT');
    holder.release();
    await blocked;
  });
  assert.ok(verdicts(lines).includes('database_lock'), JSON.stringify(lines));
});

test('requests queued behind held connections read as a full pool', { skip }, async () => {
  const lines = await watched({ max: 1 }, async (pool) => {
    const holder = await pool.connect();
    await holder.query('SELECT 1 AS holder');
    const queued = pool.query('SELECT 2');
    await sleep(700);
    holder.release();
    await queued;
  });
  assert.ok(verdicts(lines).includes('pool_full'), JSON.stringify(lines));
  const sample = lines.find((line) => line.kind === 'db_wait_sample')!;
  assert.equal(sample.pool_waiting, 1);
  assert.equal((sample.held as Array<{ sql: string }>)[0]?.sql, 'SELECT 1 AS holder');
});

test('an answer held up on the way reads as the network', { skip }, async () => {
  const proxy = await pausableProxy(new URL(DATABASE_URL!));
  try {
    const through = new URL(DATABASE_URL!);
    through.hostname = '127.0.0.1';
    through.port = String(proxy.port);
    const lines = await watched({ max: 2, connectionString: through.href }, async (pool) => {
      await pool.query('SELECT 1');
      proxy.pause();
      const stuck = pool.query('SELECT 2');
      await sleep(900);
      proxy.resume();
      await stuck;
    });
    assert.ok(verdicts(lines).length > 0);
    assert.ok(
      verdicts(lines).every((verdict) => verdict === 'network'),
      JSON.stringify(lines),
    );
  } finally {
    await proxy.close();
  }
});

/** A TCP proxy to Postgres that can stop passing answers back. */
async function pausableProxy(target: URL): Promise<{
  port: number;
  pause: () => void;
  resume: () => void;
  close: () => Promise<void>;
}> {
  const upstreams = new Set<Socket>();
  const server: Server = createServer((downstream) => {
    const upstream = connect({ host: target.hostname, port: Number(target.port || 5432) });
    upstreams.add(upstream);
    downstream.on('data', (chunk) => upstream.write(chunk));
    upstream.on('data', (chunk) => downstream.write(chunk));
    const end = () => {
      upstreams.delete(upstream);
      upstream.destroy();
      downstream.destroy();
    };
    for (const socket of [upstream, downstream]) socket.on('close', end).on('error', end);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: (server.address() as { port: number }).port,
    pause: () => {
      for (const socket of upstreams) socket.pause();
    },
    resume: () => {
      for (const socket of upstreams) socket.resume();
    },
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
