import {
  applyStandardXiangqiMove,
  applyStandardXiangqiRuledMove,
  getStandardXiangqiLegalMoves,
  isStandardXiangqiGeneralInCheck,
  parseWxfToken,
  resolveRelativeMove,
  STANDARD_XIANGQI_OWN_MOVE_RULE,
  standardXiangqiPositionKey,
  type XiangqiColor,
  type XiangqiGameState,
  type XiangqiSquare,
  xiangqiPerpetualCheckLoser,
} from '@mistboard/game';
import { describe, expect, it } from 'vitest';
import { CHAPTERS, chapterMoves, chaseRulesStudyPlan } from '../../../../scripts/xiangqi-chase-rules-study.mjs';
import {
  CHASE_RULE_CASES,
  CHECK_AND_CHASE_CASE,
  CHECK_BLOCK_CHASE_GAME_CASE,
  type ChaseRuleCase,
  chaseCaseMove,
  chaseCaseStart,
  chaseCaseTokens,
  HORSE_CHASE_GAME_CASE,
  IDLE_CASE,
  MUTUAL_CHASE_CASE,
  PERPETUAL_CHECK_CASE,
  PROTECTED_CHASE_CASE,
  playChaseCase,
  UNPROTECTED_CHASE_CASE,
} from './xiangqi-chase-rule-diagrams.js';

const other = (side: XiangqiColor): XiangqiColor => (side === 'red' ? 'black' : 'red');

function asTurn(s: XiangqiGameState, turn: XiangqiColor): XiangqiGameState {
  return { ...s, status: { type: 'playing', turn } };
}

/** Points of the other side's pieces (general excluded) that `side` could
 *  capture with a legal move, were it `side`'s turn. */
function attackedBy(s: XiangqiGameState, side: XiangqiColor): XiangqiSquare[] {
  const targets = new Set<XiangqiSquare>();
  for (const m of getStandardXiangqiLegalMoves(asTurn(s, side))) {
    const target = s.board[m.to];
    if (target && target.color !== side && target.role !== 'general') targets.add(m.to);
  }
  return [...targets].sort();
}

/** Whether the piece on `square` could be recaptured after its attacker takes it. */
function isProtected(s: XiangqiGameState, square: XiangqiSquare): boolean {
  const owner = s.board[square]!.color;
  const attacker = other(owner);
  const capture = getStandardXiangqiLegalMoves(asTurn(s, attacker)).find((m) => m.to === square);
  if (!capture) throw new Error(`nothing attacks ${square}`);
  const after = applyStandardXiangqiMove(asTurn(s, attacker), capture);
  return getStandardXiangqiLegalMoves(after).some((m) => m.to === square);
}

/** The positions after each move of the cycle, with the side that just moved. */
function cyclePlies(c: ChaseRuleCase): { mover: XiangqiColor; state: XiangqiGameState }[] {
  const states = playChaseCase(c);
  const lead = c.lead?.length ?? 0;
  return states.slice(lead + 1).map((state, i) => ({
    mover: other(state.status.type === 'playing' ? state.status.turn : 'red'),
    state: states[lead + 1 + i]!,
  }));
}

const ALL_CASES = [...CHASE_RULE_CASES, HORSE_CHASE_GAME_CASE, CHECK_BLOCK_CHASE_GAME_CASE];

