import {
  applyDuckXiangqiTurn,
  createInitialDuckXiangqiState,
  type DuckXiangqiSquare,
  duckXiangqiDuckDestinations,
  getDuckXiangqiPlayerView,
} from '@mistboard/game';
import { describe, expect, it } from 'vitest';
import {
  DUCK_TOKEN_SCALE,
  type DuckXiangqiBoardPhase,
  duckXiangqiBoardSvg,
  duckXiangqiClickResult,
  duckXiangqiGhostSvg,
} from './duck-xiangqi-board.js';
import { XIANGQI_LIVE_PIECE_SIZE } from './xiangqi-board.js';

const PIECE_PHASE = (selected: DuckXiangqiSquare | null): DuckXiangqiBoardPhase => ({
  kind: 'piece',
  selected,
});

function openingView(perspective: 'red' | 'black' = 'red') {
  return getDuckXiangqiPlayerView(createInitialDuckXiangqiState('t'), perspective);
}

/** The position after Red plays one full turn, so `duck` is on the board. */
function afterOneTurn() {
  const state = applyDuckXiangqiTurn(createInitialDuckXiangqiState('t'), {
    from: 'b3',
    to: 'e3',
    duckTo: 'e6',
  });
  if (!state) throw new Error('b3-e3@e6 should be a legal opening turn');
  return state;
}

// The click rules ARE the two-phase turn. Every bug this board has had lived in
// this function or in the list it is handed, so both are tested against the
// kernel rather than against a hand-written fixture.
describe('duckXiangqiClickResult', () => {
  it('selects a piece of the side to move', () => {
    const result = duckXiangqiClickResult({
      view: openingView(),
      seat: 'red',
      phase: PIECE_PHASE(null),
      targets: [],
      square: 'b3',
      capturesGeneral: () => false,
    });
    expect(result).toEqual({ kind: 'select', square: 'b3' });
  });

  it('ignores every click from the seat that is not to move', () => {
    const result = duckXiangqiClickResult({
      view: openingView('black'),
      seat: 'black',
      phase: PIECE_PHASE(null),
      targets: [],
      square: 'b8',
      capturesGeneral: () => false,
    });
    expect(result).toEqual({ kind: 'noop' });
  });

  it('arms phase two instead of sending, and sends NOTHING for the piece move', () => {
    const result = duckXiangqiClickResult({
      view: openingView(),
      seat: 'red',
      phase: PIECE_PHASE('b3'),
      targets: ['e3'],
      square: 'e3',
      capturesGeneral: () => false,
    });
    expect(result).toEqual({ kind: 'await-duck', move: { from: 'b3', to: 'e3' } });
  });

  it('completes the turn on the duck click, as ONE message', () => {
    const result = duckXiangqiClickResult({
      view: openingView(),
      seat: 'red',
      phase: { kind: 'duck', move: { from: 'b3', to: 'e3' } },
      targets: ['e6'],
      square: 'e6',
      capturesGeneral: () => false,
    });
    expect(result).toEqual({ kind: 'turn', turn: { from: 'b3', to: 'e3', duckTo: 'e6' } });
  });

  it('abandons the whole turn when phase two is clicked off-target', () => {
    const result = duckXiangqiClickResult({
      view: openingView(),
      seat: 'red',
      phase: { kind: 'duck', move: { from: 'b3', to: 'e3' } },
      targets: ['e6'],
      square: 'a1',
      capturesGeneral: () => false,
    });
    expect(result).toEqual({ kind: 'clear' });
  });

  it('finishes a general capture in ONE click, with duckTo null', () => {
    const result = duckXiangqiClickResult({
      view: openingView(),
      seat: 'red',
      phase: PIECE_PHASE('b3'),
      targets: ['e10'],
      square: 'e10',
      capturesGeneral: () => true,
    });
    expect(result).toEqual({ kind: 'turn', turn: { from: 'b3', to: 'e10', duckTo: null } });
  });

  // The regression that made the board look broken: the duck-target list the
  // caller derives has to contain the squares the caller then draws, or every
  // click in phase two reads as off-target and silently cancels the turn.
  it('accepts every duck square the kernel offers', () => {
    const view = openingView();
    const targets = duckXiangqiDuckDestinations(view.board, view.duck, 'b3', 'e3');
    expect(targets.length).toBe(58);
    for (const square of targets) {
      expect(
        duckXiangqiClickResult({
          view,
          seat: 'red',
          phase: { kind: 'duck', move: { from: 'b3', to: 'e3' } },
          targets,
          square,
          capturesGeneral: () => false,
        }).kind,
      ).toBe('turn');
    }
  });

  it('never offers the point the duck already stands on', () => {
    const state = afterOneTurn();
    expect(state.duck).toBe('e6');
    const targets = duckXiangqiDuckDestinations(state.board, state.duck, 'b8', 'e8');
    expect(targets).not.toContain('e6');
    expect(targets.length).toBe(57);
  });
});

