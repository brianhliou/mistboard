import { connect as tcpConnect } from 'node:net';
import { performance } from 'node:perf_hooks';
import pg from 'pg';

// Long database waits, logged with their likely cause (2026-12-31).
//
// On 2026-12-31 unrelated pages hung together for 5 to 15 seconds and finished
// together, with no slow query in Postgres and no event-loop stall here. Three
// different faults look like that from a request: every pooled connection is
// taken, Postgres is slow, or the link between the two drops packets. This
// watches what the pool is waiting for and, once a wait passes the threshold,
// asks Postgres over a second connection what those sessions are doing.
//
// It only observes: no query is changed, cancelled, retried or delayed. Lines
// carry the SQL text with its literals removed, never parameter values.

export const DB_WAIT_THRESHOLD_MS = 2_000;
const TICK_MS = 500;
const RESAMPLE_MS = 3_000;
const MAX_SAMPLES = 10;
const PROBE_TIMEOUT_MS = 4_000;
// A healthy round trip on the private network is a few milliseconds.
const SLOW_PROBE_MS = 1_000;
const LATE_TICK_MS = 1_000;
const MAX_EPISODES_PER_HOUR = 60;
const MAX_LABELS = 5;

export type DbWaitVerdict =
  /** This process was too busy to read answers that may already have arrived. */
  | 'server_busy'
  /** Postgres cannot be reached, or has finished queries still waiting here. */
  | 'network'
  /** The port answers, but a query on a second connection does not. */
  | 'no_answer'
  /** Postgres is part-way through sending a result: the link, or a large result. */
  | 'sending_result'
  /** Postgres is running the query, waiting on a lock another session holds. */
  | 'database_lock'
  /** Postgres is running the query. */
  | 'database'
  /** Every connection is taken, and no single query is slow. */
  | 'pool_full'
  | 'unknown';

/** What Postgres says one of this pool's sessions is doing. */
export type BackendActivity = {
  pid: number;
  state: string | null;
  waitEventType: string | null;
  waitEvent: string | null;
};

export type DbProbeResult = {
  /** Milliseconds to open a bare TCP connection, or null when it timed out. */
  tcpMs: number | null;
  /** Milliseconds for the activity query, or null when it failed or timed out. */
  queryMs: number | null;
  activity: BackendActivity[];
};

export type DbProbe = (pids: number[]) => Promise<DbProbeResult>;

type InFlightQuery = { since: number; sql: string; pid: number | null };
type Waits = {
  poolWaits: Map<number, number>;
  queries: Map<number, InFlightQuery>;
  /** Connections handed out, by client, with the time each was taken. */
  held: Map<object, { since: number; lastSql: string }>;
};

export type DbWaitLog = (fields: Record<string, unknown>, message: string) => void;

/** SQL as a log label: one line, literals removed, short. */
export function sqlLabel(sql: string): string {
  return sql
    .replace(/'(?:[^']|'')*'/g, '?')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100);
}

export function classifyDbWait(input: {
  tickLateMs: number;
  probe: DbProbeResult;
  /** Sessions whose query is over the threshold and still unanswered here. */
  slowPids: number[];
  poolWaiting: number;
}): DbWaitVerdict {
  const { probe } = input;
  if (input.tickLateMs >= LATE_TICK_MS) return 'server_busy';
  if (probe.tcpMs === null || probe.tcpMs >= SLOW_PROBE_MS) return 'network';
  if (probe.queryMs === null || probe.queryMs >= SLOW_PROBE_MS) return 'no_answer';
  const slow = new Set(input.slowPids);
  const sessions = probe.activity.filter((row) => slow.has(row.pid));
  // Postgres has finished (or never received) a query this process still waits
  // for, so the answer or the question is lost in between.
  if (sessions.some((row) => row.state !== null && row.state !== 'active')) return 'network';
  if (sessions.some((row) => row.waitEventType === 'Client')) return 'sending_result';
  if (sessions.some((row) => row.waitEventType === 'Lock')) return 'database_lock';
  if (sessions.length > 0) return 'database';
  if (input.poolWaiting > 0) return 'pool_full';
  return 'unknown';
}

