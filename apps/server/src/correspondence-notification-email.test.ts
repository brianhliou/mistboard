import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { close, getPool, init } from './persistence-db.js';

// Placeholders only: every provider request and database query is intercepted.
process.env.RESEND_API_KEY = 're_placeholder_for_tests';
process.env.MISTBOARD_AUTH_EMAIL_FROM = 'Mistboard <play@example.com>';
const { sweepDeadlineWarnings } = await import('./correspondence-deadline-warning.js');
const { sweepCorrespondenceTurnDigests } = await import('./correspondence-turn-digest.js');
const { sendCorrespondenceStartEmail } = await import('./correspondence-start-email.js');
const {
  sendCorrespondenceChallengeEmail,
  sendCorrespondenceJoinedStartEmail,
  sendCorrespondenceHostStartEmails,
  sendCorrespondenceGameOverEmails,
} = await import('./correspondence-player-emails.js');

const now = new Date('2026-11-18T15:00:00Z');
const DAY_MS = 86_400_000;
const candidate = {
  roomId: 'xq_warning',
  gameSpecId: 'xiangqi',
  allowanceMs: DAY_MS,
  dueAt: new Date(now.getTime() + 3_600_000),
  recipientEmail: 'player@example.com',
  recipientUserId: 'player',
  recipientLocale: 'en',
  recipientLastUsedLocale: null,
  opponentName: 'Opponent',
};

function capture(
  t: TestContext,
  options: { writeFails?: boolean; rejected?: boolean; noId?: boolean } = {},
) {
  init('postgres://mistboard@127.0.0.1:9/never');
  t.after(close);
  const writes: unknown[][] = [];
  const sent: Record<string, unknown>[] = [];
  t.mock.method(getPool(), 'query', async (sql: string, values: unknown[]) => {
    assert.match(sql, /INSERT INTO correspondence_notifications/);
    writes.push(values);
    if (options.writeFails) throw new Error('audit_unavailable');
    return { rows: [], rowCount: 1 };
  });
  t.mock.method(globalThis, 'fetch', async (_url: unknown, request?: RequestInit) => {
    sent.push(JSON.parse(String(request?.body)));
    return Response.json(options.noId ? {} : { id: `provider-${sent.length}` }, {
      status: options.rejected ? 429 : 200,
    });
  });
  return { writes, sent };
}

test('deadline warning records its kind and accepted provider ID exactly once', async (t) => {
  const { writes, sent } = capture(t);
  const marked: string[] = [];
  await sweepDeadlineWarnings(now, {
    enabled: true,
    listCandidates: async () => [candidate],
    markWarned: async (roomId) => {
      marked.push(roomId);
    },
  });
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0]?.slice(0, 3), [['xq_warning'], 'player', 'deadline-warning']);
  assert.ok(writes[0]?.[3] instanceof Date);
  assert.equal(writes[0]?.[4], 'provider-1');
  assert.deepEqual(sent[0]?.tags, [{ name: 'kind', value: 'deadline-warning' }]);
  assert.deepEqual(marked, ['xq_warning']);
});

test('an audit write failure cannot undo acceptance or prevent marking the warning', async (t) => {
  const { writes, sent } = capture(t, { writeFails: true });
  let marked = false;
  await sweepDeadlineWarnings(now, {
    enabled: true,
    listCandidates: async () => [candidate],
    markWarned: async () => {
      marked = true;
    },
  });
  assert.equal(sent.length, 1);
  assert.equal(writes.length, 1);
  assert.equal(marked, true);
});

test('a rejected warning has no sent audit row and remains eligible for retry', async (t) => {
  const { writes } = capture(t, { rejected: true });
  let marked = false;
  await sweepDeadlineWarnings(now, {
    enabled: true,
    listCandidates: async () => [candidate],
    markWarned: async () => {
      marked = true;
    },
  });
  assert.deepEqual(writes, []);
  assert.equal(marked, false);
});

