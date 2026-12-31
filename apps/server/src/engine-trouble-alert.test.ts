/**
 * An engine that lets a game down sends an email, in every game.
 *
 * Its own file because `engine-alert-email.ts` reads its config at module load:
 * the env has to be set before the first import, and node's test runner gives
 * each file its own process. Every planted failure below runs the real path.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import {
  createGoState,
  type GoMove,
  goBotEngineId,
  parseGoMove,
  playGoMove,
} from '@mistboard/game';

process.env.RESEND_API_KEY = 'test-key-not-a-secret';
process.env.MISTBOARD_ALERT_EMAIL_FROM = 'ops@example.test';
process.env.MISTBOARD_ALERT_EMAIL_TO = 'oncall@example.test';
process.env.MISTBOARD_GO_ENABLED = 'true';

const { attemptErrorText, engineTroubleAlert, reportEngineTrouble, stopEngineTroubleEmails } =
  await import('./engine-trouble-alert.js');
const { GoKatagoProvider, GoKatagoUnavailableError, searchGoBotMove } = await import(
  './go-katago-engine.js'
);
const { readGoDeadStones } = await import('./go-dead-stones.js');
const { goBotSearchWorker } = await import('./go-bot-search-worker.js');
const { goTenant } = await import('./go-tenant.js');
const { scheduleGoBotMove } = await import('./server-go-bots.js');
const { gomokuTenant } = await import('./gomoku-tenant.js');
const { playGomokuEngineMoveIfReady, scheduleGomokuEngineMove } = await import(
  './gomoku-engine.js'
);
const { enqueueAnalysisJob, resetAnalysisJobsForTests } = await import('./game-analysis-jobs.js');
const { appendTenantRuntimeEvent, createTenantRuntimeRoom } = await import(
  './variant-tenant/runtime.js'
);

type Email = { subject: string; text: string };

/** Capture the emails a test sends. The 10-minute throttle spans the file, so
 * each test uses a failure kind no other test does. */
function inbox(t: TestContext): { emails: Email[]; settled: (count: number) => Promise<void> } {
  const emails: Email[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    assert.ok(String(input).startsWith('https://api.resend.com/'), 'only the email API is called');
    emails.push(JSON.parse(String(init?.body)) as Email);
    return new Response('{}', { status: 200 });
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = realFetch;
  });
  return {
    emails,
    // Wait for the fire-and-forget sends, then long enough to catch an extra one.
    settled: async (count) => {
      const deadline = Date.now() + 5_000;
      while (emails.length < count && Date.now() < deadline) await sleep(5);
      await sleep(30);
      assert.equal(emails.length, count);
    },
  };
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** KataGo that dies as it starts. */
const brokenKatago = () =>
  new GoKatagoProvider(new Set(['small', 'large', 'human', 'kata9x9']), (_net, handlers) => {
    setImmediate(() => handlers.onExit('exited 1'));
    return { write() {}, kill() {}, setActive() {} };
  });

function goAfter(...moves: string[]) {
  let state = createGoState({ size: 9, komi: 7.5 });
  for (const text of moves) {
    const played = playGoMove(state, parseGoMove(text, 9) as GoMove);
    assert.ok(played.ok);
    state = played.state;
  }
  return state;
}

/** A seated room on the tenant runtime: the bot has `botSeat` and is to move. */
function botRoom<T>(tenant: T, id: string, botId: string, botSeat: string, human: string) {
  const created = createTenantRuntimeRoom(tenant as never, id, {
    now: Date.now(),
    timeControl: { initialMs: 60_000, incrementMs: 1_000 },
  } as never);
  assert.ok(created.ok);
  const room = created.room as never as {
    id: string;
    events: Array<{ type: string }>;
    engineTimer: NodeJS.Timeout | null;
  };
  const append = (event: unknown) =>
    appendTenantRuntimeEvent(tenant as never, room as never, event as never);
  for (const [seat, clientId] of [
    [botSeat, botId],
    [human, 'human'],
  ])
    append({ type: 'seat-assigned', roomId: id, at: Date.now(), seat, clientId });
  const ctx = {
    appendEvent: async (_room: unknown, event: unknown) => append(event),
    broadcastEventAppended: () => {},
  };
  return { room: room as never, events: room.events, ctx: ctx as never };
}

const failingCtx = {
  appendEvent: async () => {
    throw new Error('planted: the event writer is down');
  },
  broadcastEventAppended: () => {},
} as never;

test('Go: KataGo failing a move twice fails closed, with no TypeScript move', async () => {
  let tsCalls = 0;
  await assert.rejects(
    searchGoBotMove(goAfter('C3', 'pass'), { level: 8, seed: 1, timeMs: 1_000 } as never, {
      provider: brokenKatago(),
      search: async () => {
        tsCalls += 1;
        return { move: parseGoMove('E5', 9), resign: false, info: {} } as never;
      },
      roomId: 'go_move',
    }),
    (error: unknown) =>
      error instanceof GoKatagoUnavailableError &&
      /exited 1; retry: .*exited 1/.test(error.message),
  );
  assert.equal(tsCalls, 0);
});

