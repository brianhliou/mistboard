import assert from 'node:assert/strict';
import test from 'node:test';
import {
  type XmjHandState,
  type XmjTaiTable,
  type XmjTile,
  xmjHandOver,
  xmjOrderedTiles,
  xmjShuffle,
} from './xiangqi-mahjong.js';
import {
  parseXmjAnalysisMoveKey,
  parseXmjHandText,
  xmjAnalysisActor,
  xmjAnalysisApply,
  xmjAnalysisDeal,
  xmjAnalysisIsLegal,
  xmjAnalysisLegalMoves,
  xmjAnalysisMoveKey,
  xmjAnalysisView,
  xmjHandToText,
} from './xiangqi-mahjong-analysis.js';

function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/** Every position of one hand played by random legal moves. */
function playOut(seed: number, table: XmjTaiTable): XmjHandState[] {
  const random = seeded(seed);
  const wall = xmjShuffle(random, xmjOrderedTiles());
  let state = xmjAnalysisDeal(wall, (seed % 2) as 0 | 1, table) as XmjHandState;
  const seen = [state];
  while (!xmjHandOver(state)) {
    const moves = xmjAnalysisLegalMoves(state);
    const move = moves[Math.floor(random() * moves.length)];
    if (!move) throw new Error('no legal move in an unfinished hand');
    const next = xmjAnalysisApply(state, move);
    assert.notEqual(next, state);
    state = next;
    seen.push(state);
  }
  return seen;
}

// A wall chosen so the first moves are known, front first: east deals KAAEE
// (no win on), west holds kaae, and the wall starts with a red chariot.
const FIXED: XmjTile[] = [
  'rK',
  'rA',
  'rA',
  'rE',
  'rE',
  'bK',
  'bA',
  'bA',
  'bE',
  'rR',
  'bR',
  'rR',
  'bR',
  'rH',
  'bH',
  'rH',
  'bH',
  'rC',
  'bC',
  'rC',
  'bC',
  'rP',
  'rP',
  'rP',
  'rP',
  'rP',
  'bP',
  'bP',
  'bP',
  'bP',
  'bP',
  'bE',
];

test('xmj analysis text round-trips every position of random hands on every table', () => {
  let positions = 0;
  let won = 0;
  let exhausted = 0;
  let melded = 0;
  for (const table of [1, 2, 3] as const) {
    for (let seed = 1; seed <= 40; seed += 1) {
      for (const state of playOut(seed * 7 + table, table)) {
        const text = xmjHandToText(state);
        const back = parseXmjHandText(text);
        assert.deepEqual(back, state, text);
        assert.equal(xmjHandToText(back as XmjHandState), text);
        positions += 1;
        if (state.phase.type === 'won') won += 1;
        if (state.phase.type === 'exhausted') exhausted += 1;
        if (state.melds[0].length + state.melds[1].length > 0) melded += 1;
      }
    }
  }
  // The sample reaches both endings and claimed sets, so every parser branch ran.
  assert.ok(positions > 1000, `positions ${positions}`);
  assert.ok(won > 0, 'no won hand in the sample');
  assert.ok(exhausted > 0, 'no exhausted hand in the sample');
  assert.ok(melded > 0, 'no claimed set in the sample');
});

test('xmj analysis text writes a fresh deal as the module comment describes', () => {
  const state = xmjAnalysisDeal(FIXED, 0, 3) as XmjHandState;
  assert.equal(
    xmjHandToText(state),
    'KAAEE/kaae -/- -/- RrRrHhHhCcCcPPPPPpppppe 00 D1- 3 0.0.0.00',
  );
  assert.equal(xmjAnalysisDeal(FIXED.slice(1), 0, 3), null);
});

