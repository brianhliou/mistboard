// Engine output → board-arrow specs for the review board's arrow overlay.
// Pure mapping (no DOM): the review glue feeds these to the interactive board's
// setArrows(). FSF xiangqi UCI matches our square notation, so
// fsfUciToXiangqiSquares is a plain split.
//
// Weight encodes how much the line GIVES UP against the best line, not its rank
// (ported from lila ui/analyse/src/autoShape.ts). Rank-indexed styling lies in
// both directions: three near-equal moves read as one good move and two bad
// ones, and a candidate that hangs a rook still gets a solid arrow. Here the
// best move is a fixed blue, alternates share one grey at constant opacity, and
// only the shaft width varies — so an alternate that is nearly as good is nearly
// as heavy, and one that is clearly worse thins out and then disappears.
//
// Opacity deliberately does NOT vary: two overlapping translucent arrows stack
// into a third apparent weight, which would read as a strength no line has.

import {
  fsfUciToFortressXiangqiMove,
  fsfUciToXiangqiSquares,
  isFortressXiangqiDropMove,
  type MoveJudgment,
  winPercent,
} from '@mistboard/game';
import type { FortressXiangqiBoardArrow } from '../../fortress-xiangqi-render.js';
import type { SvgBoardArrowStyle } from '../../svg-board-arrow.js';
import type { SvgBoardMarkerStyle } from '../../svg-board-marker.js';
import type { XiangqiBoardArrow } from '../../xiangqi-board.js';
import type { MarkArrowMove, MarkBetter } from '../analysis-marks.js';
import type { CevalLine } from './ceval.js';

export type EngineBoardArrow<Square extends string> = SvgBoardArrowStyle & {
  from: Square;
  to: Square;
};

export type EngineBoardMarker<Square extends string> = SvgBoardMarkerStyle & {
  square: Square;
  kind: 'circle';
};

type ParseEngineMove<Square extends string> = (uci: string) => { from?: Square; to: Square } | null;

export type EngineBoardOverlays<Square extends string> = {
  arrows: EngineBoardArrow<Square>[];
  markers: EngineBoardMarker<Square>[];
};

/** PV1 can also show the expected reply as a faint dashed second segment (the
 *  "length encodes strength" nod). OFF for now (2026-07-10): the dashed enemy
 *  arrow read as noise next to the ranked candidate arrows. */
export const SHOW_PV1_REPLY_SEGMENT = false;

// There is deliberately NO cap on the number of arrows: the MultiPV setting says
// how many lines to draw and ALT_CUTOFF_SHIFT decides which of them earn ink. A
// rank cap was a second, cruder filter in front of the real one — with the
// slider at 5 it silently drew 3, so moving the control did nothing, and five
// moves within 20cp were shown as three playable and two not. Bounded in
// practice by the slider's max and by the cutoff.

/** The best line: fixed weight, always drawn. Exported as the shape every
 *  hover preview borrows (review/hover-arrow.ts), so a previewed move and the
 *  engine's pick are the same arrow in different ink. */
export const BEST_STYLE = { opacity: 0.55, width: 14, head: 'large' } as const;

/** Engine-arrow inks. live-xiangqi.css paints the arrows with these same two
 *  colours (engine-arrows.test.ts holds the two in step); the TS copies colour the
 *  rings, which carry their colour as an attribute.
 *
 *  The best move's ink must out-ink the grey alternates against the board, or
 *  the ranking reads backwards: the earlier #2b6cb8 at 0.4 composited LIGHTER
 *  than #4a4a4a at 0.35 on the tan board (contrast 1.68 against 1.73), so a
 *  near-equal alternate looked heavier than the engine's pick. Compared
 *  2026-12-03 with Lichess's analysis board, where the best arrow sits about
 *  1.27x the grey's contrast on its light squares; the site's brand green at
 *  0.55 gives 1.25x on ours (2.17 against 1.73). At 0.4 the green composites too light, so the best arrow
 *  is more opaque than the alternates. */
