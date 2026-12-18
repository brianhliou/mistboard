import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  applyJungleMove,
  createInitialJungleState,
  engineUciToJungleMove,
  type JungleGameState,
  jungleStateToEngineFen,
} from '@mistboard/game';
import {
  jungleMoveAllowsRepetitionDraw,
  KATAGO_JUNGLE_ENGINE_ID,
  KATAGO_JUNGLE_TIER_LIST,
  katagoJungleConfigPath,
  katagoJungleMove,
  katagoJungleTierFor,
  katagoMoveCommands,
  katagoMoveFromReplies,
  katagoNoCaptureLimit,
  katagoReplayFromHistory,
  katagoStageSeconds,
  katagoWinChance,
  parseKatagoGenmoveAnalyze,
} from './jungle-katago-engine.js';
import type { KatagoJungleSession } from './jungle-katago-session.js';

test('the move is the last two vertex replies, mirrored back into our coordinates', () => {
  // A real transcript: two parameter acknowledgements and a setfen, all empty,
  // then the piece and the square. G5 -> D5 there is a5 -> d5 here, the sideways
  // tiger jump from match game 67.
  assert.equal(katagoMoveFromReplies(['= ', '= ', '= ', '= G5', '= D5']), 'a5d5');
  assert.equal(katagoMoveFromReplies(['= ', '= A1', '= B1']), 'g1f1');
});

test('a pass, a resignation or an error is no move rather than a guess', () => {
  // The engine answers "pass" or "resign" at a terminal, and "?" on a refusal.
  // Half a move is the dangerous case: one vertex and one word would become a
  // plausible-looking move if the parser took whatever it could find.
  for (const replies of [
    ['= ', '= pass'],
    ['= ', '= resign', '= resign'],
    ['? illegal move'],
    ['= ', '= G5'],
    // Stage two answered "pass": in this engine that forfeits the move, and the
    // earlier vertex must not be paired with an older one to make a move.
    ['= ', '= C3', '= D3', '= ', '= G1', '= pass', '= '],
    ['= ', '= G1', '? illegal move'],
    [],
  ]) {
    assert.equal(katagoMoveFromReplies(replies), null, JSON.stringify(replies));
  }
});

test('an out-of-board vertex is refused, not wrapped around', () => {
  // The board is 7 wide; H and rank 0 do not exist. A lenient parse would map
  // them onto a real square and hand the guard a legal-looking wrong move.
  assert.equal(katagoMoveFromReplies(['= H1', '= A1']), null);
  assert.equal(katagoMoveFromReplies(['= A0', '= A1']), null);
});

test('the shipped tier is the measured one, and it is the only one a room can take', () => {
  // 150 visits scored 0.690 against MistyJungle over 50 games; 6 s is the ceiling
  // the prod box needs for it (see the file header). If either moves, the bot is
  // not the engine the challenge was settled against.
  const tier = katagoJungleTierFor(KATAGO_JUNGLE_ENGINE_ID);
  assert.ok(tier);
  assert.equal(tier.visits, 150);
  assert.equal(tier.movetimeCapMs, 6_000);
  assert.equal(KATAGO_JUNGLE_TIER_LIST.length, 1);
  assert.equal(KATAGO_JUNGLE_ENGINE_ID, 'katago-jungle');
  assert.equal(katagoJungleTierFor('katago-jungle-level-1'), null);
  assert.equal(katagoJungleTierFor(undefined), null);
});

test('the move budget is split across the two stages after the startup reserve', () => {
  // 6 s ceiling: 1 s to start and load the net, 2.5 s per stage.
  assert.equal(katagoStageSeconds(6_000), 2.5);
  assert.equal(katagoStageSeconds(4_000), 1.5);
  // Under clock pressure each stage still gets enough search to answer with a
  // square: a handful of visits can answer "pass", which forfeits.
  assert.equal(katagoStageSeconds(50), 0.3);
  assert.equal(katagoStageSeconds(1_200), 0.3);
});