test('a digest correlates every included room to the same provider message', async (t) => {
  const { writes, sent } = capture(t);
  await sweepCorrespondenceTurnDigests(now, {
    enabled: true,
    listCandidates: async () => [
      {
        userId: 'player',
        email: 'player@example.com',
        locale: 'en',
        lastUsedLocale: null,
        games: ['xq_a', 'xq_b'].map((roomId) => ({
          roomId,
          gameSpecId: 'xiangqi',
          opponentName: 'Opponent',
          dueAt: candidate.dueAt,
          warned: false,
        })),
      },
    ],
    markSent: async () => {},
  });
  assert.equal(sent.length, 1);
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0]?.slice(0, 3), [['xq_a', 'xq_b'], 'player', 'digest']);
  assert.equal(writes[0]?.[4], 'provider-1');
  assert.deepEqual(sent[0]?.tags, [{ name: 'kind', value: 'digest' }]);
});

test('all start, challenge and result transports include notification context', async (t) => {
  const { writes, sent } = capture(t);
  const deps = {
    enabled: true,
    loadRecipient: async () => ({
      email: 'player@example.com',
      locale: 'en',
      lastUsedLocale: null,
    }),
    loadName: async () => ({ name: 'Host', handle: 'host' }),
  };
  const accepted = {
    roomId: 'xq_start',
    gameSpecId: 'xiangqi',
    daysPerMove: 1,
    creatorUserId: 'host',
    accepter: { id: 'player', displayName: 'Player', handle: 'player' },
    accepterOnMove: true,
  };
  assert.equal(
    await sendCorrespondenceStartEmail(
      {
        ...accepted,
        accepterName: 'Player',
        creatorOnMove: false,
      },
      deps,
    ),
    true,
  );
  assert.equal(await sendCorrespondenceJoinedStartEmail(accepted, deps), true);
  assert.deepEqual(await sendCorrespondenceHostStartEmails(accepted, deps), {
    host: true,
    player: true,
  });
  assert.equal(
    await sendCorrespondenceChallengeEmail(
      {
        seekId: 'seek_1',
        gameSpecId: 'xiangqi',
        targetUserId: 'player',
        challengerName: 'Host',
        challengerHandle: 'host',
        daysPerMove: 1,
        rated: false,
        expiresAt: new Date(now.getTime() + DAY_MS),
      },
      deps,
      now.getTime(),
    ),
    true,
  );
  assert.equal(
    await sendCorrespondenceGameOverEmails(
      {
        roomId: 'xq_start',
        gameSpecId: 'xiangqi',
        result: 'red-wins',
        aborted: false,
        termination: 'timeout',
        seats: [
          { color: 'red', userId: 'host', name: 'Host' },
          { color: 'black', userId: 'player', name: 'Player' },
        ],
      },
      { ...deps, reviewPath: () => null },
    ),
    2,
  );
  assert.deepEqual(
    writes.map((values) => [values[0], values[1], values[2], values[5]]),
    [
      [['xq_start'], 'host', 'start', null],
      [['xq_start'], 'player', 'start', null],
      [['xq_start'], 'host', 'host-start', null],
      [['xq_start'], 'player', 'host-receipt', null],
      [[null], 'player', 'challenge', 'seek_1'],
      [['xq_start'], 'host', 'game-over', null],
      [['xq_start'], 'player', 'game-over', null],
    ],
  );
  assert.deepEqual(
    writes.map((values) => values[4]),
    sent.map((_, i) => `provider-${i + 1}`),
  );
  assert.deepEqual(
    sent.map((body) => body.tags),
    writes.map((values) => [{ name: 'kind', value: values[2] }]),
  );
});

test('acceptance without a provider ID is retained with a null correlation', async (t) => {
  const { writes } = capture(t, { noId: true });
  await sweepDeadlineWarnings(now, {
    enabled: true,
    listCandidates: async () => [candidate],
    markWarned: async () => {},
  });
  assert.equal(writes.length, 1);
  assert.equal(writes[0]?.[4], null);
});

/** A provider that keeps keys the way Resend documents them, and counts the
 *  emails it really sends. `fate` decides each new request's outcome. */
