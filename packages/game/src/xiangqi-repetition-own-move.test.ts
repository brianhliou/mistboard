// Rooms stamped 'wxf-v2': perpetual check and perpetual chase lose only on the
// offender's own move. A third occurrence the other side completes lets the
// game go on, and the offender's next move varies or loses.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import {
  positionRepetitionKey,
  type XiangqiColor,
  type XiangqiMove,
  type XiangqiSquare,
} from './variants-xiangqi.js';
import {
  applyStandardXiangqiMove,
  applyStandardXiangqiRuledMove,
  createStandardXiangqiStateFromSetup,
  getStandardXiangqiLegalMoves,
  getStandardXiangqiPlayerView,
  STANDARD_XIANGQI_OWN_MOVE_RULE,
  STANDARD_XIANGQI_WXF_RULE,
  type StandardXiangqiAdjudicationRule,
  type StandardXiangqiGameState,
  standardXiangqiAdjudicationRule,
} from './variants-xiangqi-standard.js';
import { parseStandardXiangqiFen } from './xiangqi-position.js';

const V1 = STANDARD_XIANGQI_WXF_RULE;
const V2 = STANDARD_XIANGQI_OWN_MOVE_RULE;

const move = (token: string): XiangqiMove => {
  const from = token.match(/^[a-i]\d+/)![0];
  return { from: from as XiangqiSquare, to: token.slice(from.length) as XiangqiSquare };
};

function start(
  fen: string,
  rule: StandardXiangqiAdjudicationRule | null,
  extra: Partial<StandardXiangqiGameState> = {},
): StandardXiangqiGameState {
  const parsed = parseStandardXiangqiFen(fen, 'own-move');
  assert.ok(parsed.ok);
  return { ...parsed.state, ...(rule ? { adjudicationRule: rule } : {}), ...extra };
}

/** Plays every token; a move after the game ended is an error. */
function play(from: StandardXiangqiGameState, tokens: readonly string[], initial = from) {
  let state = from;
  for (const [i, token] of tokens.entries()) {
    assert.equal(state.status.type, 'playing', `ended before ${token} (${i})`);
    const next = applyStandardXiangqiRuledMove(state, move(token), initial);
    assert.notEqual(next, state, `illegal move ${token} (${i})`);
    state = next;
  }
  return state;
}

const lost = (loser: XiangqiColor, reason: 'chasing' | 'perpetual-chase') => ({
  type: 'finished',
  winner: loser === 'red' ? 'black' : 'red',
  reason,
});

// Each cycle starts with the offender to move, so the starting position's third
// occurrence is completed by the other side.
const LOSSES = [
  {
    id: 'WXF diagram 1, perpetual check',
    fen: 'c2a1k3/2c1a2R1/b6P1/8p/9/9/9/9/4K4/9 w',
    cycle: ['h9h10', 'f10f9', 'h10h9', 'f9f10'],
    loser: 'red',
    reason: 'chasing',
    vary: 'h9i9',
  },
  {
    id: 'WXF diagram 33, chase of an unprotected cannon',
    fen: '4kab2/4a4/4b4/3rc2R1/9/9/4n4/4B4/4A4/4KAB1c w',
    cycle: ['h7i7', 'i1h1', 'i7h7', 'h1i1'],
    loser: 'red',
    reason: 'perpetual-chase',
    vary: 'h7h6',
  },
  {
    id: 'horse chasing a chariot',
    fen: '2baka3/9/b8/9/4P4/2R6/9/B1nA5/9/2B1KA3 b',
    cycle: ['c3a4', 'c5b5', 'a4c3', 'b5c5'],
    loser: 'black',
    reason: 'perpetual-chase',
    vary: 'c3d5',
  },
] as const;