test('one move wipes the last, then budget, rules, no-capture count, position and two analysed genmoves, in KataGo terms', () => {
  // Our start position, red to move: the mirrored board, side 'w' for setfen and
  // 'b' for genmove (jungle-katago-gtp.ts explains the asymmetry). The process is
  // shared, so every move first clears the board, its history and the search
  // tree, and sets the whole position; nothing carries over from another game.
  const start = 't5l/1c3d1/e1w1p1r/7/7/7/R1P1W1E/1D3C1/L5T r 0 1';
  const base = { visits: 150, movetimeCapMs: 6_000, noCaptureLimit: 200 };
  assert.deepEqual(katagoMoveCommands(start, 'red', base), [
    'clear_board',
    'clear_cache',
    'kata-set-param maxVisits 150',
    'kata-set-param maxTime 2.500',
    // The patched build's third-occurrence draw (katago-jungle.patch). It and
    // `mc` rebuild the engine's position, so both come before setfen.
    'kata-set-rule repetitiondraw 3',
    'mc 200',
    'setfen l5t/1d3c1/r1j1w1e/7/7/7/E1W1J1R/1C3D1/T5L w',
    'kata-genmove_analyze b',
    'kata-genmove_analyze b',
  ]);
  assert.equal(
    katagoMoveCommands(start.replace(' r ', ' b '), 'black', base)[7],
    'kata-genmove_analyze w',
  );
  // The repetition re-search bars a piece at the root of stage one only, in
  // KataGo's mirrored vertices (our a1 is its G1).
  assert.equal(
    katagoMoveCommands(start, 'red', { ...base, avoidFrom: ['a1'] })[7],
    'kata-genmove_analyze b avoid b G1 1',
  );
  // Moves replayed after the position go between setfen and the genmoves, one
  // `play` per stage, in the colour genmove uses for that side.
  assert.deepEqual(
    katagoMoveCommands(start, 'black', {
      ...base,
      replay: [{ mover: 'red', from: 'a3', to: 'a4' }],
    }).slice(6),
    [
      'setfen l5t/1d3c1/r1j1w1e/7/7/7/E1W1J1R/1C3D1/T5L w',
      'play b G3',
      'play b G4',
      'kata-genmove_analyze w',
      'kata-genmove_analyze w',
    ],
  );
  // A move that waited for the process (here a cold start) gets stages fitted
  // to what is left, never more than the ceiling split nor less than 300 ms.
  assert.equal(
    katagoMoveCommands(start, 'red', { ...base, movetimeCapMs: 2_450, waitedMs: 1_200 })[3],
    'kata-set-param maxTime 0.500',
  );
  assert.equal(
    katagoMoveCommands(start, 'red', { ...base, movetimeCapMs: 2_450, waitedMs: 0 })[3],
    'kata-set-param maxTime 0.725',
  );
  assert.equal(
    katagoMoveCommands(start, 'red', { ...base, movetimeCapMs: 1_000, waitedMs: 900 })[3],
    'kata-set-param maxTime 0.300',
  );
});

test('the seat config keeps the rules and search the challenge was played under', () => {
  // The kernel governs repetition and the 200-ply rule only if KataGo does not
  // adjudicate first; the search keys are the ones both matches ran (#434).
  const cfg = readFileSync(katagoJungleConfigPath(), 'utf8');
  const value = (key: string) => new RegExp(`^${key}\\s*=\\s*(\\S+)`, 'm').exec(cfg)?.[1];
  assert.equal(value('loopRule'), 'NONE');
  assert.equal(value('drawJudgeRule'), 'DRAW');
  assert.equal(value('scoringRule'), '0');
  assert.equal(value('cpuctExploration'), '0.5');
  assert.equal(value('useGraphSearch'), 'true');
  assert.equal(value('allowResignation'), 'false');
  assert.equal(value('ponderingEnabled'), 'false');
  assert.equal(value('maxVisits'), String(katagoJungleTierFor(KATAGO_JUNGLE_ENGINE_ID)?.visits));
  // No log directory: the shared process would grow one file without bound.
  assert.equal(value('logDir'), undefined);
  assert.equal(value('logFile'), undefined);
});

// A kata-genmove_analyze reply as the engine prints it: every root candidate on
// one info line, then the move it played.
// This fork prints the draw rate in percent where Go KataGo prints scoreMean.
function analyzeReply(
  play: string,
  candidates: ([string, number, number] | [string, number, number, number])[],
): string {
  const info = candidates
    .map(
      ([vertex, visits, winrate, draw = 0], order) =>
        `info move ${vertex} visits ${visits} edgeVisits ${visits} utility 0.1 winrate ${winrate} scoreMean ${draw} scoreStdev 0 scoreLead ${draw} scoreSelfplay 50 prior 0.2 lcb ${winrate} utilityLcb 0.1 weight ${visits} order ${order} pv ${vertex}`,
    )
    .join(' ');
  return `=\n${info}\nplay ${play}`;
}

