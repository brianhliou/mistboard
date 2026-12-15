import {
  applyStandardXiangqiMove,
  getStandardXiangqiLegalMoves,
  isStandardXiangqiGeneralInCheck,
  parseWxfToken,
  resolveRelativeMove,
  standardXiangqiPositionKey,
  type XiangqiColor,
  type XiangqiGameState,
  type XiangqiSquare,
  xiangqiPerpetualCheckLoser,
} from '@mistboard/game';
import { describe, expect, it } from 'vitest';
import {
  CHASE_RULE_CASES,
  CHECK_AND_CHASE_CASE,
  type ChaseRuleCase,
  chaseCaseMove,
  chaseCaseStart,
  chaseCaseTokens,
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

describe('chase-rule diagrams', () => {
  it.each(CHASE_RULE_CASES.map((c) => [c.id, c] as const))('%s: one printed cycle is legal and repeats', (_id, c) => {
    const states = playChaseCase(c);
    const lead = c.lead?.length ?? 0;
    expect(states).toHaveLength(lead + c.cycle.length + 1);
    expect(standardXiangqiPositionKey(states.at(-1)!)).toBe(standardXiangqiPositionKey(states[lead]!));
  });

  it.each(
    CHASE_RULE_CASES.map((c) => [c.id, c] as const),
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

  it('idle example: no piece is ever attacked by either side', () => {
    for (const s of playChaseCase(IDLE_CASE)) {
      expect(attackedBy(s, 'red')).toEqual([]);
      expect(attackedBy(s, 'black')).toEqual([]);
    }
  });

  // What the article says Mistboard's own referee does with each cycle: the
  // game ends on the third occurrence, a lone perpetual check loses, and every
  // chase is still a repetition draw.
  it('Mistboard ends each cycle on the third occurrence: Diagram 1 a loss for Red, the rest draws', () => {
    for (const c of CHASE_RULE_CASES) {
      const once = playChaseCase(c, 1).at(-1)!;
      expect(once.status.type, `${c.id} after two occurrences`).toBe('playing');
      const twice = playChaseCase(c, 2).at(-1)!;
      expect(twice.status, c.id).toMatchObject({ type: 'finished', reason: 'repetition' });
      const moves = chaseCaseTokens(c, 2).map(chaseCaseMove);
      const loser = xiangqiPerpetualCheckLoser(moves, chaseCaseStart(c));
      expect(loser, c.id).toBe(c === PERPETUAL_CHECK_CASE ? 'red' : null);
    }
  });
});
