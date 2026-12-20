import assert from 'node:assert/strict';
import type { IncomingMessage, ServerResponse } from 'node:http';
import test from 'node:test';
import type { CreatePlayerReportInput, PlayerReport } from '../persistence-player-reports.js';
import type { PlayerReportNotice } from '../player-report-email.js';
import {
  adminClosePlayerReportsForApi,
  adminListPlayerReportsForApi,
  adminMarkFromReportsForApi,
  adminMarkPreviewForApi,
  type PlayerReportsPersistence,
  REPORT_DETAILS_MAX,
  reportTargetForApi,
  submitPlayerReportForApi,
  tryHandle,
} from './player-reports.js';

const alice = {
  id: 'user-a',
  handle: 'alice',
  email: 'alice@example.com',
  emailVerifiedAt: new Date(),
};
const now = new Date('2026-12-11T12:00:00Z');
const GAME = 'https://mistboard.com/xiangqi/game/xq_1';

// Bob played xq_1 and nothing else.
function makeFake(overrides: Partial<PlayerReportsPersistence> = {}) {
  const created: CreatePlayerReportInput[] = [];
  const notices: PlayerReportNotice[] = [];
  const deps: PlayerReportsPersistence = {
    findPlayer: async (handle) =>
      ({ alice: { id: 'user-a', handle: 'alice' }, bob: { id: 'user-b', handle: 'Bob' } })[
        handle.toLowerCase()
      ] ?? null,
    viewerRelationForHandle: async () => ({ following: false, blocked: true }) as never,
    reportableGameIds: async (playerId, ids) =>
      ids.filter((id) => playerId === 'user-b' && id === 'xq_1'),
    createPlayerReport: async (input) => {
      created.push(input);
      return { ok: true };
    },
    listPlayerReports: async () => ({ reports: [], total: 0 }),
    previewFairPlayMark: async () => null,
    closePlayerReports: async () => ({ ok: true, closed: 1, refunds: 0, alreadyMarked: false }),
    markFromPlayerReports: async () => ({ ok: true, closed: 1, refunds: 0, alreadyMarked: false }),
    ...overrides,
  };
  const submit = (
    body: Record<string, unknown>,
    notify: (notice: PlayerReportNotice) => Promise<unknown> = async (notice) =>
      notices.push(notice),
  ) => submitPlayerReportForApi(alice, body, deps, now, notify);
  return { deps, created, notices, submit };
}

test('a good report is stored with the game it names and mailed once', async () => {
  const { created, notices, submit } = makeFake();
  const details = `Engine moves: ${GAME} and https://mistboard.com/game/someone-elses`;
  const result = await submit({ username: '@bob', reason: 'cheat', details: `  ${details}\n` });
  assert.deepEqual(result, { status: 200, payload: { ok: true } });
  assert.equal(created.length, 1);
  assert.match(created[0]!.id, /^report_/);
  assert.deepEqual(
    { ...created[0], id: '' },
    {
      id: '',
      reporterId: 'user-a',
      reportedId: 'user-b',
      reason: 'cheat',
      details,
      // Only the game the reported player took part in.
      gameIds: ['xq_1'],
      now,
    },
  );
  assert.deepEqual(notices, [
    {
      reportId: created[0]!.id,
      reporterHandle: 'alice',
      reportedHandle: 'Bob',
      reason: 'cheat',
      details,
      replyTo: 'alice@example.com',
    },
  ]);
});

test('who can be reported: a known account that is not your own', async () => {
  const { created, submit } = makeFake();
  for (const [username, status, error] of [
    [undefined, 400, 'username_required'],
    [42, 400, 'username_required'],
    [' @ ', 400, 'username_required'],
    ['nobody', 404, 'player_not_found'],
    ['pikafish', 404, 'player_not_found'],
    ['Alice', 400, 'self_report'],
  ] as const) {
    const result = await submit({ username, reason: 'other', details: 'long enough' });
    assert.deepEqual([result.status, result.payload], [status, { error }], String(username));
  }
  assert.equal(created.length, 0);
});

test('the reason and the description are checked on the server', async () => {
  const { created, submit } = makeFake();
  for (const [reason, details, error] of [
    ['rude', 'long enough', 'invalid_reason'],
    [undefined, 'long enough', 'invalid_reason'],
    ['other', undefined, 'details_too_short'],
    ['other', ' abcd ', 'details_too_short'],
    ['other', '\u0000\u0000\u0000\u0000\u0000a', 'details_too_short'],
    ['other', 'a'.repeat(REPORT_DETAILS_MAX + 1), 'details_too_long'],
  ] as const) {
    const result = await submit({ username: 'bob', reason, details });
    assert.deepEqual([result.status, result.payload], [400, { error }], String(error));
  }
  assert.equal(created.length, 0);
  // Characters, not UTF-16 units: an emoji is one.
  for (const details of [
    'abcde',
    'a'.repeat(REPORT_DETAILS_MAX),
    '😀'.repeat(REPORT_DETAILS_MAX),
  ]) {
    assert.equal((await submit({ username: 'bob', reason: 'other', details })).status, 200);
  }
});

test('cheat, stall and boost need a game on this site that the player played', async () => {
  for (const reason of ['cheat', 'stall', 'boost']) {
    const { created, submit } = makeFake();
    for (const [details, error] of [
      ['No link at all here', 'game_link_required'],
      ['https://example.com/xiangqi/game/xq_1', 'game_link_required'],
      ['https://mistboard.com/game/someone-elses', 'game_link_not_found'],
    ]) {
      const result = await submit({ username: 'bob', reason, details });
      assert.deepEqual([result.status, result.payload], [400, { error }], `${reason}: ${details}`);
    }
    assert.equal(created.length, 0);
    assert.equal((await submit({ username: 'bob', reason, details: GAME })).status, 200);
  }
  for (const reason of ['abuse', 'username', 'other']) {
    const { created, submit } = makeFake();
    assert.equal((await submit({ username: 'bob', reason, details: 'No link here' })).status, 200);
    assert.deepEqual(created[0]?.gameIds, []);
  }
});