describe('chase-rule diagrams', () => {
  it.each(ALL_CASES.map((c) => [c.id, c] as const))('%s: one printed cycle is legal and repeats', (_id, c) => {
    const states = playChaseCase(c);
    const lead = c.lead?.length ?? 0;
    expect(states).toHaveLength(lead + c.cycle.length + 1);
    expect(standardXiangqiPositionKey(states.at(-1)!)).toBe(standardXiangqiPositionKey(states[lead]!));
  });

  it.each(
    ALL_CASES.map((c) => [c.id, c] as const),
  )('%s: the printed WXF notation names the same moves', (_id, c) => {
    const states = playChaseCase(c);
    expect(c.printed).toHaveLength(chaseCaseTokens(c).length);
    const tokens = chaseCaseTokens(c);
    c.printed.forEach((token, i) => {
      const spec = parseWxfToken(token);
      expect(spec, token).not.toBeNull();
      expect(resolveRelativeMove(states[i]!, spec!), token).toEqual(
        expect.objectContaining(chaseCaseMove(tokens[i]!)),
      );
    });
  });

  it('Diagram 1: every red move checks and no black move does', () => {
    const states = playChaseCase(PERPETUAL_CHECK_CASE);
    expect(states.slice(1).map((s, i) => isStandardXiangqiGeneralInCheck(s, i % 2 === 0 ? 'black' : 'red'))).toEqual([
      true,
      false,
      true,
      false,
    ]);
  });

  it('Diagram 12: the cannon checks on every other move only', () => {
    const states = playChaseCase(CHECK_AND_CHASE_CASE);
    expect(states.slice(1).map((s) => isStandardXiangqiGeneralInCheck(s, 'black'))).toEqual([
      false,
      false,
      true,
      false,
    ]);
  });

  it('no move in Diagrams 29, 33, 48 or the idle example checks', () => {
    for (const c of [UNPROTECTED_CHASE_CASE, IDLE_CASE, PROTECTED_CHASE_CASE, MUTUAL_CHASE_CASE]) {
      for (const s of playChaseCase(c)) {
        expect(isStandardXiangqiGeneralInCheck(s, 'red'), c.id).toBe(false);
        expect(isStandardXiangqiGeneralInCheck(s, 'black'), c.id).toBe(false);
      }
    }
  });

  it('Diagram 33: after every red move the chariot attacks the cannon, and nothing can recapture', () => {
    for (const { mover, state } of cyclePlies(UNPROTECTED_CHASE_CASE)) {
      if (mover !== 'red') continue;
      const cannon = (['h1', 'i1'] as XiangqiSquare[]).find((sq) => state.board[sq]?.role === 'cannon')!;
      expect(attackedBy(state, 'red')).toContain(cannon);
      expect(isProtected(state, cannon)).toBe(false);
    }
  });

  it('Diagram 29: after every red move the chariot attacks the cannon, and the g2 chariot protects it', () => {
    for (const { mover, state } of cyclePlies(PROTECTED_CHASE_CASE)) {
      if (mover !== 'red') continue;
      const cannon = (['h2', 'i2'] as XiangqiSquare[]).find((sq) => state.board[sq]?.role === 'cannon')!;
      expect(attackedBy(state, 'red')).toContain(cannon);
      expect(isProtected(state, cannon)).toBe(true);
    }
  });

  it('Diagram 48: every move attacks the lone chariot or horse, and neither is ever protected', () => {
    for (const { mover, state } of cyclePlies(MUTUAL_CHASE_CASE)) {
      const role = mover === 'red' ? 'horse' : 'chariot';
      const target = (Object.keys(state.board) as XiangqiSquare[]).find(
        (sq) => state.board[sq]?.role === role && state.board[sq]?.color !== mover,
      )!;
      expect(attackedBy(state, mover), `${mover} after its move`).toContain(target);
      expect(isProtected(state, target)).toBe(false);
    }
  });

  // The Mistboard game: Black's horse chases Red's chariot on every move, a
  // horse against a chariot (forbidden even when protected, Article 20.6, and
  // here it is protected on c5). Red attacks the horse only on alternate moves,
  // so Red does not chase.
  it('Mistboard game: every black move attacks the chariot, nothing checks, and Red attacks the horse only every other move', () => {
    const start = chaseCaseStart(HORSE_CHASE_GAME_CASE);
    const pieces = (s: XiangqiGameState) =>
      (Object.keys(s.board) as XiangqiSquare[])
        .filter((sq) => s.board[sq])
        .map((sq) => `${s.board[sq]!.color} ${s.board[sq]!.role}`)
        .sort();
    // Black has one horse (and its advisors and elephants) against a chariot and a crossed soldier.
    expect(pieces(start).filter((p) => !/advisor|elephant|general/.test(p))).toEqual([
      'black horse',
      'red chariot',
      'red soldier',
    ]);
    expect(start.board['e6' as XiangqiSquare]).toMatchObject({ color: 'red', role: 'soldier' });
    const redAttacksHorse: boolean[] = [];
    const chariotProtected: [XiangqiSquare, boolean][] = [];
    for (const { mover, state } of cyclePlies(HORSE_CHASE_GAME_CASE)) {
      expect(isStandardXiangqiGeneralInCheck(state, 'red')).toBe(false);
      expect(isStandardXiangqiGeneralInCheck(state, 'black')).toBe(false);
      const squareOf = (role: 'horse' | 'chariot') =>
        (Object.keys(state.board) as XiangqiSquare[]).find((sq) => state.board[sq]?.role === role)!;
      if (mover === 'black') {
        expect(attackedBy(state, 'black')).toEqual([squareOf('chariot')]);
        chariotProtected.push([squareOf('chariot'), isProtected(state, squareOf('chariot'))]);
      } else {
        redAttacksHorse.push(attackedBy(state, 'red').includes(squareOf('horse')));
      }
    }
    expect(redAttacksHorse).toEqual([false, true]);
    // The a3 elephant guards c5 and nothing guards b5, so the chase is forbidden
    // only through the horse-against-chariot exception (20.6), as the prose says.
    expect(chariotProtected).toEqual([
      ['c5', true],
      ['b5', false],
    ]);
    // The first chase is the one the board marks: the horse on a4 attacks the chariot on c5.
    const first = playChaseCase(HORSE_CHASE_GAME_CASE)[1]!;
    expect(first.board['a4' as XiangqiSquare]).toMatchObject({ color: 'black', role: 'horse' });
    expect(first.board['c5' as XiangqiSquare]).toMatchObject({ color: 'red', role: 'chariot' });
  });

  // The open case: Red's cannon checks from a10 on every other move, and
  // Black's chariot attacks it on every move, once by blocking the check on
  // b10 and once by following it back to b7. The cannon is never protected,
  // and Red never attacks the chariot.
  it('Mistboard game, the open case: Red checks every other move, and every black move attacks the lone cannon', () => {
    const plies = cyclePlies(CHECK_BLOCK_CHASE_GAME_CASE);
    expect(plies.map(({ state }) => isStandardXiangqiGeneralInCheck(state, 'black'))).toEqual([
      true,
      false,
      false,
      false,
    ]);
    for (const { state } of plies) expect(isStandardXiangqiGeneralInCheck(state, 'red')).toBe(false);
    const blackTargets: XiangqiSquare[] = [];
    for (const { mover, state } of plies) {
      const cannon = (['a7', 'a10'] as XiangqiSquare[]).find((sq) => state.board[sq]?.role === 'cannon')!;
      const chariot = (['b7', 'b10'] as XiangqiSquare[]).find((sq) => state.board[sq]?.role === 'chariot')!;
      expect(state.board[cannon]).toMatchObject({ color: 'red', role: 'cannon' });
      expect(state.board[chariot]).toMatchObject({ color: 'black', role: 'chariot' });
      if (mover === 'black') {
        expect(attackedBy(state, 'black')).toContain(cannon);
        expect(isProtected(state, cannon)).toBe(false);
        blackTargets.push(cannon);
      } else if (!isStandardXiangqiGeneralInCheck(state, 'black')) {
        // After the check Black must answer it, so there is no Red-to-move
        // position to ask; after the retreat, Red does not attack the chariot.
        expect(attackedBy(state, 'red')).not.toContain(chariot);
      }
    }
    // The block on b10 is the attack on a10; the return to b7 is the attack on a7.
    expect(blackTargets).toEqual(['a10', 'a7']);
    // The check really goes through the d10 advisor to the e10 general.
    const start = chaseCaseStart(CHECK_BLOCK_CHASE_GAME_CASE);
    expect(start.board['d10' as XiangqiSquare]).toMatchObject({ color: 'black', role: 'advisor' });
    expect(start.board['e10' as XiangqiSquare]).toMatchObject({ color: 'black', role: 'general' });
  });

  it('idle example: no piece is ever attacked by either side', () => {
    for (const s of playChaseCase(IDLE_CASE)) {
      expect(attackedBy(s, 'red')).toEqual([]);
      expect(attackedBy(s, 'black')).toEqual([]);
    }
  });

  // The kernel without a room stamp: the game ends on the third occurrence, a
  // lone perpetual check loses, and every chase is a repetition draw. The open
  // case is a draw here too, as the article says Mistboard rules it.
  it('the unstamped kernel ends each cycle on the third occurrence: Diagram 1 a loss for Red, the rest draws', () => {
    for (const c of [...CHASE_RULE_CASES, CHECK_BLOCK_CHASE_GAME_CASE]) {
      const once = playChaseCase(c, 1).at(-1)!;
      expect(once.status.type, `${c.id} after two occurrences`).toBe('playing');
      const twice = playChaseCase(c, 2).at(-1)!;
      expect(twice.status, c.id).toMatchObject({ type: 'finished', reason: 'repetition' });
      const moves = chaseCaseTokens(c, 2).map(chaseCaseMove);
      const loser = xiangqiPerpetualCheckLoser(moves, chaseCaseStart(c));
      expect(loser, c.id).toBe(c === PERPETUAL_CHECK_CASE ? 'red' : null);
    }
  });

  // A chapter shown as a loss runs one move past the third repetition: the side
  // at fault loses on its own move, as in a new Mistboard room.
  it('every chapter ends where its result is decided, under the rule new rooms play', () => {
    for (const ch of CHAPTERS) {
      const c = ALL_CASES.find((x) => x.id === ch.id)!;
      const from = {
        ...chaseCaseStart(c),
        adjudicationRule: STANDARD_XIANGQI_OWN_MOVE_RULE,
      } as XiangqiGameState;
      let state = from;
      for (const token of chapterMoves(ch)) {
        expect(state.status.type, ch.id).toBe('playing');
        state = applyStandardXiangqiRuledMove(state, chaseCaseMove(token), from);
      }
      const winner = ch.result === '1-0' ? 'red' : ch.result === '0-1' ? 'black' : null;
      expect(state.status, ch.id).toMatchObject({ type: 'finished', winner });
    }
  });

  it('the study plan builds, with a note on the last move of every chapter', () => {
    const plan = chaseRulesStudyPlan();
    expect(plan.ops.filter((op) => op.op === 'add')).toHaveLength(CHAPTERS.length - 1);
    for (const ch of CHAPTERS) expect(ch.notes[chapterMoves(ch).length], ch.id).toBeTruthy();
  });

  // The article's examples are study chapters built by a plain node script
  // that keeps its own copy of the positions; this holds the copy to these.
  it('the study plays every case, from the same position with the same moves', () => {
    expect(CHAPTERS.map((ch) => ch.id).sort()).toEqual(ALL_CASES.map((c) => c.id).sort());
    for (const c of ALL_CASES) {
      const ch = CHAPTERS.find((x) => x.id === c.id);
      expect(ch?.fen, c.id).toBe(c.fen);
      expect(ch?.lead ?? [], c.id).toEqual(c.lead ?? []);
      expect(ch?.cycle, c.id).toEqual(c.cycle);
      expect(ch?.result, c.id).toBe(c === PERPETUAL_CHECK_CASE || c === UNPROTECTED_CHASE_CASE ? '0-1' : c === HORSE_CHASE_GAME_CASE ? '1-0' : '1/2-1/2');
    }
  });
});