test('an analysed genmove yields its move and its candidates with their win estimates', () => {
  const reply = analyzeReply('D5', [
    ['D5', 120, 0.81, 40],
    ['F5', 20, 0.6],
    ['pass', 0, 0.1],
  ]);
  const parsed = parseKatagoGenmoveAnalyze(reply);
  assert.equal(parsed.play, 'D5');
  assert.deepEqual(
    parsed.candidates.map((c) => [c.vertex, c.visits, c.winrate, c.drawrate, c.order]),
    [
      ['D5', 120, 0.81, 0.4, 0],
      ['F5', 20, 0.6, 0, 1],
      ['pass', 0, 0.1, 0, 2],
    ],
  );
  // 81% with 40% draws is a 61% chance of winning outright.
  assert.ok(Math.abs(katagoWinChance(parsed.candidates[0]!) - 0.61) < 1e-9);
  assert.equal(katagoMoveFromReplies(['= ', analyzeReply('G5', [['G5', 1, 0.5]]), reply]), 'a5d5');
  assert.equal(
    katagoMoveFromReplies(['= ', analyzeReply('G5', [['G5', 1, 0.5]]), '=\n\nplay pass']),
    null,
  );
  assert.deepEqual(parseKatagoGenmoveAnalyze('? unknown command'), { play: null, candidates: [] });
});

// Our start position after red's rat steps a3a4, then black's lion and
// red's dog shuffle g9g8 b2c2 g8g9 c2b2 ...: the position after a3a4 recurs
// every four plies, so red's dog stepping back to b2 is its third occurrence.
const SHUFFLE = ['a3a4', 'g9g8', 'b2c2', 'g8g9', 'c2b2', 'g9g8', 'b2c2', 'g8g9'];

function replay(moves: readonly string[]): JungleGameState {
  let state = createInitialJungleState('katago-repetition');
  for (const uci of moves) {
    const move = engineUciToJungleMove(uci);
    assert.ok(move, uci);
    const next = applyJungleMove(state, move);
    assert.notEqual(next, state, `illegal ${uci}`);
    state = next;
  }
  return state;
}

test('a repetition draw is counted by the kernel, one ply or two ahead', () => {
  // Red to move with the dog on c2: c2b2 is the third occurrence.
  const third = replay(SHUFFLE);
  assert.equal(third.status.type, 'playing');
  assert.equal(jungleMoveAllowsRepetitionDraw(third, 'c2b2'), true);
  assert.equal(jungleMoveAllowsRepetitionDraw(third, 'c2d2'), false);
  // Black to move one ply earlier: g8g9 is only the second occurrence, but it
  // hands red c2b2, the third. A guard that looked one ply ahead misses this,
  // and most of the bot's repetition draws were completed by its opponent.
  const second = replay(SHUFFLE.slice(0, -1));
  assert.equal(jungleMoveAllowsRepetitionDraw(second, 'g8g9'), true);
  // Earlier in the shuffle nothing is drawable yet.
  assert.equal(jungleMoveAllowsRepetitionDraw(replay(SHUFFLE.slice(0, 3)), 'g8g9'), false);
});

// A stand-in for the shared process: answers each request with the next
// scripted pair of analysed stages and records what it was asked.
function scriptedSession(stages: [string, string][]): {
  session: KatagoJungleSession;
  sent: string[][];
} {
  const sent: string[][] = [];
  const session = {
    request: async (plan: (ctx: { warm: boolean; waitedMs: number }) => { commands: string[] }) => {
      const { commands } = plan({ warm: true, waitedMs: 0 });
      sent.push(commands);
      const pair = stages.shift();
      assert.ok(pair, 'more requests than scripted');
      return {
        replies: [...commands.slice(0, -2).map(() => '='), ...pair],
        warm: true,
        waitedMs: 0,
        totalMs: 100,
        queuedMs: 0,
        startMs: 0,
        restart: false,
      };
    },
  } as unknown as KatagoJungleSession;
  return { session, sent };
}