/** Record pool and query waits on `pool`. Returns the live maps and a detach. */
function trackPool(
  pool: pg.Pool,
  now: () => number,
): Waits & {
  detach: () => void;
} {
  const poolWaits = new Map<number, number>();
  const queries = new Map<number, InFlightQuery>();
  const held: Waits['held'] = new Map();
  const wrapped = new WeakSet<object>();
  let nextId = 0;

  // pool.query() goes through pool.connect(), so this one wrapper sees both.
  // biome-ignore lint/suspicious/noExplicitAny: pg's connect is overloaded.
  const target = pool as any;
  const connect = target.connect as (...args: unknown[]) => unknown;
  target.connect = function trackedConnect(...args: unknown[]): unknown {
    const id = nextId++;
    poolWaits.set(id, now());
    return callTracked(connect, this, args, () => poolWaits.delete(id));
  };

  const onConnect = (client: pg.PoolClient) => {
    if (wrapped.has(client)) return;
    wrapped.add(client);
    // biome-ignore lint/suspicious/noExplicitAny: pg's query is overloaded.
    const session = client as any;
    const query = session.query as (...args: unknown[]) => unknown;
    session.query = function trackedQuery(...args: unknown[]): unknown {
      const first = args[0] as string | { text?: string; submit?: unknown } | undefined;
      // A cursor or COPY stream is read at its caller's pace, not a wait.
      if (typeof first === 'object' && typeof first?.submit === 'function') {
        return query.apply(this, args);
      }
      const sql = typeof first === 'string' ? first : (first?.text ?? '');
      const id = nextId++;
      queries.set(id, { since: now(), sql, pid: session.processID ?? null });
      const holder = held.get(client);
      if (holder) holder.lastSql = sql;
      return callTracked(query, this, args, () => queries.delete(id));
    };
  };
  const onAcquire = (client: object) => held.set(client, { since: now(), lastSql: '' });
  const onRelease = (_error: unknown, client: object) => held.delete(client);
  const onRemove = (client: object) => held.delete(client);
  pool.on('connect', onConnect);
  pool.on('acquire', onAcquire);
  pool.on('release', onRelease);
  pool.on('remove', onRemove);

  return {
    poolWaits,
    queries,
    held,
    detach: () => {
      delete target.connect;
      pool.off('connect', onConnect);
      pool.off('acquire', onAcquire);
      pool.off('release', onRelease);
      pool.off('remove', onRemove);
    },
  };
}

/** Call a pg method in either style, running `done` once it settles. The
 *  caller gets exactly what pg returned. */
function callTracked(
  method: (...args: unknown[]) => unknown,
  self: unknown,
  args: unknown[],
  done: () => void,
): unknown {
  const last = args.at(-1);
  try {
    if (typeof last === 'function') {
      const callback = last as (...results: unknown[]) => unknown;
      return method.apply(self, [
        ...args.slice(0, -1),
        (...results: unknown[]) => {
          done();
          return callback(...results);
        },
      ]);
    }
    const result = method.apply(self, args);
    if (result && typeof (result as Promise<unknown>).then === 'function') {
      (result as Promise<unknown>).then(done, done);
    } else {
      done();
    }
    return result;
  } catch (error) {
    done();
    throw error;
  }
}