describe("standard xiangqi 'wxf-v2': a loss only on the offender's own move", () => {
  for (const c of LOSSES) {
    const twice = [...c.cycle, ...c.cycle];
    const other = c.loser === 'red' ? 'black' : 'red';

    it(`${c.id}: the other side's third occurrence plays on, the next repeat loses`, () => {
      const from = start(c.fen, V2);
      const third = play(from, twice);
      assert.equal(third.positionCounts[positionRepetitionKey(third)], 3);
      assert.deepEqual(third.status, { type: 'playing', turn: c.loser });
      const end = applyStandardXiangqiRuledMove(third, move(c.cycle[0]), from);
      assert.deepEqual(end.status, lost(c.loser, c.reason));
      assert.equal(end.moveLog?.length, twice.length + 1);
    });

    it(`${c.id}: the offender varies and the game goes on`, () => {
      const from = start(c.fen, V2);
      const third = play(from, twice);
      const varied = applyStandardXiangqiRuledMove(third, move(c.vary), from);
      assert.deepEqual(varied.status, { type: 'playing', turn: other });
      for (const reply of getStandardXiangqiLegalMoves(varied).slice(0, 5)) {
        const next = applyStandardXiangqiRuledMove(varied, reply, from);
        assert.deepEqual(next.status, { type: 'playing', turn: c.loser });
      }
    });

    it(`${c.id}: a cycle that begins after the offender's move loses at the third occurrence`, () => {
      // The same position with the other side to move: enter the cycle one ply on.
      const before = start(c.fen, V2);
      const entered = play(before, [c.cycle[0]]);
      const from: StandardXiangqiGameState = {
        ...entered,
        positionCounts: { [positionRepetitionKey(entered)]: 1 },
        moveLog: [],
      };
      const rotated = [...c.cycle.slice(1), c.cycle[0]];
      const end = play(from, [...rotated, ...rotated]);
      assert.deepEqual(end.status, lost(c.loser, c.reason));
      assert.equal(end.moveLog?.length, 8);
    });

    it(`${c.id}: 'wxf-v1' still loses at the other side's third occurrence`, () => {
      assert.deepEqual(play(start(c.fen, V1), twice).status, lost(c.loser, c.reason));
    });

    it(`${c.id}: an unstamped room is unchanged`, () => {
      assert.deepEqual(
        play(start(c.fen, null), twice).status,
        c.reason === 'chasing'
          ? lost(c.loser, 'chasing')
          : { type: 'finished', winner: null, reason: 'repetition' },
      );
    });
  }

  it('a fourth occurrence after the offender stopped is a draw', () => {
    // Red varies with quiet moves, then the position comes back: the last three
    // occurrences no longer hold a perpetual check, so it is a plain repetition.
    const c = LOSSES[0];
    const from = start(c.fen, V2);
    const quiet = ['e2d2', 'a10a9', 'd2e2', 'a9a10'];
    const third = play(from, [...c.cycle, ...c.cycle]);
    assert.equal(third.status.type, 'playing');
    const end = play(third, quiet, from);
    assert.equal(end.positionCounts[positionRepetitionKey({ ...end, status: third.status })], 4);
    assert.deepEqual(end.status, { type: 'finished', winner: null, reason: 'repetition' });
  });

  it('draws stay at the third occurrence, whoever completes it', () => {
    const cases = [
      // One check, one chase (WXF diagram 12).
      {
        fen: '2bak3r/2R1a2C1/2Rcb4/2N2P3/5C2p/9/9/4p4/4p2p1/5K3 w',
        cycle: ['f6e6', 'e10f10', 'e6f6', 'f10e10'],
      },
      // Idle moves.
      {
        fen: '2bakab2/9/6n2/p3p3p/9/9/P3P3P/2N6/9/2BAKAB2 w',
        cycle: ['f1e2', 'f10e9', 'e2f1', 'e9f10'],
      },
    ];
    for (const c of cases) {
      for (const rule of [null, V1, V2] as const) {
        const end = play(start(c.fen, rule), [...c.cycle, ...c.cycle]);
        assert.deepEqual(end.status, { type: 'finished', winner: null, reason: 'repetition' });
      }
    }
  });

  it('the progress clock still ends a game that a repetition loss would have ended', () => {
    const c = LOSSES[0];
    const twice = [...c.cycle, ...c.cycle];
    // The eighth ply is both the third occurrence and the last ply of the clock.
    const atLimit = start(c.fen, V2, { progressClockLimit: 60, progressClock: 52 });
    assert.deepEqual(play(atLimit, twice).status, {
      type: 'finished',
      winner: null,
      reason: 'progress-clock',
    });
    const oneShort = start(c.fen, V2, { progressClockLimit: 60, progressClock: 51 });
    const third = play(oneShort, twice);
    assert.equal(third.status.type, 'playing');
    assert.deepEqual(applyStandardXiangqiRuledMove(third, move(c.vary), oneShort).status, {
      type: 'finished',
      winner: null,
      reason: 'progress-clock',
    });
    // The offender's own repeat on that ply is still the loss: repetition first.
    assert.deepEqual(
      applyStandardXiangqiRuledMove(third, move(c.cycle[0]), oneShort).status,
      lost('red', 'chasing'),
    );
  });

  it('reads and shows each stamp as itself, and an unknown stamp as none', () => {
    for (const rule of [V1, V2]) {
      const state = createStandardXiangqiStateFromSetup('stamp', { adjudicationRule: rule });
      assert.equal(standardXiangqiAdjudicationRule(state), rule);
      assert.equal(getStandardXiangqiPlayerView(state, 'red').adjudicationRule, rule);
    }
    for (const stamp of ['wxf-v3', 'jqe-v1', '', 2, null]) {
      const state = createStandardXiangqiStateFromSetup('stamp', { adjudicationRule: stamp });
      assert.equal(state.adjudicationRule, undefined);
    }
  });
});

