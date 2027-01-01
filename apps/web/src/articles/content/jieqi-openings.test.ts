import { describe, expect, it } from 'vitest';
import run from './jieqi-openings-run.json' with { type: 'json' };

type Role = keyof typeof run.openings.edgeSoldier.flip;
type Pair = number[];
const O = run.openings;
const ROLES = Object.keys(O.edgeSoldier.flip) as Role[];
/** a beats b by more than the error of the difference. */
const clearly = (a: Pair, b: Pair): boolean => a[0]! - b[0]! > Math.hypot(a[1]!, b[1]!);

describe('jieqi openings article: what the words claim about the run', () => {
  it('tells a clear gap from a level one', () => {
    expect(clearly([55, 1], [50, 1])).toBe(true);
    expect(clearly([51, 1], [50, 1])).toBe(false);
  });

  it('ranks the edge soldier first and the cannon capture last with both engines', () => {
    for (const engine of ['abj', 'jqe', 'both'] as const) {
      const scores = Object.entries(O).map(([key, o]) => [key, o[engine][0]!] as const);
      scores.sort((a, b) => b[1] - a[1]);
      expect(scores[0]![0]).toBe('edgeSoldier');
      expect(scores[1]![0]).toBe('soldierPush');
      expect(scores.at(-1)![0]).toBe('cannonCapture');
    }
  });

  it('separates the top two only when both engines are counted', () => {
    const gap = O.edgeSoldier.gapToPush;
    expect(gap.both[0]!).toBeGreaterThan(gap.both[1]!);
    expect(gap.abj[0]!).toBeLessThan(gap.abj[1]!);
    for (const engine of ['abj', 'jqe'] as const) {
      const cannon = O.crossedCannon.gapToPush[engine];
      expect(cannon[0]! + cannon[1]!).toBeLessThan(0);
      expect(clearly(O.edgeSoldier[engine], O.crossedCannon[engine])).toBe(true);
    }
  });

  it('the edge soldier still leads with four times the thinking, and only with both engines or jqe', () => {
    const more = run.moreThinking;
    expect(more.nodesPerMove).toBe(4 * run.nodesPerMove);
    expect(more.games).toBe(more.deals * 4);
    const gap = more.edgeSoldierGapToPush;
    expect(gap.both[0]!).toBeGreaterThan(gap.both[1]!);
    expect(gap.jqe[0]!).toBeGreaterThan(gap.jqe[1]!);
    expect(gap.abj[0]!).toBeLessThan(gap.abj[1]!);
  });

  it('push against crossed cannon: three clear, one level, one leaning, advisor the exception', () => {
    const push = O.soldierPush.flip;
    const cannon = O.crossedCannon.flip;
    for (const role of ['chariot', 'cannon', 'horse'] as const)
      expect(clearly(push[role], cannon[role])).toBe(true);
    expect(clearly(cannon.advisor, push.advisor)).toBe(true);
    expect(Math.abs(push.soldier[0]! - cannon.soldier[0]!)).toBeLessThan(1);
    expect(push.elephant[0]!).toBeGreaterThan(cannon.elephant[0]!);
    expect(clearly(push.elephant, cannon.elephant)).toBe(false);
  });

  it('Black takes a chariot on b10 in every game', () => {
    for (const reply of Object.values(O.cannonCapture.replies.chariot)) {
      expect(reply.move).toBe('a10-b10');
      expect(reply.count).toBe(reply.of);
    }
  });

  it('the replies the text describes are the only ones played', () => {
    const edge = O.edgeSoldier.replies;
    for (const role of ROLES) {
      for (const reply of Object.values(edge[role])) expect(reply.count).toBe(reply.of);
      expect(edge[role].abj.move === edge[role].jqe.move).toBe(role !== 'chariot');
    }
    for (const reply of Object.values(O.soldierPush.replies.chariot)) {
      expect(reply.move).toBe('e7-e6');
      expect(reply.count).toBe(reply.of);
    }
  });
});