/** Probe over one connection of its own, so a full pool cannot block it. */
export function createDbProbe(connectionString: string): { probe: DbProbe; close: () => void } {
  let client: pg.Client | null = null;
  let connecting: Promise<pg.Client> | null = null;
  let closed = false;
  const { host, port } = new pg.Client({ connectionString });

  const session = (): Promise<pg.Client> => {
    if (client) return Promise.resolve(client);
    connecting ??= open().finally(() => {
      connecting = null;
    });
    return connecting;
  };

  const open = async (): Promise<pg.Client> => {
    const fresh = new pg.Client({
      connectionString,
      application_name: 'mistboard-db-wait-probe',
      connectionTimeoutMillis: PROBE_TIMEOUT_MS,
      keepAlive: true,
    });
    const drop = () => {
      if (client === fresh) client = null;
    };
    fresh.on('error', drop);
    fresh.on('end', drop);
    await fresh.connect();
    if (closed) {
      void fresh.end().catch(() => undefined);
      throw new Error('probe closed');
    }
    client = fresh;
    return fresh;
  };

  const readActivity = async (pids: number[]): Promise<BackendActivity[]> => {
    const db = await session();
    const { rows } = await db.query<BackendActivity>(
      `SELECT pid, state, wait_event_type AS "waitEventType", wait_event AS "waitEvent"
       FROM pg_stat_activity WHERE pid = ANY($1::int[])`,
      [pids],
    );
    return rows;
  };

  // Connected ahead of time: in a stall, a new session is one more thing to
  // wait for. A failure here is retried by the first probe that needs it.
  void session().catch(() => undefined);

  return {
    probe: async (pids) => {
      const startedAt = performance.now();
      const [tcpMs, activity] = await Promise.all([
        tcpRoundTripMs(host, port),
        withTimeout(readActivity(pids), PROBE_TIMEOUT_MS).then(
          (rows) => ({ rows, ms: Math.round(performance.now() - startedAt) }),
          () => null,
        ),
      ]);
      if (activity === null && client) {
        // Its answer may still be on the way; the next probe starts clean.
        const stuck = client;
        client = null;
        void stuck.end().catch(() => undefined);
      }
      return { tcpMs, queryMs: activity?.ms ?? null, activity: activity?.rows ?? [] };
    },
    close: () => {
      closed = true;
      const current = client;
      client = null;
      void current?.end().catch(() => undefined);
    },
  };
}

