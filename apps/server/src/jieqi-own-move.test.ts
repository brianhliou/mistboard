/**
 * The jqe-v2 stamp through the server: a perpetual check or chase loses only on
 * the offender's own move, so a game can run past a third occurrence. The room
 * replays and reconnects through it, every engine is still handed a position it
 * will search, the bots' guard follows the kernel, and nothing about a face-down
 * piece reaches a client on the way.
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { test } from 'node:test';
import {
  createInitialJieqiState,
  getJieqiLegalMoves,
  JIEQI_SPEC_ID,
  type JieqiAdjudicationRule,
  type JieqiDeal,
  type JieqiGameState,
  type JieqiMove,
  type JieqiPieceRole,
  jieqiHomeSquares,
  jieqiMoveToPikafishUci,
  jieqiPublicDeal,
  parseJieqiFen,
  pikafishUciToJieqiMove,
} from '@mistboard/game';
import {
  analyzeJieqiDecisions,
  analyzeJieqiPostgame,
  jieqiAnalysisRepetitionWindows,
  PIKAFISH_JIEQI_ANALYSIS_PROFILE,
} from './jieqi-analysis.js';
import { guardJieqiRuleEnding, jieqiRuleEndingRisk } from './jieqi-draw-guard.js';
import {
  buildJieqiAnalysisCommands,
  buildJieqiPositionCommand,
  pikaJieqiPath,
} from './jieqi-engine.js';
import { jieqiClientEventFor, jieqiPublicEvents, jieqiTenant } from './jieqi-tenant.js';
import { jieqiEngineWindowFromEvents, playJieqiEngineMoveIfReady } from './server-jieqi-engine.js';
import {
  createTenantRuntimeRoom,
  createTenantRuntimeRoomFromEvents,
  replayTenantEvents,
  tenantSnapshotPayload,
} from './variant-tenant/runtime.js';
import type { TenantRoomEvent } from './variant-tenant/tenant.js';

process.env.MISTBOARD_JIEQI_ENABLED = 'true';

type Event = TenantRoomEvent<'red' | 'black', JieqiMove, typeof JIEQI_SPEC_ID>;

// The played game of jieqi-repetition.test.ts up to Red's Ke1-d1. Black then puts
// its chariot on b2 without checking and Red makes a waiting move, so Red's king
// step, not a Black check, is what completes the first third occurrence.
const roles = (line: string) => line.split(' ') as JieqiPieceRole[];
const DEAL: JieqiDeal = {
  red: roles(
    'soldier elephant chariot soldier horse soldier cannon soldier soldier chariot horse cannon advisor elephant advisor',
  ),
  black: roles(
    'horse soldier soldier soldier chariot advisor soldier cannon cannon elephant chariot soldier advisor horse elephant',
  ),
};
const OPENING = (
  'c4-c5 c10-e8 b3-b6 i7-i6 b1-c3 h8-h1 c5-a5 b10-a8 a5-a8 a10-a8 h3-h9 h1-g1 h9-a9 a8-a4 ' +
  'a1-a4 g1-f1 i1-f1 i6-i4 e4-e5 i4-g4 d1-e2 g4-c4 c1-e3 c4-a4 e3-d3 a4-b4 e1-d1 b4-b2 b6-b7'
).split(' ');
const CYCLE = 'b2-b1 d1-d2 b1-b2 d2-d1'.split(' ');
const TO_THIRD = [...OPENING, ...CYCLE, ...CYCLE];
const LOSS = [...TO_THIRD, 'b2-b1'];
const VARIED = [...TO_THIRD, 'b2-b5', 'd1-d2'];
const uci = (token: string) => {
  const [from, to] = token.split('-');
  return jieqiMoveToPikafishUci({ from, to } as JieqiMove);
};
const toMove = (token: string) => {
  const [from, to] = token.split('-');
  return { from, to } as JieqiMove;
};

/** A game's stamp; null is a game from before stamps. */
type Stamp = JieqiAdjudicationRule | null;
const setup = (rule: Stamp, deal = DEAL) => ({
  ...deal,
  repetition: true,
  ...(rule ? { adjudicationRule: rule } : {}),
});
function log(
  line: readonly string[],
  rule: Stamp = 'jqe-v2',
  { deal = DEAL, red = 'r', black = 'b' }: { deal?: JieqiDeal; red?: string; black?: string } = {},
): Event[] {
  const roomId = 'jq_own_move';
  return [
    { type: 'room-created', at: 1, roomId, gameSpecId: JIEQI_SPEC_ID, setup: setup(rule, deal) },
    { type: 'seat-assigned', at: 2, roomId, clientId: red, seat: 'red' },
    { type: 'seat-assigned', at: 3, roomId, clientId: black, seat: 'black' },
    ...line.map(
      (token, index): Event => ({
        type: 'move-played',
        at: index + 4,
        roomId,
        color: index % 2 === 0 ? 'red' : 'black',
        move: toMove(token),
      }),
    ),
  ];
}
const stateAfter = (line: readonly string[], rule?: Stamp) =>
  replayTenantEvents(jieqiTenant, log(line, rule)).state;