// KataGo's mirror of our files: our a..g are its G..A.
const k = (square: string) => `${'GFEDCBA'['abcdefg'.indexOf(square[0]!)]}${square.slice(1)}`;

test('ahead, the bot steps around a third repetition with the same piece', async () => {
  const state = replay(SHUFFLE);
  const { session, sent } = scriptedSession([
    [
      analyzeReply(k('c2'), [[k('c2'), 140, 0.8]]),
      analyzeReply(k('b2'), [
        [k('b2'), 100, 0.81],
        [k('d2'), 30, 0.74],
        [k('c1'), 10, 0.7],
      ]),
    ],
  ]);
  const result = await katagoJungleMove(jungleStateToEngineFen(state), 'red', {
    session,
    state,
  });
  assert.equal(result.best, 'c2d2');
  assert.equal(result.winrate, 0.74);
  assert.deepEqual(result.repetition, { avoided: 'c2b2', avoidedWinrate: 0.81, outcome: 'square' });
  assert.equal(sent.length, 1);
});

test('ahead with no other square for the piece, the bot searches again without it', async () => {
  const state = replay(SHUFFLE);
  const { session, sent } = scriptedSession([
    [
      analyzeReply(k('c2'), [[k('c2'), 140, 0.8]]),
      analyzeReply(k('b2'), [
        [k('b2'), 140, 0.81],
        [k('d2'), 0, 0.9],
      ]),
    ],
    // 0.75 is within KATAGO_REPETITION_MAX_DROP of the avoided 0.81.
    [analyzeReply(k('a1'), [[k('a1'), 140, 0.75]]), analyzeReply(k('a2'), [[k('a2'), 140, 0.75]])],
  ]);
  const result = await katagoJungleMove(jungleStateToEngineFen(state), 'red', {
    session,
    state,
  });
  assert.equal(result.best, 'a1a2');
  assert.equal(result.repetition?.outcome, 'piece');
  assert.equal(sent.length, 2);
  assert.equal(sent[1]?.[7], `kata-genmove_analyze b avoid b ${k('c2')} 1`);
  assert.equal(result.elapsedMs, 200);
});

test('ahead in a draw-heavy position, the bot still steps around a third repetition', async () => {
  // Game 17 of the 2026-12-16 match, ply 82: scored 0.607 with 75% draws, so
  // the outright win chance is only 23%, yet a loss is 2%. The old gate (win
  // chance above 0.5) let Misty complete the repetition here.
  const state = replay(SHUFFLE);
  const { session } = scriptedSession([
    [
      analyzeReply(k('c2'), [[k('c2'), 140, 0.607, 75]]),
      analyzeReply(k('b2'), [
        [k('b2'), 140, 0.607, 75],
        [k('d2'), 30, 0.594, 76],
      ]),
    ],
  ]);
  const result = await katagoJungleMove(jungleStateToEngineFen(state), 'red', {
    session,
    state,
  });
  assert.equal(result.best, 'c2d2');
  assert.equal(result.repetition?.outcome, 'square');
});

test('level or behind, the bot takes the repetition draw', async () => {
  const state = replay(SHUFFLE);
  for (const [winrate, draw] of [
    [0.3, 0],
    // Level: 52% only because 99% of the games are draws, half-counted. Its
    // chance of winning outright is 2.5%, so a draw is no loss.
    [0.52, 99],
  ] as const) {
    const { session, sent } = scriptedSession([
      [
        analyzeReply(k('c2'), [[k('c2'), 140, winrate, draw]]),
        analyzeReply(k('b2'), [
          [k('b2'), 140, winrate, draw],
          [k('d2'), 10, 0.51, 99],
        ]),
      ],
    ]);
    const result = await katagoJungleMove(jungleStateToEngineFen(state), 'red', {
      session,
      state,
    });
    assert.equal(result.best, 'c2b2');
    assert.equal(result.repetition, null);
    assert.equal(sent.length, 1);
  }
});