function tcpRoundTripMs(host: string, port: number): Promise<number | null> {
  return new Promise((resolve) => {
    const startedAt = performance.now();
    const socket = tcpConnect({ host, port });
    const finish = (ms: number | null) => {
      socket.destroy();
      resolve(ms);
    };
    socket.setTimeout(PROBE_TIMEOUT_MS, () => finish(null));
    socket.once('connect', () => finish(Math.round(performance.now() - startedAt)));
    socket.once('error', () => finish(null));
  });
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timed out')), ms);
    timer.unref?.();
    work.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

type Episode = {
  startedAt: number;
  lastSampleAt: number;
  samples: number;
  sampling: boolean;
  logged: boolean;
  worstWaitMs: number;
  maxPoolWaiting: number;
  verdicts: Partial<Record<DbWaitVerdict, number>>;
};

/** Watch `pool` and log each stretch in which something waited too long. */
export function startDbWaitMonitor(input: {
  pool: pg.Pool;
  probe: DbProbe;
  log: DbWaitLog;
  thresholdMs?: number;
  tickMs?: number;
  resampleMs?: number;
  now?: () => number;
}): () => void {
  const now = input.now ?? (() => performance.now());
  const thresholdMs = input.thresholdMs ?? DB_WAIT_THRESHOLD_MS;
  const tickMs = input.tickMs ?? TICK_MS;
  const resampleMs = input.resampleMs ?? RESAMPLE_MS;
  const waits = trackPool(input.pool, now);
  let episode: Episode | null = null;
  let stopped = false;
  let lastTickAt = now();
  let hourStartedAt = now();
  let episodesThisHour = 0;
  let suppressed = 0;

  const overdue = (at: number) => ({
    pool: [...waits.poolWaits.values()].filter((since) => at - since >= thresholdMs),
    queries: [...waits.queries.values()].filter((query) => at - query.since >= thresholdMs),
  });

  const sample = async (current: Episode, tickLateMs: number): Promise<void> => {
    current.sampling = true;
    current.samples += 1;
    current.lastSampleAt = now();
    const asked = overdue(now()).queries;
    const pids = asked.flatMap((query) => (query.pid === null ? [] : [query.pid]));
    const probe = await input
      .probe(pids)
      .catch((): DbProbeResult => ({ tcpMs: null, queryMs: null, activity: [] }));
    current.sampling = false;
    if (stopped) return;
    const at = now();
    // Only queries still unanswered: one that finished while the probe ran
    // would read as idle, which means something else below.
    const unanswered = new Set(waits.queries.values());
    const slow = asked.filter((query) => unanswered.has(query));
    const verdict = classifyDbWait({
      tickLateMs,
      probe,
      slowPids: slow.flatMap((query) => (query.pid === null ? [] : [query.pid])),
      poolWaiting: waits.poolWaits.size,
    });
    current.verdicts[verdict] = (current.verdicts[verdict] ?? 0) + 1;
    if (!current.logged) return;
    input.log(
      {
        kind: 'db_wait_sample',
        verdict,
        tick_late_ms: Math.round(tickLateMs),
        tcp_ms: probe.tcpMs,
        probe_ms: probe.queryMs,
        pool_total: input.pool.totalCount,
        pool_idle: input.pool.idleCount,
        pool_waiting: waits.poolWaits.size,
        slow_queries: slow.slice(0, MAX_LABELS).map((query) => {
          const session = probe.activity.find((row) => row.pid === query.pid);
          return {
            ms: Math.round(at - query.since),
            sql: sqlLabel(query.sql),
            state: session?.state ?? null,
            wait: session?.waitEvent ?? null,
          };
        }),
        held: [...waits.held.values()]
          .sort((a, b) => a.since - b.since)
          .slice(0, MAX_LABELS)
          .map((holder) => ({
            ms: Math.round(at - holder.since),
            sql: sqlLabel(holder.lastSql),
          })),
      },
      'database wait',
    );
  };

  const begin = (at: number): Episode => {
    if (at - hourStartedAt >= 3_600_000) {
      hourStartedAt = at;
      episodesThisHour = 0;
    }
    episodesThisHour += 1;
    const logged = episodesThisHour <= MAX_EPISODES_PER_HOUR;
    if (!logged) suppressed += 1;
    return {
      startedAt: at,
      lastSampleAt: Number.NEGATIVE_INFINITY,
      samples: 0,
      sampling: false,
      logged,
      worstWaitMs: 0,
      maxPoolWaiting: 0,
      verdicts: {},
    };
  };

  const timer = setInterval(() => {
    const at = now();
    const tickLateMs = Math.max(0, at - lastTickAt - tickMs);
    lastTickAt = at;
    const late = overdue(at);
    if (late.pool.length === 0 && late.queries.length === 0) {
      // A sample still in flight belongs to this episode; close after it.
      if (!episode || episode.sampling) return;
      const ended = episode;
      episode = null;
      if (!ended.logged) return;
      input.log(
        {
          kind: 'db_wait',
          worst_wait_ms: Math.round(ended.worstWaitMs),
          max_pool_waiting: ended.maxPoolWaiting,
          verdicts: ended.verdicts,
          samples: ended.samples,
          suppressed_episodes: suppressed,
        },
        'database wait over',
      );
      suppressed = 0;
      return;
    }
    episode ??= begin(at);
    const oldest = Math.min(...late.pool, ...late.queries.map((query) => query.since));
    episode.worstWaitMs = Math.max(episode.worstWaitMs, at - oldest);
    episode.maxPoolWaiting = Math.max(episode.maxPoolWaiting, waits.poolWaits.size);
    if (
      !episode.sampling &&
      episode.samples < MAX_SAMPLES &&
      at - episode.lastSampleAt >= resampleMs
    ) {
      void sample(episode, tickLateMs);
    }
  }, tickMs);
  timer.unref?.();

  return () => {
    stopped = true;
    clearInterval(timer);
    waits.detach();
  };
}