const occurrences = (state: JieqiGameState) =>
  state.positionCounts![state.repetitionLog!.at(-1)!.key];

test('a new room carries the jqe-v2 stamp and tells clients so', () => {
  const created = createTenantRuntimeRoom(jieqiTenant, 'jq_stamp', { now: 1 });
  assert.ok(created.ok);
  assert.equal(created.room.projection.state.adjudicationRule, 'jqe-v2');
});

test('the room plays past a third occurrence the innocent side completed, then the offender loses', () => {
  assert.deepEqual(stateAfter(TO_THIRD).status, { type: 'playing', turn: 'black' });
  assert.equal(occurrences(stateAfter(TO_THIRD)), 3);
  const loss = { type: 'finished', winner: 'red', reason: 'chasing' };
  assert.deepEqual(stateAfter(LOSS).status, loss);
  assert.deepEqual(stateAfter(VARIED).status, { type: 'playing', turn: 'black' });
  // Stored games keep the ending they had, on Red's move.
  for (const rule of ['jqe-v1', null] as const) {
    assert.equal(stateAfter(TO_THIRD.slice(0, -1), rule).status.type, 'playing');
    assert.deepEqual(stateAfter(TO_THIRD, rule).status, loss);
    assert.deepEqual(stateAfter(LOSS, rule), stateAfter(TO_THIRD, rule));
  }
});

test('live play, event replay, the public log and a reconnect agree at every ply', () => {
  for (const line of [LOSS, VARIED]) {
    let live = jieqiTenant.rules.createInitialState('jq_own_move', setup('jqe-v2'));
    for (let ply = 1; ply <= line.length; ply++) {
      live = jieqiTenant.rules.applyMove(live, toMove(line[ply - 1]!));
      const events = log(line.slice(0, ply));
      assert.deepEqual(replayTenantEvents(jieqiTenant, events).state, live, `ply ${ply}`);
      const rebuilt = createTenantRuntimeRoomFromEvents(jieqiTenant, events);
      if (!rebuilt.ok) throw new Error(rebuilt.error);
      assert.deepEqual(rebuilt.room.projection.state, live);
      const shared = replayTenantEvents(jieqiTenant, jieqiPublicEvents(events)).state;
      assert.equal(shared.adjudicationRule, 'jqe-v2');
      assert.deepEqual(shared.status, live.status);
    }
  }
});

test('hidden info: whole payloads through a continued repetition say nothing of a face-down piece', () => {
  // Two black pieces no move of the line touches, holding different roles.
  const touched = new Set(LOSS.flatMap((token) => token.split('-')));
  const home = jieqiHomeSquares('black');
  const free = home.flatMap((square, index) => (touched.has(square) ? [] : [index]));
  const one = free[0]!;
  const two = free.find((index) => DEAL.black[index] !== DEAL.black[one])!;
  const swapped = { ...DEAL, black: [...DEAL.black] };
  [swapped.black[one], swapped.black[two]] = [DEAL.black[two]!, DEAL.black[one]!];
  const wire = (deal: JieqiDeal, ply: number, seat: 'red' | 'black' | 'spectator') => {
    const events = log(LOSS.slice(0, ply), 'jqe-v2', { deal });
    const rebuilt = createTenantRuntimeRoomFromEvents(jieqiTenant, events);
    if (!rebuilt.ok) throw new Error(rebuilt.error);
    return JSON.stringify({
      snapshot: {
        ...tenantSnapshotPayload(jieqiTenant, rebuilt.room, { id: seat, seat, solo: false }),
        serverAt: 0,
      },
      events: events.map((event, index) => jieqiClientEventFor(event, seat, index)),
    });
  };
  for (const ply of [TO_THIRD.length - 1, TO_THIRD.length])
    for (const seat of ['red', 'black', 'spectator'] as const) {
      const payload = wire(DEAL, ply, seat);
      assert.equal(payload, wire(swapped, ply, seat));
      for (const field of ['setup', 'positionCounts', 'repetitionLog', 'chase'])
        assert.equal(payload.includes(`"${field}"`), false, field);
    }
});