export const ENGINE_BEST_INK = '#1f6f5b';
export const ENGINE_ALT_INK = '#4a4a4a';

/** The best ACTION when it has no travel (a flip, a drop): a ring on one point.
 *  It deliberately does NOT inherit BEST_STYLE's opacity. An arrow is 14 units
 *  wide and can afford to be translucent; a 5-unit ring at 0.4 washed out against
 *  the board and read as decoration rather than as the engine's pick. */
const BEST_MARKER_STYLE = { opacity: 0.95, width: 8 } as const;

/** Alternates: constant opacity, width from the win% gap (see ALT_WIDTH_*). */
const ALT_OPACITY = 0.35;

// Width ramp over the win-probability gap, in lila's units: `shift` is the
// fraction of a full win the line concedes, so 0 = as good as the best move and
// 1 = the difference between winning and losing. Past the cutoff the arrow is
// not drawn at all, which is what lets a forcing position show a single arrow.
//
// CALIBRATION: these three numbers are Stockfish-tuned, and winPercent's
// logistic constant carries the same caveat (see packages/game/src/analysis.ts).
// Pikafish's centipawn scale is similar but not identical. Retune here.
//
// The ramp runs in lila's width units (best line 15, alternates 12 down to 2) and
// is converted to ours through the best arrow's width, so an alternate as good
// as the best move is 12/15 of the best shaft on both sites. Feeding lila's 12
// straight into our 14-wide best arrow made the top alternate 86% of the best
// instead of 80%, one of the reasons the ranking read weaker than on Lichess.
const ALT_CUTOFF_SHIFT = 0.2;
const LILA_BEST_WIDTH = 15;
const LILA_ALT_WIDTH_MAX = 12;
const LILA_ALT_WIDTH_MIN = 2;
const LILA_ALT_WIDTH_SLOPE = 50; // 12 at shift 0, down to 2 at the cutoff

/** Shaft width of an alternate that concedes `shift` (see above) to the best line. */
export function altArrowWidth(shift: number): number {
  const lila = Math.max(
    LILA_ALT_WIDTH_MIN,
    Math.round(LILA_ALT_WIDTH_MAX - shift * LILA_ALT_WIDTH_SLOPE),
  );
  return Math.round(((lila * BEST_STYLE.width) / LILA_BEST_WIDTH) * 10) / 10;
}

const REPLY_STYLE = { opacity: 0.25, width: 7, dashed: true, head: 'large' } as const;

/** Win probability for a line, from the moving side's POV. Ceval scores are
 *  already side-to-move relative, so lines within one position are directly
 *  comparable and need no perspective flip. */
function lineWinPercent(line: CevalLine): number {
  return winPercent(line.scoreCp, line.mate);
}

/** Arrows for the first move of every MultiPV line, weakest first so the
 *  strongest renders on top. Alternates that concede too much are dropped
 *  entirely, so the count tracks the MultiPV setting AND the position: five
 *  near-equal moves draw five arrows, a forcing position draws one. When
 *  enabled, PV1's reply move is prepended as a faint dashed segment (bottom of
 *  the stack). */
export function engineArrowsFromLinesWithParser<Square extends string>(
  lines: readonly CevalLine[],
  parseMove: ParseEngineMove<Square>,
): EngineBoardArrow<Square>[] {
  return engineOverlaysFromLinesWithParser(lines, parseMove).arrows;
}

export function engineMarkersFromLinesWithParser<Square extends string>(
  lines: readonly CevalLine[],
  parseMove: ParseEngineMove<Square>,
): EngineBoardMarker<Square>[] {
  return engineOverlaysFromLinesWithParser(lines, parseMove).markers;
}