function keyedProvider(t: TestContext, fate: (attempt: number) => 'ok' | 'lost-reply' | 429) {
  init('postgres://mistboard@127.0.0.1:9/never');
  t.after(close);
  t.mock.method(getPool(), 'query', async () => ({ rows: [], rowCount: 1 }));
  const used = new Map<string, string>();
  const keys: string[] = [];
  let delivered = 0;
  t.mock.method(globalThis, 'fetch', async (_url: unknown, request?: RequestInit) => {
    const key = new Headers(request?.headers).get('idempotency-key');
    if (key) assert.ok(key.length <= 256);
    keys.push(key ?? '');
    const body = String(request?.body);
    const before = key ? used.get(key) : undefined;
    if (before === body) return Response.json({ id: 'provider-first' });
    if (before) return Response.json({ name: 'invalid_idempotent_request' }, { status: 409 });
    const outcome = fate(keys.length);
    if (key) used.set(key, body);
    if (outcome === 429) return Response.json({ name: 'rate_limit_exceeded' }, { status: 429 });
    delivered += 1;
    if (outcome === 'lost-reply') throw new Error('socket hang up');
    return Response.json({ id: 'provider-first' });
  });
  return { keys, delivered: () => delivered };
}

const warnAt = async (at: Date, roomId: string, dueAt = candidate.dueAt) => {
  let marked = false;
  await sweepDeadlineWarnings(at, {
    enabled: true,
    listCandidates: async () => [{ ...candidate, roomId, dueAt }],
    markWarned: async () => {
      marked = true;
    },
  });
  return marked;
};

test('a warning whose reply was lost is retried but never delivered twice', async (t) => {
  const provider = keyedProvider(t, (attempt) => (attempt === 1 ? 'lost-reply' : 'ok'));
  assert.equal(await warnAt(now, 'xq_lost'), false);
  assert.equal(await warnAt(new Date(now.getTime() + 60_000), 'xq_lost'), true);
  assert.equal(provider.delivered(), 1);
});

test('a retry whose wording has changed since counts as already sent', async (t) => {
  const provider = keyedProvider(t, (attempt) => (attempt === 1 ? 'lost-reply' : 'ok'));
  const dueAt = new Date(now.getTime() + 8 * 3_600_000);
  assert.equal(await warnAt(now, 'xq_reworded', dueAt), false);
  assert.equal(await warnAt(new Date(now.getTime() + 3 * 3_600_000), 'xq_reworded', dueAt), true);
  assert.equal(provider.delivered(), 1);
});

test('a refused warning is sent under a new key, and a new deadline is a new email', async (t) => {
  const provider = keyedProvider(t, (attempt) => (attempt === 1 ? 429 : 'ok'));
  assert.equal(await warnAt(now, 'xq_refused'), false);
  assert.equal(await warnAt(new Date(now.getTime() + 60_000), 'xq_refused'), true);
  assert.equal(provider.delivered(), 1);
  const later = new Date(candidate.dueAt.getTime() + DAY_MS);
  assert.equal(await warnAt(new Date(now.getTime() + DAY_MS), 'xq_refused', later), true);
  assert.equal(provider.delivered(), 2);
  assert.equal(new Set(provider.keys).size, 3);
});

test('a digest whose reply was lost is delivered once that day and again the next', async (t) => {
  const provider = keyedProvider(t, (attempt) => (attempt === 1 ? 'lost-reply' : 'ok'));
  const marked: string[] = [];
  const digestAt = (at: Date) =>
    sweepCorrespondenceTurnDigests(at, {
      enabled: true,
      listCandidates: async () => [
        {
          userId: 'digest-lost',
          email: 'player@example.com',
          locale: 'en',
          lastUsedLocale: null,
          games: [{ ...candidate, dueAt: new Date(now.getTime() + 5 * DAY_MS), warned: false }],
        },
      ],
      markSent: async (userId) => {
        marked.push(userId);
      },
    });
  await digestAt(now);
  assert.deepEqual(marked, []);
  await digestAt(new Date(now.getTime() + 60_000));
  assert.equal(provider.delivered(), 1);
  assert.equal(marked.length, 1);
  await digestAt(new Date(now.getTime() + DAY_MS));
  assert.equal(provider.delivered(), 2);
});