// This server has no KataGo binary or nets, so every KataGo level fails closed.
test('Go: a KataGo level that cannot open the game aborts it and emails', async (t) => {
  const mail = inbox(t);
  const { room, events, ctx } = botRoom(
    goTenant,
    'go_kata_abort',
    goBotEngineId(8),
    'black',
    'white',
  );
  scheduleGoBotMove(ctx, room);
  await mail.settled(1);
  assert.match(mail.emails[0]!.text, /go_katago_failed_closed/);
  assert.match(mail.emails[0]!.text, /go_kata_abort/);
  assert.equal(events.at(-1)?.type, 'game-aborted');
  assert.equal((events.at(-1) as { reason?: string }).reason, 'engine-unavailable');
  assert.equal(events.filter((event) => event.type === 'move-played').length, 0);
});

test('Go: a KataGo level that fails later in the game forfeits its seat and emails', async (t) => {
  const mail = inbox(t);
  const { room, events, ctx } = botRoom(
    goTenant,
    'go_kata_forfeit',
    goBotEngineId(6),
    'white',
    'black',
  );
  const at = Date.now();
  for (const [color, text] of [
    ['black', 'E5'],
    ['white', 'C3'],
    ['black', 'G7'],
  ] as const)
    await (ctx as { appendEvent: (room: unknown, event: unknown) => Promise<number> }).appendEvent(
      room,
      { type: 'move-played', at, roomId: 'go_kata_forfeit', color, move: parseGoMove(text, 9) },
    );
  scheduleGoBotMove(ctx, room);
  await mail.settled(1);
  assert.match(mail.emails[0]!.text, /go_katago_failed_closed/);
  assert.match(mail.emails[0]!.text, /go_kata_forfeit/);
  assert.equal(events.at(-1)?.type, 'seat-forfeited');
  assert.equal((events.at(-1) as { color?: string }).color, 'white');
  assert.equal(events.filter((event) => event.type === 'move-played').length, 3);
});

test('Go: KataGo failing to read dead stones emails, and the estimate stands', async (t) => {
  const mail = inbox(t);
  const ended = goAfter('C3', 'G7', 'pass', 'pass');
  assert.equal(
    await readGoDeadStones(ended, { provider: brokenKatago(), roomId: 'go_dead' }),
    null,
  );
  await mail.settled(1);
  assert.match(mail.emails[0]!.text, /go_katago_dead_fallback/);
  assert.match(mail.emails[0]!.text, /go_dead/);
});

test('Go: level 1 is KataGo too, so without KataGo the simpler search is never asked', async (t) => {
  const mail = inbox(t);
  const search = t.mock.method(goBotSearchWorker, 'search', async () => {
    throw new Error('planted: the TypeScript search must not run');
  });
  const { room, events, ctx } = botRoom(goTenant, 'go_level1', goBotEngineId(1), 'black', 'white');
  scheduleGoBotMove(ctx, room);
  await mail.settled(1);
  assert.match(mail.emails[0]!.text, /go_katago_failed_closed/);
  assert.equal(search.mock.callCount(), 0);
  assert.equal(events.at(-1)?.type, 'game-aborted');
});

test('a bot turn that throws emails that the bot may be stuck', async (t) => {
  const mail = inbox(t);
  const { room } = botRoom(gomokuTenant, 'gomoku_stuck', 'rapfi-level-1', 'black', 'white');
  // The deal is random and some openings hold h8, so play a point that is empty:
  // an illegal move would end the game and send that email as well.
  scheduleGomokuEngineMove(failingCtx, room, async (state) => {
    const empty = state.board.indexOf(null);
    return {
      to: `${String.fromCharCode(97 + (empty % 15))}${Math.floor(empty / 15) + 1}`,
    } as never;
  });
  await mail.settled(1);
  assert.match(mail.emails[0]!.text, /gomoku_engine_move_failure/);
  assert.match(mail.emails[0]!.text, /gomoku_stuck/);
  assert.match(mail.emails[0]!.text, /planted/);
});

test('a game the engine ended emails once per game', async (t) => {
  const mail = inbox(t);
  for (const id of ['gomoku_void_a', 'gomoku_void_b']) {
    const { room, events, ctx } = botRoom(gomokuTenant, id, 'rapfi-level-1', 'black', 'white');
    await playGomokuEngineMoveIfReady(ctx, room, async () => {
      throw new Error('planted: no engine');
    });
    assert.equal(events.at(-1)?.type, 'seat-forfeited');
  }
  await mail.settled(2);
  assert.match(mail.emails[0]!.text, /gomoku_engine_failed_closed/);
  assert.match(mail.emails[0]!.text, /planted: no engine/);
  assert.match(mail.emails[1]!.text, /gomoku_void_b/);
});