export function engineOverlaysFromLinesWithParser<Square extends string>(
  lines: readonly CevalLine[],
  parseMove: ParseEngineMove<Square>,
): EngineBoardOverlays<Square> {
  const ranked = [...lines].sort((a, b) => a.multipv - b.multipv);
  const best = ranked[0];
  if (!best) return { arrows: [], markers: [] };
  const bestWin = lineWinPercent(best);

  const arrows: EngineBoardArrow<Square>[] = [];
  const markers: EngineBoardMarker<Square>[] = [];
  const push = (
    move: { from?: Square; to: Square },
    style: SvgBoardArrowStyle & { className: string },
  ): void => {
    if (move.from && move.from !== move.to) {
      arrows.push({ from: move.from, to: move.to, ...style });
    } else {
      markers.push({
        square: move.to,
        kind: 'circle',
        className: style.className.replace('xq-arrow', 'engine-marker'),
        color: style.className === 'xq-arrow--alt' ? ENGINE_ALT_INK : ENGINE_BEST_INK,
        // A ring cannot carry an arrow's opacity: the arrow is a filled shape
        // several times the ring's stroke width, so the same alpha that reads as
        // "translucent arrow" reads as "barely there" on a thin outline. Lift the
        // alpha and floor the stroke, keeping the rank ordering (PV1 heavier than
        // its alternates) that the arrow widths encode.
        opacity: Math.min(0.95, (style.opacity ?? 0.4) + 0.5),
        width: Math.max(5, Math.round((style.width ?? 9) / 2)),
      });
    }
  };
  // Weakest first: later entries paint over earlier ones.
  for (let rank = ranked.length - 1; rank >= 1; rank -= 1) {
    const line = ranked[rank];
    if (!line) continue;
    const move = parseMove(line.pvUci[0] ?? '');
    if (!move) continue;
    // Negative shift = this line currently looks better than PV1, which happens
    // transiently mid-search before the ordering settles. Drop it rather than
    // drawing an alternate heavier than the best move.
    const shift = (bestWin - lineWinPercent(line)) / 100;
    if (shift < 0 || shift >= ALT_CUTOFF_SHIFT) continue;
    push(move, {
      opacity: ALT_OPACITY,
      head: 'large',
      width: altArrowWidth(shift),
      className: 'xq-arrow--alt',
    });
  }

  const bestMove = parseMove(best.pvUci[0] ?? '');
  if (bestMove) push(bestMove, { ...BEST_STYLE, className: 'xq-arrow--pv1' });

  if (SHOW_PV1_REPLY_SEGMENT) {
    const reply = parseMove(best.pvUci[1] ?? '');
    if (reply?.from && reply.from !== reply.to) {
      arrows.unshift({
        from: reply.from,
        to: reply.to,
        ...REPLY_STYLE,
        className: 'xq-arrow--pv1-reply',
      });
    }
  }
  return { arrows, markers };
}

export function engineArrowsFromLines(lines: readonly CevalLine[]): XiangqiBoardArrow[] {
  return engineArrowsFromLinesWithParser(lines, fsfUciToXiangqiSquares);
}

/** Threat-mode ink (#1284): the red of a drawn red arrow, so the other side's
 *  threat never reads as the engine's pick. live-xiangqi.css paints
 *  `.xq-arrow--threat` with it (engine-arrows.test.ts holds the two in step). */
export const ENGINE_THREAT_INK = '#b91c1c';

/** The threat line's first move as one red arrow, at the best arrow's weight:
 *  the move the other side would play if it were its turn. */
export function threatArrowsFromLines(lines: readonly CevalLine[]): XiangqiBoardArrow[] {
  const best = [...lines].sort((a, b) => a.multipv - b.multipv)[0];
  if (!best) return [];
  return engineArrowsFromLines([best]).map((arrow) => ({
    ...arrow,
    className: 'xq-arrow--threat',
    color: ENGINE_THREAT_INK,
  }));
}

/** Single best-move arrow from a whole-game analysis ply (server Pikafish path
 *  or the client sweep — both hand back our square notation). Empty when the
 *  move does not parse. */