test('ahead, the bot keeps a repeat only when every alternative scores no better than a draw', async () => {
  const state = replay(SHUFFLE);
  const { session } = scriptedSession([
    [
      analyzeReply(k('c2'), [[k('c2'), 140, 0.8]]),
      analyzeReply(k('b2'), [
        [k('b2'), 140, 0.81],
        [k('d2'), 10, 0.4],
      ]),
    ],
    [analyzeReply(k('a1'), [[k('a1'), 140, 0.45]]), analyzeReply(k('a2'), [[k('a2'), 140, 0.45]])],
  ]);
  const result = await katagoJungleMove(jungleStateToEngineFen(state), 'red', {
    session,
    state,
  });
  assert.equal(result.best, 'c2b2');
  assert.equal(result.repetition?.outcome, 'kept');
  // Nothing scored above a draw, so nothing was refused for the margin.
  assert.equal(result.repetition?.refused, undefined);
});

test('far ahead, the bot keeps a repeat rather than drop to a much worse square (rerun game 4)', async () => {
  // 2026-12-17 rerun, game 4: the guard avoided a 0.9993 repeat with the same
  // piece's 0.5275 square and lost. The barred-piece search finds nothing close
  // either, so the repeat stands and the record names what was refused.
  const state = replay(SHUFFLE);
  const { session, sent } = scriptedSession([
    [
      analyzeReply(k('c2'), [[k('c2'), 140, 0.9993]]),
      analyzeReply(k('b2'), [
        [k('b2'), 140, 0.9993],
        [k('d2'), 30, 0.5275],
      ]),
    ],
    [analyzeReply(k('a1'), [[k('a1'), 140, 0.51]]), analyzeReply(k('a2'), [[k('a2'), 140, 0.51]])],
  ]);
  const result = await katagoJungleMove(jungleStateToEngineFen(state), 'red', {
    session,
    state,
  });
  assert.equal(result.best, 'c2b2');
  assert.equal(result.winrate, 0.9993);
  assert.deepEqual(result.repetition, {
    avoided: 'c2b2',
    avoidedWinrate: 0.9993,
    outcome: 'kept',
    refused: { move: 'c2d2', winrate: 0.5275 },
  });
  assert.equal(sent.length, 2);
});

test('far ahead with no time to search again, the bot keeps a repeat over a worse square (rerun game 8)', async () => {
  // 2026-12-17 rerun, game 8: a 0.9912 repeat became a 0.7139 square and lost.
  // A budget under the re-search minimum isolates the same-piece path.
  const state = replay(SHUFFLE);
  const { session, sent } = scriptedSession([
    [
      analyzeReply(k('c2'), [[k('c2'), 140, 0.9912]]),
      analyzeReply(k('b2'), [
        [k('b2'), 140, 0.9912],
        [k('d2'), 30, 0.7139],
      ]),
    ],
  ]);
  const result = await katagoJungleMove(jungleStateToEngineFen(state), 'red', {
    session,
    state,
    movetimeCapMs: 2_000,
  });
  assert.equal(result.best, 'c2b2');
  assert.equal(result.repetition?.outcome, 'kept');
  assert.deepEqual(result.repetition?.refused, { move: 'c2d2', winrate: 0.7139 });
  assert.equal(sent.length, 1);
});

test('within the margin the bot still steps around the repeat, past a square that falls outside it', async () => {
  const state = replay(SHUFFLE);
  // 0.95 against an avoided 0.999 is inside KATAGO_REPETITION_MAX_DROP.
  const near = scriptedSession([
    [
      analyzeReply(k('c2'), [[k('c2'), 140, 0.999]]),
      analyzeReply(k('b2'), [
        [k('b2'), 140, 0.999],
        [k('d2'), 30, 0.95],
      ]),
    ],
  ]);
  const taken = await katagoJungleMove(jungleStateToEngineFen(state), 'red', {
    session: near.session,
    state,
  });
  assert.equal(taken.best, 'c2d2');
  assert.deepEqual(taken.repetition, { avoided: 'c2b2', avoidedWinrate: 0.999, outcome: 'square' });
  // The engine's next square scores 0.6, outside the margin; the one after it,
  // 0.95, is inside, and is the one played.
  const skip = scriptedSession([
    [
      analyzeReply(k('c2'), [[k('c2'), 140, 0.999]]),
      analyzeReply(k('b2'), [
        [k('b2'), 140, 0.999],
        [k('d2'), 30, 0.6],
        [k('c1'), 10, 0.95],
      ]),
    ],
  ]);
  const skipped = await katagoJungleMove(jungleStateToEngineFen(state), 'red', {
    session: skip.session,
    state,
  });
  assert.equal(skipped.best, 'c2c1');
  assert.equal(skipped.winrate, 0.95);
  assert.equal(skipped.repetition?.outcome, 'square');
  assert.equal(skip.sent.length, 1);
});