test('a refused insert keeps its reason and sends no mail', async () => {
  for (const [error, status] of [
    ['already_reported', 409],
    ['daily_limit', 429],
  ] as const) {
    const { notices, submit } = makeFake({
      createPlayerReport: async () => ({ ok: false, error }),
    });
    const result = await submit({ username: 'bob', reason: 'cheat', details: GAME });
    assert.deepEqual(result, { status, payload: { error } });
    assert.equal(notices.length, 0);
  }
});

test('a mail failure never changes what the reporter sees', async () => {
  const { submit } = makeFake();
  for (const notify of [
    async () => {
      throw new Error('mail down');
    },
    () => {
      throw new Error('mail broke');
    },
    () => new Promise(() => {}),
  ]) {
    const result = await submit({ username: 'bob', reason: 'cheat', details: GAME }, notify);
    assert.deepEqual(result, { status: 200, payload: { ok: true } });
  }
});

test('the form learns only the handle and whether the viewer blocks the player', async () => {
  const { deps } = makeFake();
  assert.deepEqual(await reportTargetForApi(alice, 'bob', deps), {
    status: 200,
    payload: { player: { handle: 'Bob' }, blocked: true },
  });
  assert.equal((await reportTargetForApi(alice, null, deps)).payload.error, 'username_required');
  assert.equal((await reportTargetForApi(alice, 'zed', deps)).payload.error, 'player_not_found');
  assert.equal((await reportTargetForApi(alice, 'alice', deps)).payload.error, 'self_report');
});

test('the open queue groups by player, newest activity first', async () => {
  const report = (id: string, reportedId: string, minute: number): PlayerReport => ({
    id,
    reporterHandle: 'alice',
    reportedId,
    reportedHandle: `handle-${reportedId}`,
    reportedMarkedAt: null,
    reason: 'other',
    signal: null,
    details: 'text',
    games: [],
    status: 'open',
    closedByHandle: null,
    closedAt: null,
    createdAt: new Date(now.getTime() - minute * 60_000),
  });
  const { deps } = makeFake({
    listPlayerReports: async () => ({
      reports: [report('r1', 'p2', 1), report('r2', 'p1', 2), report('r3', 'p2', 3)],
      total: 3,
    }),
  });
  const { payload } = await adminListPlayerReportsForApi(null, deps);
  const players = payload.players as { playerId: string; reports: { id: string }[] }[];
  assert.deepEqual(
    players.map((player) => [player.playerId, player.reports.map((r) => r.id)]),
    [
      ['p2', ['r1', 'r3']],
      ['p1', ['r2']],
    ],
  );
  assert.equal((await adminListPlayerReportsForApi('all', deps)).payload.error, 'invalid_status');
});

test('an outcome names the reports it closes, and a mark names its refund count', async () => {
  const { deps } = makeFake({
    previewFairPlayMark: async () => ({ alreadyMarked: false, refunds: 3 }),
    markFromPlayerReports: async () => ({ ok: false, error: 'refunds_changed', refunds: 4 }),
  });
  const close = (body: Record<string, unknown>) =>
    adminClosePlayerReportsForApi('p1', body, 'admin', deps, now);
  for (const [body, error] of [
    [{ outcome: 'marked', reportIds: ['r1'] }, 'invalid_outcome'],
    [{ reportIds: ['r1'] }, 'invalid_outcome'],
    [{ outcome: 'handled' }, 'invalid_report_ids'],
    [{ outcome: 'handled', reportIds: [] }, 'invalid_report_ids'],
    [{ outcome: 'handled', reportIds: [1] }, 'invalid_report_ids'],
  ] as const) {
    assert.deepEqual(await close(body), { status: 400, payload: { error } });
  }
  assert.equal((await close({ outcome: 'handled', reportIds: ['r1'] })).status, 200);

  assert.equal((await adminMarkPreviewForApi('p1', deps)).payload.refunds, 3);
  const mark = (body: Record<string, unknown>) =>
    adminMarkFromReportsForApi('p1', body, 'admin', deps, now);
  assert.equal((await mark({ reportIds: ['r1'] })).payload.error, 'expected_refunds_required');
  assert.deepEqual(await mark({ reportIds: ['r1'], expectedRefunds: 3 }), {
    status: 409,
    payload: { error: 'refunds_changed', refunds: 4 },
  });
});

test('every admin report route refuses a visitor without an admin session', async () => {
  const previousNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    for (const [method, pathname] of [
      ['GET', '/api/admin/reports'],
      ['GET', '/api/admin/reports/p1/mark'],
      ['POST', '/api/admin/reports/p1/mark'],
      ['POST', '/api/admin/reports/p1/close'],
    ] as const) {
      const captured = { status: 0, body: '' };
      const response = {
        writeHead(status: number) {
          captured.status = status;
          return response;
        },
        end(chunk?: string) {
          captured.body += chunk ?? '';
          return response;
        },
      } as unknown as ServerResponse;
      const handled = await tryHandle(
        {},
        { method, headers: {} } as IncomingMessage,
        response,
        pathname,
        new URL(`http://test.local${pathname}`),
      );
      assert.equal(handled, true);
      assert.equal(captured.status, 403, pathname);
      assert.deepEqual(JSON.parse(captured.body), { error: 'admin_required' });
    }
  } finally {
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
  }
});