export function bestMoveArrowWithParser<Square extends string>(
  uci: string | null | undefined,
  parseMove: ParseEngineMove<Square>,
): EngineBoardArrow<Square>[] {
  return bestMoveOverlaysWithParser(uci, parseMove).arrows;
}

export function bestMoveMarkerWithParser<Square extends string>(
  uci: string | null | undefined,
  parseMove: ParseEngineMove<Square>,
): EngineBoardMarker<Square>[] {
  return bestMoveOverlaysWithParser(uci, parseMove).markers;
}

export function bestMoveOverlaysWithParser<Square extends string>(
  uci: string | null | undefined,
  parseMove: ParseEngineMove<Square>,
): EngineBoardOverlays<Square> {
  const move = parseMove(uci ?? '');
  if (!move) return { arrows: [], markers: [] };
  if (move.from && move.from !== move.to) {
    return {
      arrows: [{ from: move.from, to: move.to, ...BEST_STYLE, className: 'xq-arrow--best' }],
      markers: [],
    };
  }
  return {
    arrows: [],
    markers: [
      {
        square: move.to,
        kind: 'circle',
        className: 'engine-marker--best',
        color: ENGINE_BEST_INK,
        ...BEST_MARKER_STYLE,
      },
    ],
  };
}

export function bestMoveArrow(uci: string | null | undefined): XiangqiBoardArrow[] {
  return bestMoveArrowWithParser(uci, fsfUciToXiangqiSquares);
}

/**
 * A chance ply's ranked alternatives (a reveal's or a flip's), as arrows: one move
 * each, never a line, because past a reveal there is no line to draw. The board-arrow
 * renderer has no labels, so rank reads the way the live engine's MultiPV arrows read:
 * the best is the fixed blue arrow, the others share one grey and thin out with the
 * win% they concede to it (same ramp and cutoff as engineOverlaysFromLinesWithParser),
 * so two near-equal choices look near-equal. Weakest first, so the best paints on top.
 * Moves that do not parse, or have no travel, are skipped.
 */
export function candidateArrowsWithParser<Square extends string>(
  moves: readonly MarkArrowMove[],
  parseMove: ParseEngineMove<Square>,
): EngineBoardArrow<Square>[] {
  const parsed = moves.flatMap((move) => {
    const squares = parseMove(move.uci);
    return squares?.from && squares.from !== squares.to
      ? [{ from: squares.from, to: squares.to, win: move.win }]
      : [];
  });
  const best = parsed[0];
  if (!best) return [];
  const arrows: EngineBoardArrow<Square>[] = [];
  for (let rank = parsed.length - 1; rank >= 1; rank -= 1) {
    const alt = parsed[rank];
    if (!alt) continue;
    const shift = best.win === undefined || alt.win === undefined ? 0 : (best.win - alt.win) / 100;
    if (shift < 0 || shift >= ALT_CUTOFF_SHIFT) continue;
    arrows.push({
      from: alt.from,
      to: alt.to,
      opacity: ALT_OPACITY,
      head: 'large',
      width: altArrowWidth(shift),
      className: 'xq-arrow--alt',
    });
  }
  arrows.push({ from: best.from, to: best.to, ...BEST_STYLE, className: 'xq-arrow--best' });
  return arrows;
}

/** The arrows for a judged move's better move(s), whatever kind the mark carries: the
 *  eval track's single best move, or a chance ply's weighted ranked set. Moves without
 *  travel (a flip, a drop) draw nothing here; the review rings them instead. */
export function betterMoveArrowsWithParser<Square extends string>(
  better: MarkBetter | null | undefined,
  parseMove: ParseEngineMove<Square>,
): EngineBoardArrow<Square>[] {
  if (!better) return [];
  return better.kind === 'move'
    ? bestMoveArrowWithParser(better.uci, parseMove)
    : candidateArrowsWithParser(better.moves, parseMove);
}