test('a failed game review emails as a warning', async (t) => {
  t.after(resetAnalysisJobsForTests);
  const mail = inbox(t);
  enqueueAnalysisJob({
    variant: 'xiangqi',
    roomId: 'review_room',
    kind: 'analysis',
    accountId: 'a',
    run: async () => {
      throw new Error('planted: the sweep died');
    },
  });
  await mail.settled(1);
  assert.match(mail.emails[0]!.text, /analysis_job_failed/);
  assert.match(mail.emails[0]!.text, /warning/i);
});

test('an outage across many games is one email per kind of failure', async (t) => {
  const mail = inbox(t);
  for (let i = 0; i < 20; i += 1)
    reportEngineTrouble({
      kind: 'planted_outage',
      variant: 'go',
      effect: 'weaker-answer',
      roomId: `room_${i}`,
      error: 'KataGo large exited 1',
    });
  reportEngineTrouble({
    kind: 'planted_second_kind',
    variant: 'go',
    effect: 'weaker-answer',
    error: 'x',
  });
  await mail.settled(2);
});

test('a server shutting down logs but does not email', async (t) => {
  const mail = inbox(t);
  t.after(() => stopEngineTroubleEmails(false));
  stopEngineTroubleEmails();
  reportEngineTrouble({ kind: 'k', variant: 'go', effect: 'bot-stuck', error: 'x' });
  await mail.settled(0);
});

test('severity follows what happened to the player', () => {
  const of = (effect: Parameters<typeof engineTroubleAlert>[0]['effect']) =>
    engineTroubleAlert({ kind: 'k', variant: 'v', effect, roomId: 'r', error: 'x'.repeat(900) });
  assert.equal(of('game-ended').severity, 'critical');
  assert.equal(of('bot-stuck').severity, 'critical');
  assert.equal(of('weaker-answer').severity, 'warning');
  assert.equal(of('review-failed').severity, 'warning');
  // room_id splits the throttle per game, so only a game that ended carries it.
  assert.equal(of('game-ended').room_id, 'r');
  assert.equal(of('bot-stuck').room_id, undefined);
  assert.equal(of('bot-stuck').example_room_id, 'r');
  assert.equal(String(of('bot-stuck').error).length, 500);
});

test('the retry loop says why it gave up', () => {
  const attempt = { attempt: 1, uci: null, error: null, reason: null };
  assert.equal(attemptErrorText([]), 'the engine was never asked');
  assert.equal(attemptErrorText([attempt]), 'no move returned (attempt 1)');
  assert.equal(attemptErrorText([{ ...attempt, uci: 'a1' }]), 'illegal move a1 (attempt 1)');
  assert.equal(attemptErrorText([attempt, { ...attempt, error: 'gone' }]), 'gone (attempt 2)');
});

// ── The guard: a new game cannot add a silent engine failure ────────────────

/** Log kinds that mean an engine let a game down. Blind spot: a failure logged
 * under a name outside this pattern; the timer check below is the backstop. */
const TROUBLE_KIND = /_(move_failure|fallback|failed_closed|search_failed|job_failed)$/;

/** Logged without an email of their own, each for a stated reason. */
const LOG_ONLY: Record<string, string> = {
  engine_move_failure: 'room-manager.ts forfeits right after, and the forfeit emails',
  dark_chess_analysis_job_failed: 'the caller fails the review job, which emails',
  engine_analysis_job_failed:
    'the web service reads the failed job and fails its review job, which emails',
};

function silentFailures(source: string): string[] {
  const found: string[] = [];
  for (const match of source.matchAll(
    /logger\.(?:error|warn|info)\(\s*\{[^{}]*?kind:\s*'([^']+)'/g,
  )) {
    const kind = match[1]!;
    if (TROUBLE_KIND.test(kind) && !(kind in LOG_ONLY)) found.push(kind);
  }
  if (/engineTimer = setTimeout/.test(source) && !/effect: 'bot-stuck'/.test(source))
    found.push('schedules a bot without reporting a stuck one');
  return found;
}

test('every server file reports its engine failures by email', () => {
  const root = path.resolve(import.meta.dirname, '../src');
  let reporters = 0;
  for (const name of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
    if (!name.endsWith('.ts') || name.endsWith('.test.ts')) continue;
    const source = readFileSync(path.join(root, name), 'utf8');
    assert.deepEqual(silentFailures(source), [], `${name}: use reportEngineTrouble`);
    if (source.includes('reportEngineTrouble(')) reporters += 1;
  }
  assert.ok(reporters > 15, 'the scan read the real sources');
});

test('the guard catches a planted silent failure', () => {
  assert.deepEqual(
    silentFailures(
      "logger.warn(\n  { kind: 'newgame_engine_fallback', room_id: room.id },\n  'x');",
    ),
    ['newgame_engine_fallback'],
  );
  assert.deepEqual(silentFailures('room.engineTimer = setTimeout(() => play().catch(noop), 0);'), [
    'schedules a bot without reporting a stuck one',
  ]);
});