for (const [why, text] of [
  ['too few fields', 'KAAEE/kaae -/- -/- RrRrHhHhCcCcPPPPPpppppe 00 D1- 3'],
  ['a letter that is no tile', 'KAAEX/kaae -/- -/- RrRrHhHhCcCcPPPPPpppppe 00 D1- 3 0.0.0.00'],
  ['a tile missing', 'KAAEE/kaae -/- -/- RrRrHhHhCcCcPPPPPpppp 00 D1- 3 0.0.0.00'],
  ['a second red king', 'KKAEE/kaae -/- -/- RrRrHhHhCcCcPPPPPpppppe 00 D1- 3 0.0.0.00'],
  ['draws the wall does not show', 'KAAEE/kaae -/- -/- RrRrHhHhCcCcPPPPPpppppe 00 D1- 3 1.0.0.00'],
  ['a seat that is not 0 or 1', 'KAAEE/kaae -/- -/- RrRrHhHhCcCcPPPPPpppppe 02 D1- 3 0.0.0.00'],
  ['an unknown table', 'KAAEE/kaae -/- -/- RrRrHhHhCcCcPPPPPpppppe 00 D1- 4 0.0.0.00'],
  ['a declaration off table 3', 'KAAEE/kaae -/- -/- RrRrHhHhCcCcPPPPPpppppe 00 D1- 2 0.0.0.00'],
  ['the wrong seat to discard', 'KAAEE/kaae -/- -/- RrRrHhHhCcCcPPPPPpppppe 01 D1- 3 0.0.0.00'],
  ['a drawn tile not in hand', 'KAAEE/kaae -/- -/- RrRrHhHhCcCcPPPPPpppppe 00 D1R 3 0.0.0.00'],
  ['a win the hand does not make', 'KAAEE/kaae -/- -/- RrRrHhHhCcCcPPPPPpppppe 00 WsK 3 0.0.0.00'],
  ['a run-out with tiles left', 'KAAE/kaae -/- E/- RrRrHhHhCcCcPPPPPpppppe 01 X 3 0.0.0.00'],
  ['a meld that is no meld', 'KA/kaae AEE/- -/- RrRrHhHhCcCcPPPPPpppppe 00 D0- 3 0.0.0.00'],
] as const) {
  test(`xmj analysis text rejects ${why}`, () => {
    assert.equal(parseXmjHandText(text), null);
  });
}

test('xmj analysis text accepts the same position with only the faulty field fixed', () => {
  // The control for the rejections above: each starts from this valid text.
  assert.notEqual(
    parseXmjHandText('KAAEE/kaae -/- -/- RrRrHhHhCcCcPPPPPpppppe 00 D1- 3 0.0.0.00'),
    null,
  );
});

test('xmj analysis move keys round-trip every legal move and reject malformed ones', () => {
  for (const state of [...playOut(11, 3), ...playOut(12, 1)]) {
    for (const move of xmjAnalysisLegalMoves(state)) {
      const key = xmjAnalysisMoveKey(move);
      assert.match(key, /^[A-Za-z.]+$/);
      assert.deepEqual(parseXmjAnalysisMoveKey(key), move);
    }
  }
  for (const bad of ['', 'd', 'd.X', 'd.KK', 'cp.K', 'cw.K', 'x', 'r.']) {
    assert.equal(parseXmjAnalysisMoveKey(bad), null, bad);
  }
});

test('xmj analysis plays a discard and the draw behind it from the fixed wall', () => {
  const deal = xmjAnalysisDeal(FIXED, 0, 3) as XmjHandState;
  assert.equal(xmjAnalysisActor(deal), 0);
  // West cannot claim east's elephant (no soldier pair, no 帥仕相 run of its
  // colour), so the window settles and west draws the front tile, a red chariot.
  const next = xmjAnalysisApply(deal, { action: 'discard', tile: 'rE' });
  assert.deepEqual(next.discards[0], ['rE']);
  assert.deepEqual(next.hands[1], ['rR', 'bK', 'bA', 'bA', 'bE']);
  assert.equal(next.wall.length, 22);
  assert.equal(next.turn, 1);
  assert.deepEqual(next.phase, { type: 'discard', mayWin: true, drawn: 'rR' });
  // An illegal move changes nothing.
  assert.equal(xmjAnalysisIsLegal(next, { action: 'discard', tile: 'rK' }), false);
  assert.equal(xmjAnalysisApply(next, { action: 'discard', tile: 'rK' }), next);
});

test('xmj analysis leaves a claim window open when a claim is in it', () => {
  for (let seed = 1; seed < 200; seed += 1) {
    const open = playOut(seed, 3).find(
      (s) => s.phase.type === 'claim' && xmjAnalysisLegalMoves(s).length > 1,
    );
    if (!open) continue;
    assert.deepEqual(xmjAnalysisLegalMoves(open).at(-1), { action: 'pass' });
    const view = xmjAnalysisView(open, 'east');
    assert.ok(view.legal.claims.length > 0);
    assert.equal(view.legal.pass, true);
    return;
  }
  assert.fail('no claim window in 200 random hands');
});

test('xmj analysis view shows both hands face up, whoever sits at the foot', () => {
  const deal = xmjAnalysisDeal(FIXED, 0, 3) as XmjHandState;
  for (const bottom of ['east', 'west'] as const) {
    const view = xmjAnalysisView(deal, bottom);
    assert.equal(view.perspective, bottom);
    assert.deepEqual(view.hands.east, deal.hands[0]);
    assert.deepEqual(view.hands.west, deal.hands[1]);
    assert.ok(view.legal.discard.length > 0);
    assert.equal(view.between, false);
    assert.equal(view.handsInMatch, 1);
  }
});