/** Fortress Xiangqi engine UCI -> board squares: a board move travels, a reserve drop
 *  ('Q@e5') has only its destination (so it rings instead of pointing). Shared by the
 *  review's overlays and the game embed's stored best-move arrows. */
export function parseFortressEngineMove(
  uci: string,
): { from?: FortressXiangqiBoardArrow['from']; to: FortressXiangqiBoardArrow['to'] } | null {
  const move = fsfUciToFortressXiangqiMove(uci);
  if (!move) return null;
  return isFortressXiangqiDropMove(move) ? { to: move.to } : move;
}

export type PlayedPoorJudgment = Exclude<MoveJudgment, null>;

/** Played poor-move inks: the same verdict palette as board-glyph-marker.css
 *  and review/move-list.css, so the board arrow and the badge never disagree.
 *  live-xiangqi.css paints `.xq-arrow--played-*` and `.engine-marker--played-*`
 *  with these same colours (engine-arrows.test.ts holds the two in step). */
export const ENGINE_POOR_INK: Readonly<Record<PlayedPoorJudgment, string>> = {
  inaccuracy: '#c29100',
  mistake: '#eb7500',
  blunder: '#e5222c',
};

export function isPlayedPoorJudgment(verdict: string | undefined): verdict is PlayedPoorJudgment {
  return verdict !== undefined && verdict in ENGINE_POOR_INK;
}

/** Played poor move: softer opacity (matching ALT_OPACITY) and a slightly
 *  thinner shaft than BEST_STYLE, painted underneath the best-move arrow so
 *  the green best-move arrow always layers cleanly on top. */
export const PLAYED_POOR_STYLE = { opacity: ALT_OPACITY, width: 11, head: 'large' } as const;

const PLAYED_POOR_MARKER_STYLE = { opacity: 0.7, width: 6 } as const;

export type PlayedMoveSquares<Square extends string = string> = {
  from?: Square;
  to: Square;
};

/** Played poor-move overlays: a verdict-coloured arrow for travel moves, or a
 *  subtle ring for flips/drops without travel. Empty when move or judgment is
 *  missing. */
export function playedPoorMoveOverlays<Square extends string>(
  move: PlayedMoveSquares<Square> | null | undefined,
  judgment: MoveJudgment | null | undefined,
): EngineBoardOverlays<Square> {
  if (!move || !judgment) return { arrows: [], markers: [] };
  const color = ENGINE_POOR_INK[judgment];
  if (move.from && move.from !== move.to) {
    return {
      arrows: [
        {
          from: move.from,
          to: move.to,
          ...PLAYED_POOR_STYLE,
          color,
          className: `xq-arrow--played-${judgment}`,
        },
      ],
      markers: [],
    };
  }
  return {
    arrows: [],
    markers: [
      {
        square: move.to,
        kind: 'circle',
        className: `engine-marker--played-${judgment}`,
        color,
        ...PLAYED_POOR_MARKER_STYLE,
      },
    ],
  };
}

export function playedPoorMoveArrow<Square extends string>(
  move: PlayedMoveSquares<Square> | null | undefined,
  judgment: MoveJudgment | null | undefined,
): EngineBoardArrow<Square>[] {
  return playedPoorMoveOverlays(move, judgment).arrows;
}

export function playedPoorMoveMarker<Square extends string>(
  move: PlayedMoveSquares<Square> | null | undefined,
  judgment: MoveJudgment | null | undefined,
): EngineBoardMarker<Square>[] {
  return playedPoorMoveOverlays(move, judgment).markers;
}

/** The point boards' (Go, Gomoku) form of the played poor move: a ring on the
 *  point played, in the played arrow's ink and fade. */
export type PlayedPointMark = { kind: 'played'; judgment: PlayedPoorJudgment };

export function playedPointRingAttributes(judgment: PlayedPoorJudgment): string {
  return `stroke="${ENGINE_POOR_INK[judgment]}" opacity="${PLAYED_POOR_STYLE.opacity}"`;
}