test('the engine window starts later once a third occurrence is played past', () => {
  const window = (line: readonly string[], rule: Stamp) =>
    jieqiEngineWindowFromEvents(log(line, rule), 'black', () => '');
  const quiet = [...OPENING.slice(-2), ...CYCLE, ...CYCLE].map(uci);
  const before = window(TO_THIRD.slice(0, -2), 'jqe-v1');
  assert.deepEqual(before.moves.slice(-quiet.length + 2), quiet.slice(0, -2));
  const old = window(TO_THIRD, 'jqe-v1');
  const cut = window(TO_THIRD, 'jqe-v2');
  assert.deepEqual(cut.gameMoves, old.gameMoves);
  assert.ok(cut.moves.length < old.moves.length);
  assert.deepEqual(cut.moves, CYCLE.concat(CYCLE).slice(1).map(uci));

  // Replayed under the engines' own rule, the cut window is a position still in
  // play, on the same board, and the offender's repeat is a loss there too.
  const parsed = parseJieqiFen(cut.fen, { rng: () => 0 });
  assert.ok(parsed.ok);
  let state: JieqiGameState = {
    ...createInitialJieqiState('engine', undefined, {
      repetition: true,
      adjudicationRule: 'jqe-v1',
    }),
    board: parsed.state.board,
    status: parsed.state.status,
    noCaptureClock: parsed.state.noCaptureClock,
  };
  const seen: Record<string, number> = {};
  const place = (at: JieqiGameState) => {
    const key = JSON.stringify([
      at.status,
      Object.entries(at.board).sort(([a], [b]) => a.localeCompare(b)),
    ]);
    seen[key] = (seen[key] ?? 0) + 1;
    return seen[key]!;
  };
  // Counted by hand: the parsed state's own bookkeeping belongs to another board.
  state = { ...state, positionCounts: undefined };
  let count = place(state);
  for (const move of cut.moves) {
    state = jieqiTenant.rules.applyMove(state, pikafishUciToJieqiMove(move)!);
    count = place(state);
  }
  assert.equal(count, 2);
  assert.equal(state.noCaptureClock, stateAfter(TO_THIRD).noCaptureClock);
  state = jieqiTenant.rules.applyMove(state, toMove(CYCLE[0]!));
  assert.equal(place(state), 3);
});

test('the engine window of a jqe-v1 or unstamped game is unchanged', () => {
  for (const rule of ['jqe-v1', null] as const)
    for (let ply = OPENING.length; ply < TO_THIRD.length; ply++) {
      const { moves } = jieqiEngineWindowFromEvents(
        log(TO_THIRD.slice(0, ply), rule),
        'black',
        () => '',
      );
      const state = stateAfter(TO_THIRD.slice(0, ply), rule);
      assert.equal(moves.length, state.repetitionLog!.length - 1);
    }
});

test('the guard keeps a move whose third occurrence the opponent completes, and drops a losing one', async () => {
  const search = { best: '', cp: 900, mate: null, depth: 9 };
  const before = stateAfter(TO_THIRD.slice(0, -2));
  const check = toMove(CYCLE[2]!);
  assert.equal(jieqiRuleEndingRisk(before, check), null);
  assert.equal(
    jieqiRuleEndingRisk(stateAfter(TO_THIRD.slice(0, -2), 'jqe-v1'), check)?.via,
    'reply',
  );
  const kept = await guardJieqiRuleEnding({
    state: before,
    search: { ...search, best: uci(CYCLE[2]!) },
    research: async () => assert.fail('nothing to avoid'),
  });
  assert.equal(kept.replaced, false);

  const at = stateAfter(TO_THIRD);
  assert.deepEqual(jieqiRuleEndingRisk(at, toMove(CYCLE[0]!)), {
    outcome: 'loss',
    reason: 'chasing',
    via: 'move',
  });
  const guarded = await guardJieqiRuleEnding({
    state: at,
    search: { ...search, best: uci(CYCLE[0]!) },
    research: async (allowed) => {
      assert.ok(!allowed.includes(uci(CYCLE[0]!)));
      return { ...search, best: allowed[0]! };
    },
  });
  assert.equal(guarded.reason, 'avoided-rule-loss');
});