test('the barred-piece search is held to the same margin', async () => {
  const state = replay(SHUFFLE);
  // The same piece has no searched square, and the second search's move scores
  // 0.7139 against an avoided 0.9912: outside the margin, so the repeat stands.
  const far = scriptedSession([
    [
      analyzeReply(k('c2'), [[k('c2'), 140, 0.9912]]),
      analyzeReply(k('b2'), [
        [k('b2'), 140, 0.9912],
        [k('d2'), 0, 0.95],
      ]),
    ],
    [
      analyzeReply(k('a1'), [[k('a1'), 140, 0.7139]]),
      analyzeReply(k('a2'), [[k('a2'), 140, 0.7139]]),
    ],
  ]);
  const kept = await katagoJungleMove(jungleStateToEngineFen(state), 'red', {
    session: far.session,
    state,
  });
  assert.equal(kept.best, 'c2b2');
  assert.deepEqual(kept.repetition, {
    avoided: 'c2b2',
    avoidedWinrate: 0.9912,
    outcome: 'kept',
    refused: { move: 'a1a2', winrate: 0.7139 },
  });
  assert.equal(far.sent.length, 2);
  // Its move falls outside, but another square for that piece is inside.
  const near = scriptedSession([
    [
      analyzeReply(k('c2'), [[k('c2'), 140, 0.9]]),
      analyzeReply(k('b2'), [
        [k('b2'), 140, 0.9],
        [k('d2'), 0, 0.95],
      ]),
    ],
    [
      analyzeReply(k('a1'), [[k('a1'), 140, 0.7]]),
      analyzeReply(k('a2'), [
        [k('a2'), 100, 0.7],
        [k('b1'), 20, 0.85],
      ]),
    ],
  ]);
  const stepped = await katagoJungleMove(jungleStateToEngineFen(state), 'red', {
    session: near.session,
    state,
  });
  assert.equal(stepped.best, 'a1b1');
  assert.equal(stepped.winrate, 0.85);
  assert.equal(stepped.repetition?.outcome, 'piece');
});

test('the engine is told how many no-capture plies the game has left', () => {
  // The kernel draws after 200 plies without a capture; KataGo's setfen starts
  // its own count at 0, so what it is given is what remains of the kernel's.
  const start = createInitialJungleState('katago-no-capture');
  assert.equal(katagoNoCaptureLimit(start), 200);
  assert.equal(katagoNoCaptureLimit({ ...start, progressClock: 109 }), 91);
  assert.equal(katagoNoCaptureLimit({ ...start, progressClock: 199 }), 1);
  // A bare position has no game behind it: a fresh count.
  assert.equal(katagoNoCaptureLimit(null), 200);
  // The count follows the kernel's clock as the game is played.
  const played = replay(['a3a4', 'g9g8']);
  assert.equal(played.progressClock, 2);
  assert.equal(katagoNoCaptureLimit(played), 198);
});

// A stand-in engine that, like KataGo, scores the no-capture draw from the
// count it is given: with more than 10 plies left it plays a quiet move (the
// win looks safe); with 10 or fewer it makes progress. No `mc` means the
// engine's default count of 200, which is what every move sent before.
function countAwareSession(): { session: KatagoJungleSession; sent: string[][] } {
  const sent: string[][] = [];
  const session = {
    request: async (plan: (ctx: { warm: boolean; waitedMs: number }) => { commands: string[] }) => {
      const { commands } = plan({ warm: true, waitedMs: 0 });
      sent.push(commands);
      const mc = commands.find((line) => line.startsWith('mc '));
      const left = mc ? Number(mc.slice(3)) : 200;
      const [from, to] = left > 10 ? ['b2', 'c2'] : ['a3', 'a4'];
      return {
        replies: [
          ...commands.slice(0, -2).map(() => '='),
          analyzeReply(k(from), [[k(from), 140, 0.97]]),
          analyzeReply(k(to), [[k(to), 140, 0.97]]),
        ],
        warm: true,
        waitedMs: 0,
        totalMs: 100,
        queuedMs: 0,
        startMs: 0,
        restart: false,
      };
    },
  } as unknown as KatagoJungleSession;
  return { session, sent };
}