type StoredGame = {
  roomId: string;
  setup: { progressClockLimit?: number } | null;
  moves: string;
};
const STORED: StoredGame[] = JSON.parse(
  readFileSync(new URL('../fixtures/xiangqi-repetition-games.json', import.meta.url), 'utf8'),
).games;

describe("stored mistboard.com repetition games under 'wxf-v2'", () => {
  const replay = (g: StoredGame, rule: StandardXiangqiAdjudicationRule) => {
    const from = createStandardXiangqiStateFromSetup(g.roomId, {
      ...g.setup,
      adjudicationRule: rule,
    });
    const tokens = g.moves.split(' ');
    return { from, before: play(from, tokens.slice(0, -1)), last: tokens.at(-1)! };
  };

  it("matches 'wxf-v1' in every game, except that a loss on the other side's move plays on", () => {
    let playsOn = 0;
    let same = 0;
    for (const g of STORED) {
      const one = replay(g, V1);
      const two = replay(g, V2);
      assert.equal(one.before.status.type, 'playing');
      const mover = one.before.status.turn;
      const v1 = applyStandardXiangqiRuledMove(one.before, move(one.last), one.from).status;
      const v2 = applyStandardXiangqiRuledMove(two.before, move(two.last), two.from).status;
      assert.equal(v1.type, 'finished', g.roomId);
      if (v1.type === 'finished' && v1.winner === mover) {
        playsOn += 1;
        assert.deepEqual(v2, { type: 'playing', turn: mover === 'red' ? 'black' : 'red' });
      } else {
        same += 1;
        assert.deepEqual(v2, v1, g.roomId);
      }
    }
    assert.equal(playsOn + same, STORED.length);
    assert.equal(playsOn, 15);
  });

  it('the offender who then repeats its own position a third time loses by the same rule', () => {
    let judged = 0;
    for (const g of STORED) {
      const one = replay(g, V1);
      const v1 = applyStandardXiangqiRuledMove(one.before, move(one.last), one.from).status;
      const two = replay(g, V2);
      const after = applyStandardXiangqiRuledMove(two.before, move(two.last), two.from);
      if (v1.type !== 'finished' || after.status.type !== 'playing') continue;
      const offender = after.status.turn;
      const repeats = getStandardXiangqiLegalMoves(after)
        .map((m) => applyStandardXiangqiRuledMove(after, m, two.from))
        .filter((s) => s.status.type === 'finished' && s.status.winner !== offender);
      // Some move back into the cycle is a loss, and never one with another reason.
      for (const s of repeats) {
        assert.ok(s.status.type === 'finished');
        if (s.status.winner !== null) assert.equal(s.status.reason, v1.reason, g.roomId);
      }
      if (repeats.some((s) => s.status.type === 'finished' && s.status.winner !== null))
        judged += 1;
    }
    // The other three reached the third occurrence by two different cycles, so
    // no position the offender can move to stands at two yet.
    assert.equal(judged, 12);
  });

  it('two alternating checks play on past a fourth occurrence, then lose', () => {
    // xq_9a2bfedc: two black horses check by turns (b2-c4-b2, d4-f3-d4).
    const g = STORED.find((x) => x.roomId.startsWith('xq_9a2bfedc'));
    assert.ok(g);
    const { from, before, last } = replay(g, V2);
    const third = play(before, [last], from);
    const count = (s: StandardXiangqiGameState) => s.positionCounts[positionRepetitionKey(s)];
    assert.equal(count(third), 3);
    const fourth = play(third, ['b2c4', 'd2d3', 'c4b2', 'd3d2'], from);
    assert.equal(count(fourth), 4);
    assert.deepEqual(fourth.status, { type: 'playing', turn: 'black' });
    // The next lap's second check is Black's own third repetition.
    const lap = play(fourth, ['d4f3', 'd2e2'], from);
    assert.deepEqual(lap.status, { type: 'playing', turn: 'black' });
    assert.deepEqual(play(lap, ['f3d4'], from).status, lost('black', 'chasing'));
  });

  it('the unruled kernel is untouched: it still calls the third occurrence a draw', () => {
    const c = LOSSES[0];
    let state = start(c.fen, V2);
    for (const token of [...c.cycle, ...c.cycle])
      state = applyStandardXiangqiMove(state, move(token));
    assert.deepEqual(state.status, { type: 'finished', winner: null, reason: 'repetition' });
  });
});