test('a bot to move after a continued third occurrence plays on instead of resigning', async () => {
  const events = log(TO_THIRD, 'jqe-v2', { black: 'pikafish-jieqi-strongest' });
  const hydrated = createTenantRuntimeRoomFromEvents(jieqiTenant, events);
  if (!hydrated.ok) throw new Error(hydrated.error);
  const room = hydrated.room as unknown as Parameters<typeof playJieqiEngineMoveIfReady>[1];
  const appended: Event[] = [];
  const ctx = {
    appendEvent: async (_room: unknown, event: Event) => appended.push(event),
    broadcastEventAppended: () => {},
  } as unknown as Parameters<typeof playJieqiEngineMoveIfReady>[0];
  const asked: number[] = [];
  await playJieqiEngineMoveIfReady(ctx, room, async (_engine, _fen, opts) => {
    asked.push(opts.moves?.length ?? 0);
    // The bot first wants its perpetual; the guard must talk it out of the loss.
    return { best: opts.searchMoves?.[0] ?? uci(CYCLE[0]!), cp: 900, mate: null, depth: 9 };
  });
  assert.deepEqual(asked, [7, 7]);
  const played = appended.find((event) => event.type === 'move-played');
  assert.ok(played?.type === 'move-played', JSON.stringify(appended));
  assert.notDeepEqual(played.move, toMove(CYCLE[0]!));
});

test('analysis of a game that ran past a third occurrence grades every ply', async () => {
  const moves = VARIED.map(toMove);
  const deal = jieqiPublicDeal(DEAL, moves);
  const rules = { repetition: true, adjudicationRule: 'jqe-v2' } as const;
  const sent: number[] = [];
  const result = await analyzeJieqiPostgame(
    moves,
    deal,
    async (state, window) => {
      assert.equal(state.status.type, 'playing');
      sent.push(window.moves.length);
      return { cp: 15, mate: null, best: jieqiMoveToPikafishUci(getJieqiLegalMoves(state)[0]!) };
    },
    undefined,
    PIKAFISH_JIEQI_ANALYSIS_PROFILE,
    rules,
  );
  assert.equal(result.plies.length, moves.length + 1);
  assert.ok(result.plies.every((ply) => ply.cp === 15));
  // The cut begins two plies ahead of the continued occurrence, so the innocent
  // side's completing move is not graded as an instant win.
  const windows = jieqiAnalysisRepetitionWindows(moves, deal, rules);
  assert.deepEqual(
    [-2, -1, 0].map((offset) => windows[TO_THIRD.length + offset]!.moves.length),
    [5, 6, 7],
  );
  const decisions = await analyzeJieqiDecisions(
    moves,
    deal,
    { multiPv: async () => [], evalPosition: async () => ({ cp: 25, mate: null }) },
    undefined,
    PIKAFISH_JIEQI_ANALYSIS_PROFILE,
    rules,
  );
  assert.ok(decisions.length > 0);
});

test('Pikafish is told jqe-v1 for a jqe-v2 game: it silently ignores a name it does not know', () => {
  for (const [rule, option] of [
    [undefined, 'legacy'],
    ['jqe-v1', 'jqe-v1'],
    ['jqe-v2', 'jqe-v1'],
  ] as const)
    assert.ok(
      buildJieqiAnalysisCommands('fen', {
        nodes: 1,
        movetimeMs: 1,
        ...(rule ? { adjudicationRule: rule } : {}),
      }).includes(`setoption name Jieqi Rule value ${option}`),
    );
});

// Opt in with MISTBOARD_TEST_JIEQI_NATIVE=1, as jieqi-engine-native.test.ts does.
test('pinned binary: refuses the whole history past a third occurrence, searches the cut one', {
  skip: process.env.MISTBOARD_TEST_JIEQI_NATIVE !== '1',
  timeout: 30_000,
}, async () => {
  const bestmove = (position: string) =>
    new Promise<string>((resolve, reject) => {
      const engine = spawn(pikaJieqiPath());
      let out = '';
      engine.on('error', reject);
      engine.stdout.on('data', (chunk) => {
        out += chunk;
        const best = /^bestmove (\S+)/m.exec(out)?.[1];
        if (!best) return;
        engine.kill();
        resolve(best);
      });
      engine.stdin.write(
        `uci\nsetoption name Jieqi Rule value jqe-v1\nisready\n${position}\ngo depth 8 movetime 2000\n`,
      );
    });
  const whole = jieqiEngineWindowFromEvents(log(TO_THIRD, 'jqe-v1'), 'black', () => '');
  assert.equal(await bestmove(buildJieqiPositionCommand(whole.fen, whole.moves)), '0000');
  const cut = jieqiEngineWindowFromEvents(log(TO_THIRD), 'black', () => '');
  const best = await bestmove(buildJieqiPositionCommand(cut.fen, cut.moves));
  assert.ok(
    getJieqiLegalMoves(stateAfter(TO_THIRD)).some((m) => jieqiMoveToPikafishUci(m) === best),
  );
});