describe('duckXiangqiBoardSvg', () => {
  it('draws the duck as its own token, not as a piece', () => {
    const view = getDuckXiangqiPlayerView(afterOneTurn(), 'red');
    const svg = duckXiangqiBoardSvg(view, 'red', {
      interactive: true,
      phase: PIECE_PHASE(null),
      targets: [],
    });
    expect(svg).toContain('data-duck-square="e6"');
    expect(svg).toContain('/piece-sets/xiangqi/animal-dobutsu/duck.png');
    // A duck drawn through the piece renderer would carry a piece slot.
    expect(svg).not.toContain('data-piece-square="e6"');
  });

  // ONE drawing, every set: the duck is an object rather than a role, so it has
  // no per-idiom form to switch to. Only its FRAME follows the set.
  it('draws the same duck in every piece set', () => {
    const view = getDuckXiangqiPlayerView(afterOneTurn(), 'red');
    const sets = [
      'international',
      'animal-dobutsu',
      'traditional',
      'simplified',
      'lacquer',
      'wood',
      'book',
      'brush',
      'clerical',
    ] as const;
    // Sets that seat the duck on no disc of its own: the asset sets that frame
    // it on their colour-neutral back.
    const ringless = new Set<string>(['wood', 'brush', 'clerical']);
    for (const pieceSet of sets) {
      const svg = duckXiangqiBoardSvg(view, 'red', {
        interactive: false,
        phase: PIECE_PHASE(null),
        targets: [],
        pieceSet,
      });
      expect(svg, pieceSet).toContain('/piece-sets/xiangqi/animal-dobutsu/duck.png');
      const start = svg.indexOf('<g class="dkx-duck');
      const duck = svg.slice(start, svg.indexOf('</g></g>', start) + 8);
      // The international and Dobutsu sets ring both seats' pieces in one thin
      // dark edge, so the duck wears that same edge: it says no seat there and
      // matches the pieces around it (2026-11-29; it wore the variant's gold).
      // The glyph sets ring each piece in its seat's ink, so a dark ring would
      // seat the duck with Black; there it keeps the variant's gold (#b8860b),
      // never a seat's red or black.
      if (pieceSet === 'international') {
        expect(duck, pieceSet).toContain('stroke="#202427" stroke-width="2.8"');
        expect(duck, pieceSet).not.toContain('#b8860b');
      } else if (pieceSet === 'animal-dobutsu') {
        expect(duck, pieceSet).toContain('stroke="#283a47" stroke-width="2.8"');
        expect(duck, pieceSet).not.toContain('#b8860b');
      } else if (!ringless.has(pieceSet)) {
        expect(duck, pieceSet).toContain('#b8860b');
      }
      // No set draws the thick bright-gold pop ring over the duck any more.
      expect(duck, pieceSet).not.toContain('dkx-duck-ring');
      expect(duck, pieceSet).not.toContain('#f2b705');
    }
  });

  // Phase one and phase two must not look alike: a player who has just moved and
  // sees dots again has to know instantly which question is being asked.
  it('marks phase one with the shared hint dot and phase two with the duck mark', () => {
    const view = openingView();
    const one = duckXiangqiBoardSvg(view, 'red', {
      interactive: true,
      phase: PIECE_PHASE('b3'),
      targets: ['e3'],
    });
    expect(one).toContain('xq-live-hint-dot');
    expect(one).not.toContain('dkx-target--duck');

    const two = duckXiangqiBoardSvg(view, 'red', {
      interactive: true,
      phase: { kind: 'duck', move: { from: 'b3', to: 'e3' } },
      targets: ['e6'],
    });
    expect(two).toContain('dkx-target--duck');
    expect(two).not.toContain('xq-live-hint-dot');
  });

  it('shows the piece at its destination while the duck is pending', () => {
    const view = openingView();
    const svg = duckXiangqiBoardSvg(view, 'red', {
      interactive: true,
      phase: { kind: 'duck', move: { from: 'b3', to: 'e3' } },
      targets: ['e6'],
    });
    expect(svg).toContain('data-piece-square="e3"');
    expect(svg).not.toContain('data-piece-square="b3"');
  });

  // Every point is clickable, including empty ones: a duck placement must be
  // exactly as easy to hit as a piece.
  it('gives all ninety points a hit area when interactive', () => {
    const svg = duckXiangqiBoardSvg(openingView(), 'red', {
      interactive: true,
      phase: PIECE_PHASE(null),
      targets: [],
    });
    expect(svg.match(/data-square="/g)?.length).toBe(90);
  });

  // 'Square grid' never reached this board: the renderer defaulted to the lined
  // board and no caller passed a layout, while the page CSS already sized for it.
  it('follows the square-grid preference, with the square-grid last-move marks', () => {
    window.history.replaceState({}, '', '/?xqLayout=cell');
    try {
      const svg = duckXiangqiBoardSvg(
        { ...openingView(), lastMove: { from: 'b3', to: 'e3' } },
        'red',
        {
          interactive: false,
          phase: PIECE_PHASE(null),
          targets: [],
        },
      );
      expect(svg).toContain('data-xiangqi-layout="cell"');
      expect(svg.match(/xq-live-lastmove-origin/g)).toHaveLength(1);
      expect(svg.match(/xq-live-lastmove-square/g)).toHaveLength(1);
      expect(svg.match(/xq-live-lastmove-piece-ring/g)).toHaveLength(1);
    } finally {
      window.history.replaceState({}, '', '/');
    }
  });

  it('draws right-click arrows and circles', () => {
    const svg = duckXiangqiBoardSvg(openingView(), 'red', {
      interactive: true,
      phase: PIECE_PHASE(null),
      targets: [],
      arrows: [{ from: 'c4', to: 'c6', className: 'xq-arrow--draw' }],
      markers: [{ square: 'e5', kind: 'circle', className: 'xq-shape--green' }],
    });
    expect(svg).toContain('xq-arrow--draw');
    expect(svg).toContain('xq-marker--circle');
  });
});

// The duck has to be the first thing the eye finds (Brian, 2026-10-06: "more
// popping"): larger than a piece, a thick bright ring, a shadow that lifts it
// off the board, and a landing that plays once when it arrives. No dark outer
// rim: that was tried in the spike and turned down.
describe('the duck token', () => {
  const view = () => getDuckXiangqiPlayerView(afterOneTurn(), 'red');
  const duckGroup = (svg: string) => {
    const start = svg.indexOf('<g class="dkx-duck');
    return svg.slice(start, svg.indexOf('</g></g>', start) + 8);
  };

  it('is drawn the size of a piece, with the thin edge its set gives pieces and no shadow', () => {
    const svg = duckXiangqiBoardSvg(view(), 'red', {
      interactive: true,
      phase: PIECE_PHASE(null),
      targets: [],
      pieceSet: 'international',
    });
    const duck = duckGroup(svg);
    // Pieces reach 98% of the gap since 2026-10-14, so a larger duck would run
    // into its neighbours.
    expect(DUCK_TOKEN_SCALE).toBe(1);
    expect(duck).toContain(`scale(${(XIANGQI_LIVE_PIECE_SIZE * DUCK_TOKEN_SCALE) / 100})`);
    // The thin dark edge every international piece has, not the thick
    // bright-gold ring drawn over it until 2026-11-29.
    expect(duck).toContain('stroke="#202427" stroke-width="2.8"');
    expect(duck).not.toContain('dkx-duck-ring');
    expect(duck).not.toContain('#f2b705');
    // Flat like every piece on the board (2026-10-08): a shadow was the
    // board's only 3D effect.
    expect(svg).not.toContain('dkx-duck-shadow');
    expect(duck).not.toContain('filter=');
    // The spike's dark outer rim stays out.
    expect(duck).not.toContain('#5c3d00');
  });

  it('plays its landing only on the render the caller marks as a landing', () => {
    const base = { interactive: true, phase: PIECE_PHASE(null), targets: [] };
    expect(duckXiangqiBoardSvg(view(), 'red', base)).not.toContain('dkx-duck--landed');
    expect(duckXiangqiBoardSvg(view(), 'red', { ...base, duckLanded: false })).not.toContain(
      'dkx-duck--landed',
    );
    expect(duckXiangqiBoardSvg(view(), 'red', { ...base, duckLanded: true })).toContain(
      'dkx-duck dkx-duck--landed',
    );
  });

  it('previews at the same size and edge as the real duck', () => {
    const ghost = duckXiangqiGhostSvg('e5', 'red', 'intersection', 'international');
    expect(ghost).toContain(`scale(${(XIANGQI_LIVE_PIECE_SIZE * DUCK_TOKEN_SCALE) / 100})`);
    expect(ghost).toContain('stroke="#202427" stroke-width="2.8"');
    expect(ghost).not.toContain('dkx-duck-ring');
  });
});
