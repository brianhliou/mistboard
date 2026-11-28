import {
  isStandardXiangqiGeneralInCheck,
  parseWxfToken,
  xiangqiPerpetualCheckLoser,
  resolveRelativeMove,
  standardXiangqiPositionKey,
} from '@mistboard/game';
import { describe, expect, it } from 'vitest';
import {
  CANNON_ON_PROTECTED_CHARIOT_CASE,
  CHARIOT_ON_PROTECTED_CANNON_CASE,
  CHASE_RULE_CASES,
  CHECK_AND_CHASE_CASE,
  chaseCaseMove,
  chaseCaseStart,
  chaseCaseTokens,
  ONE_CHASES_TWO_CASE,
  PERPETUAL_CHECK_CASE,
  playChaseCase,
} from './xiangqi-chase-rule-diagrams.js';

describe('WXF chase-rule diagrams', () => {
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
      // Black's second move in Diagram 18 is printed R4-2 with both black
      // chariots on file 4; the unambiguous spelling is +R-2 (the front one).
      const spelled = c === CANNON_ON_PROTECTED_CHARIOT_CASE && token === 'R4-2' ? '+R-2' : token;
      const spec = parseWxfToken(spelled);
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

  it('Diagrams 18, 26 and 29 never check', () => {
    for (const c of [CANNON_ON_PROTECTED_CHARIOT_CASE, CHARIOT_ON_PROTECTED_CANNON_CASE, ONE_CHASES_TWO_CASE]) {
      for (const s of playChaseCase(c)) {
        expect(isStandardXiangqiGeneralInCheck(s, 'red')).toBe(false);
        expect(isStandardXiangqiGeneralInCheck(s, 'black')).toBe(false);
      }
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
