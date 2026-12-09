// @vitest-environment happy-dom

import {
  type XmjAnalysisMove,
  type XmjHandState,
  type XmjTile,
  xmjAnalysisActor,
  xmjAnalysisApply,
  xmjAnalysisDeal,
  xmjAnalysisLegalMoves,
  xmjAnalysisMoveKey,
} from '@mistboard/game';
import { describe, expect, it } from 'vitest';
import {
  makeXmjAnalysisTreeAdapter,
  xmjAnalysisMoveLabel,
} from './xiangqi-mahjong-analysis-tree-adapter.js';

// Front first: east (the dealer) is dealt K R H C P in red, west the black
// general, two red soldiers and a black advisor, so east's soldier can be
// claimed for a triplet.
const FRONT: XmjTile[] = ['rK', 'rR', 'rH', 'rC', 'rP', 'bK', 'rP', 'rP', 'bA'];
const REST: XmjTile[] = [
  'rA',
  'rA',
  'rE',
  'rE',
  'rR',
  'rH',
  'rC',
  'rP',
  'rP',
  'bA',
  'bE',
  'bE',
  'bR',
  'bR',
  'bH',
  'bH',
  'bC',
  'bC',
  'bP',
  'bP',
  'bP',
  'bP',
  'bP',
];
const deal = (): XmjHandState => xmjAnalysisDeal([...FRONT, ...REST], 0, 3) as XmjHandState;

describe('xiangqi mahjong analysis tree adapter', () => {
  it('names the seat in every label, so a claim and the discard after it read as one seat', () => {
    const adapter = makeXmjAnalysisTreeAdapter();
    const line: XmjAnalysisMove[] = [
      { action: 'discard', tile: 'rP' },
      { action: 'claim', kind: 'pung', fromHand: ['rP', 'rP'] },
    ];
    let state = deal();
    const labels: string[] = [];
    const actors: Array<number | null> = [];
    for (const move of line) {
      expect(adapter.isLegal(state, move)).toBe(true);
      actors.push(xmjAnalysisActor(state));
      labels.push(adapter.moveLabel(move, state));
      state = adapter.applyMove(state, move);
    }
    // West claims and then discards: two west moves in a row.
    const after = xmjAnalysisLegalMoves(state)[0]!;
    actors.push(xmjAnalysisActor(state));
    labels.push(xmjAnalysisMoveLabel(after, state));
    expect(actors).toEqual([0, 1, 1]);
    expect(labels[0]).toMatch(/^East .*Red soldier$/i);
    expect(labels[1]).toMatch(/^West .*Red soldier$/i);
    expect(labels[2]).toMatch(/^West /);
    expect(new Set(labels).size).toBe(3);
  });

  it('labels a pass with its seat', () => {
    const state = xmjAnalysisApply(deal(), { action: 'discard', tile: 'rP' });
    expect(xmjAnalysisMoveLabel({ action: 'pass' }, state)).toBe('West passes');
  });

  it('round-trips every legal move key', () => {
    const adapter = makeXmjAnalysisTreeAdapter();
    const root = deal();
    const claim = xmjAnalysisApply(root, { action: 'discard', tile: 'rP' });
    for (const state of [root, claim]) {
      for (const move of xmjAnalysisLegalMoves(state)) {
        const key = adapter.moveKey(move);
        expect(key).toBe(xmjAnalysisMoveKey(move));
        expect(adapter.fromUci(key, state)).toEqual(move);
      }
    }
  });

  it('has no initial truth of its own: a mount without a dealt root is a wiring bug', () => {
    expect(() => makeXmjAnalysisTreeAdapter().initialTruth()).toThrow(/config\.root/);
  });
});