type ArrowEndpoints = { from: string; to: string; className?: string };
type MarkerSquare = { square: string; className?: string };

function asArrowEndpoints(arrow: unknown): ArrowEndpoints | null {
  if (typeof arrow !== 'object' || arrow === null) return null;
  const candidate = arrow as { from?: unknown; to?: unknown; className?: unknown };
  if (typeof candidate.from !== 'string' || typeof candidate.to !== 'string') return null;
  return {
    from: candidate.from,
    to: candidate.to,
    className: typeof candidate.className === 'string' ? candidate.className : undefined,
  };
}

function asMarkerSquare(marker: unknown): MarkerSquare | null {
  if (typeof marker !== 'object' || marker === null) return null;
  // A Go marker names its place by point number instead.
  const candidate = marker as { square?: unknown; point?: unknown; className?: unknown };
  const square = candidate.square ?? candidate.point;
  if (typeof square !== 'string' && typeof square !== 'number') return null;
  return {
    square: String(square),
    className: typeof candidate.className === 'string' ? candidate.className : undefined,
  };
}

function isBestArrowClass(className: string | undefined): boolean {
  if (!className) return false;
  return className.split(/\s+/).some((cls) => cls === 'xq-arrow--best' || cls === 'xq-arrow--pv1');
}

function isAltArrowClass(className: string | undefined): boolean {
  if (!className) return false;
  return className.split(/\s+/).includes('xq-arrow--alt');
}

/**
 * Layer played poor-move arrows underneath the engine/stored best-move arrows:
 *  - paint order: played poor-move arrows FIRST so the best-move arrow always
 *    layers cleanly on top;
 *  - never draw a duplicate arrow when the played move has the exact same
 *    `(from, to)` as the drawn best move (`xq-arrow--best` / `xq-arrow--pv1`);
 *  - if a MultiPV `xq-arrow--alt` shares the exact same `(from, to)` as a kept
 *    played poor-move arrow, drop the colliding alternate so the two translucent
 *    shafts do not stack.
 */
export function mergePlayedPoorMoveArrows<Arrow>(
  poorArrows: readonly Arrow[],
  bestArrows: readonly Arrow[],
): Arrow[] {
  if (poorArrows.length === 0) return [...bestArrows];
  const keptPoor = poorArrows.filter((poor) => {
    const p = asArrowEndpoints(poor);
    if (!p) return true;
    return !bestArrows.some((best) => {
      const b = asArrowEndpoints(best);
      return b !== null && b.from === p.from && b.to === p.to && isBestArrowClass(b.className);
    });
  });
  if (keptPoor.length === 0) return [...bestArrows];
  const keptKeys = new Set(
    keptPoor.flatMap((poor) => {
      const p = asArrowEndpoints(poor);
      return p ? [`${p.from}->${p.to}`] : [];
    }),
  );
  const filteredBest = bestArrows.filter((best) => {
    const b = asArrowEndpoints(best);
    if (!b || !isAltArrowClass(b.className)) return true;
    return !keptKeys.has(`${b.from}->${b.to}`);
  });
  return [...keptPoor, ...filteredBest];
}

/** Layer played poor-move markers (flips/drops/placed stones) underneath engine/stored
 *  markers, skipping any marker on a square already ringed by the engine. */
export function mergePlayedPoorMoveMarkers<Marker>(
  poorMarkers: readonly Marker[],
  bestMarkers: readonly Marker[],
): Marker[] {
  if (poorMarkers.length === 0) return [...bestMarkers];
  const occupied = new Set(
    bestMarkers.flatMap((marker) => {
      const m = asMarkerSquare(marker);
      return m ? [m.square] : [];
    }),
  );
  const keptPoor = poorMarkers.filter((poor) => {
    const p = asMarkerSquare(poor);
    return !p || !occupied.has(p.square);
  });
  return [...keptPoor, ...bestMarkers];
}