test('near the no-capture limit the move carries the count, so the engine sees the draw coming', async () => {
  // Guard match game 5 (2026-12-16): KataGo won material at ply 117, then
  // declined captures until the kernel drew the game at ply 318, because every
  // move's setfen told it 200 plies remained. Three plies from the limit the
  // engine must be told three.
  const state: JungleGameState = { ...createInitialJungleState('katago-np'), progressClock: 197 };
  const { session, sent } = countAwareSession();
  const result = await katagoJungleMove(jungleStateToEngineFen(state), 'red', { session, state });
  const commands = sent[0]!;
  const mc = commands.indexOf('mc 3');
  assert.ok(mc >= 0, `no-capture count sent: ${JSON.stringify(commands)}`);
  assert.ok(mc < commands.findIndex((line) => line.startsWith('setfen')), 'mc before setfen');
  assert.equal(result.best, 'a3a4');
  // Far from the limit the same engine plays as it always did.
  const early: JungleGameState = { ...state, progressClock: 20 };
  const quiet = countAwareSession();
  const relaxed = await katagoJungleMove(jungleStateToEngineFen(early), 'red', {
    session: quiet.session,
    state: early,
  });
  assert.ok(quiet.sent[0]!.includes('mc 180'));
  assert.equal(relaxed.best, 'b2c2');
});

// Every position of a game, start first, as the server rebuilds it from the
// event tape.
function statesOf(moves: readonly string[]): JungleGameState[] {
  const states = [createInitialJungleState('katago-repetition')];
  for (const uci of moves) {
    const move = engineUciToJungleMove(uci);
    assert.ok(move, uci);
    const next = applyJungleMove(states[states.length - 1]!, move);
    assert.notEqual(next, states[states.length - 1], `illegal ${uci}`);
    states.push(next);
  }
  return states;
}

test('the engine replays the game, so its own search counts the third occurrence (#1452)', async () => {
  // Red to move after the shuffle: c2b2 would be the third occurrence. Before
  // #1452 the engine got this position alone, with no way to know it had been
  // seen twice; now it is told the rule, set to the start (no capture yet) and
  // replays all eight plies, one `play` per stage.
  const history = statesOf(SHUFFLE);
  const state = history[history.length - 1]!;
  const { session, sent } = scriptedSession([
    [analyzeReply(k('c2'), [[k('c2'), 140, 0.8]]), analyzeReply(k('d2'), [[k('d2'), 100, 0.8]])],
  ]);
  const result = await katagoJungleMove(jungleStateToEngineFen(state), 'red', {
    session,
    state,
    history,
  });
  assert.equal(result.best, 'c2d2');
  const commands = sent[0]!;
  assert.deepEqual(commands.slice(4), [
    'kata-set-rule repetitiondraw 3',
    'mc 200',
    'setfen l5t/1d3c1/r1j1w1e/7/7/7/E1W1J1R/1C3D1/T5L w',
    ...[
      'G3',
      'G4',
      'A9',
      'A8',
      'F2',
      'E2',
      'A8',
      'A9',
      'E2',
      'F2',
      'A9',
      'A8',
      'F2',
      'E2',
      'A8',
      'A9',
    ].map((vertex, i) => `play ${Math.floor(i / 2) % 2 === 0 ? 'b' : 'w'} ${vertex}`),
    'kata-genmove_analyze b',
    'kata-genmove_analyze b',
  ]);
});

