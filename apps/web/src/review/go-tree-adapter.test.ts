import type { GoMove, GoState } from '@mistboard/game';
import { describe, expect, it } from 'vitest';
import { type GoCountAt, makeGoTreeAdapter } from './go-tree-adapter.js';

// 9x9 points are row-major from the bottom left: C3 = 20, D5 = 39, E5 = 40.
const C3 = 20;
const D5 = 39;
const E5 = 40;
const place = (point: number): GoMove => ({ type: 'place', point });
const pass: GoMove = { type: 'pass' };

function views(moves: readonly GoMove[], dead: readonly number[], countAt: GoCountAt) {
  const adapter = makeGoTreeAdapter(undefined, dead, countAt);
  let truth: GoState = adapter.initialTruth();
  const out = [adapter.project(truth)[0]!.view];
  for (const move of moves) {
    expect(adapter.isLegal(truth, move)).toBe(true);
    truth = adapter.applyMove(truth, move);
    out.push(adapter.project(truth)[0]!.view);
  }
  return out;
}

describe('Go review count', () => {
  const scored = [place(E5), place(D5), pass, pass];

  it("a scored game's final position shows the room's dead stones and its owner map", () => {
    const final = views(scored, [D5], scored.length).at(-1)!;
    expect(final.scoring?.dead).toEqual([D5]);
    // D5 is dead, so Black owns every point, D5 included.
    expect(final.scoring?.ownership.every((owner) => owner === 'black')).toBe(true);
  });

  it('a resigned or timed-out game shows no count, even after two passes', () => {
    expect(views(scored, [], 'none').every((view) => view.scoring === null)).toBe(true);
  });

  it('a resumed scoring replays to the real end and counts only the final position', () => {
    // Both pass, a stone resumes play, then both pass again.
    const resumed = [...scored, place(C3), pass, pass];
    const all = views(resumed, [D5], resumed.length);
    expect(all).toHaveLength(8);
    expect(all[4]!.state.phase).toBe('scoring');
    expect(all[4]!.scoring).toBeNull();
    expect(all[5]!.state.board[C3]).toBe('black');
    expect(all[7]!.scoring?.dead).toEqual([D5]);
  });

  it('a study counts every position both players passed in', () => {
    const all = views(scored, [D5], 'every');
    expect(all[4]!.scoring?.dead).toEqual([D5]);
    expect(all.slice(0, 4).every((view) => view.scoring === null)).toBe(true);
  });
});