test('the replay starts after the last capture, where the no-capture count is whole', () => {
  // The red rat walks up the a-file and takes the elephant on a7 at ply 7;
  // then the shuffle. No position before the capture can occur again, so the
  // engine starts from the position after it, with the full 200, and replays
  // the plies since: its count then reads what the kernel's does.
  const moves = [
    'a3a4',
    'g9g8',
    'a4a5',
    'g8g9',
    'a5a6',
    'g9g8',
    'a6a7',
    'g8g9',
    'b2c2',
    'g9g8',
    'c2b2',
  ];
  const history = statesOf(moves);
  assert.equal(history[7]!.progressClock, 0, 'a6a7 is a capture');
  const state = history[history.length - 1]!;
  const replayed = katagoReplayFromHistory(state, history);
  assert.ok(replayed);
  assert.equal(replayed.baseFen, jungleStateToEngineFen(history[7]!));
  assert.equal(replayed.noCaptureLimit, 200);
  assert.deepEqual(replayed.moves, [
    { mover: 'black', from: 'g8', to: 'g9' },
    { mover: 'red', from: 'b2', to: 'c2' },
    { mover: 'black', from: 'g9', to: 'g8' },
    { mover: 'red', from: 'c2', to: 'b2' },
  ]);
  // The engine's count after the replay is the kernel's.
  assert.equal(replayed.noCaptureLimit - replayed.moves.length, katagoNoCaptureLimit(state));
  // A game set up from a position with plies already on the clock starts there.
  const setUp = history.slice(0, 3).map((s) => ({ ...s, progressClock: s.progressClock + 40 }));
  const fromSetup = katagoReplayFromHistory(setUp[2]!, setUp);
  assert.ok(fromSetup);
  assert.equal(fromSetup.noCaptureLimit, 160);
  assert.equal(fromSetup.moves.length, 2);
});

test('a history that does not lead to the position falls back to the bare position', async () => {
  const history = statesOf(SHUFFLE);
  const state = history[history.length - 1]!;
  // Another game's history, a gap and a missing move are all refused: the
  // engine is better given the position alone than a wrong count.
  assert.equal(katagoReplayFromHistory(state, history.slice(0, -1)), null);
  assert.equal(katagoReplayFromHistory(state, [...history.slice(0, 3), ...history.slice(4)]), null);
  assert.equal(
    katagoReplayFromHistory(
      state,
      history.map((s, i) => (i === 5 ? { ...s, lastMove: undefined } : s)),
    ),
    null,
  );
  assert.equal(katagoReplayFromHistory(state, []), null);
  const { session, sent } = scriptedSession([
    [analyzeReply(k('c2'), [[k('c2'), 140, 0.5]]), analyzeReply(k('d2'), [[k('d2'), 100, 0.5]])],
  ]);
  await katagoJungleMove(jungleStateToEngineFen(state), 'red', {
    session,
    state,
    history: history.slice(0, -1),
  });
  const commands = sent[0]!;
  assert.ok(commands.includes('kata-set-rule repetitiondraw 3'));
  assert.ok(commands.includes(`mc ${katagoNoCaptureLimit(state)}`));
  const bare = katagoMoveCommands(jungleStateToEngineFen(state), 'red', {
    visits: 150,
    movetimeCapMs: 6_000,
    noCaptureLimit: 200,
  }).find((line) => line.startsWith('setfen '));
  assert.equal(
    commands.find((line) => line.startsWith('setfen ')),
    bare,
  );
  assert.equal(commands.filter((line) => line.startsWith('play ')).length, 0);
});

test('a binary without the patch refuses the rule, and the move is refused with it', async () => {
  // An unpatched KataGomo answers "?" to `kata-set-rule repetitiondraw`; any
  // refused setup line is no move, never a search without the rule.
  const history = statesOf(SHUFFLE);
  const state = history[history.length - 1]!;
  const sent: string[][] = [];
  const session = {
    request: async (plan: (ctx: { warm: boolean; waitedMs: number }) => { commands: string[] }) => {
      const { commands } = plan({ warm: true, waitedMs: 0 });
      sent.push(commands);
      return {
        replies: [
          ...commands
            .slice(0, -2)
            .map((line) => (line.startsWith('kata-set-rule') ? '? Unknown rules option' : '=')),
          analyzeReply(k('c2'), [[k('c2'), 140, 0.5]]),
          analyzeReply(k('d2'), [[k('d2'), 100, 0.5]]),
        ],
        warm: true,
        waitedMs: 0,
        totalMs: 100,
        queuedMs: 0,
        startMs: 0,
        restart: false,
      };
    },
  } as unknown as KatagoJungleSession;
  const result = await katagoJungleMove(jungleStateToEngineFen(state), 'red', {
    session,
    state,
    history,
  });
  assert.equal(result.best, null);
});
