// SVG Go board for 9x9, 13x13 and 19x19 (#1231, slice 3). Pure string output,
// browser- and server-safe; nothing here registers a variant or a route.
//
// Layout follows the Gomoku board (same 32-unit point gap and lattice helpers,
// intersection-board.ts): A1 is the bottom-left point and the board never
// rotates with the seat. Coordinates sit on the left and bottom, letters A-T
// without I as in the kernel.
//
// Marks:
// - last move: a ring inside the stone (intersection boards ring the piece;
//   Go stones nearly touch, so the ring lives inside the disc, not around it);
// - ghost: the pending stone at half opacity (place-then-confirm, go-input.ts);
// - hover: one hidden stone in the mover's colour that the page moves to the
//   point under a mouse (view.hover), as Gomoku previews a stone;
// - forbidden: a cross on a point the viewer just tapped that ko, superko or
//   suicide forbids; the reason text comes from goForbiddenMessage;
// - scoring: dead stones dimmed and crossed out, territory as small squares in
//   the owner's colour (on empty points and on dead stones), neutral points
//   unmarked.
//
// Colours are CSS custom properties with literal fallbacks, so the board takes
// the site's board colour (--xq-live-board-bg / --xq-live-ink) in both themes
// and still renders standalone. Nothing animates.

import { formatGoPoint, type GoBoardSize, type GoColor, type GoScore } from '@mistboard/game';
import {
  createIntersectionGeometry,
  type IntersectionGeometry,
  intersectionGridLineSvg,
  intersectionStarPoints,
} from './intersection-board.js';

/** Point gap in viewBox units (the Gomoku board's). */
export const GO_CELL = 32;
const STONE_R = 15;
// Labels sit in the wood outside the edge stones, so the margin is a little
// wider than Gomoku's 32: a stone on the first line would otherwise cover
// them. Cut from 44 (and labels from 12 to 9.5) so the frame reads slim.
const COORD_PAD = 34;
// Phone frame: the labels keep about 1 unit clear of a first-line stone's
// rim, and a 9x9 board 390px wide gets 41px between points.
const COMPACT_COORD_PAD = 24;
const BARE_PAD = 20;

export type GoForbiddenReason = 'ko' | 'superko' | 'suicide';

export type GoBoardView = {
  readonly size: GoBoardSize;
  /** Row-major from the bottom-left, as the kernel stores it. */
  readonly board: readonly (GoColor | null)[];
  readonly lastMove?: number | null;
  /** Pending stone of place-then-confirm input. */
  readonly ghost?: { readonly point: number; readonly color: GoColor } | null;
  /** Colour of the hover preview; an interactive board then carries one hidden
   * stone (data-go-hover) for the page to place under a mouse. */
  readonly hover?: GoColor | null;
  readonly forbidden?: { readonly point: number; readonly reason: GoForbiddenReason } | null;
  /** Scoring phase: scoreGo(state, dead).score, or the finalized result. */
  readonly scoring?: Pick<GoScore, 'dead' | 'ownership'> | null;
};

export type GoPointInfo = {
  readonly point: number;
  readonly coordinate: string;
  readonly stone: GoColor | null;
  readonly dead: boolean;
  /** Territory owner of an empty or dead point in scoring; null otherwise. */
  readonly territory: GoColor | null;
  readonly lastMove: boolean;
  readonly ghost: GoColor | null;
  readonly forbidden: GoForbiddenReason | null;
};

export type GoBoardOptions = {
  /** Left and bottom labels. Default true; off narrows the wood margin. */
  readonly coordinates?: boolean;
  /** Narrower labelled margin for a phone-width 9x9 board. Default false; ignored
   * above 9x9, whose two-digit row labels need the full margin. */
  readonly compact?: boolean;
  /** Hit targets with role="button" per point. Default false (a static image). */
  readonly interactive?: boolean;
  /** Points that respond to a tap (legal points, or stones in scoring). Default all. */
  readonly actionable?: ReadonlySet<number> | null;
  /** Accessible name per point; default English (goPointLabel). */
  readonly pointLabel?: (info: GoPointInfo) => string;
  /** Name of the whole board when it is a static image. */
  readonly label?: string;
  /** Embed GO_BOARD_CSS in the SVG. Default true; a page that loads it once can turn it off. */
  readonly includeStyle?: boolean;
};

/** Board geometry for a size; the pointer helpers in go-input.ts take the same one. */
export function goBoardGeometry(
  size: GoBoardSize,
  coordinates = true,
  compact = false,
): IntersectionGeometry {
  return createIntersectionGeometry({
    size,
    cell: GO_CELL,
    pad: coordinates ? (compact && size === 9 ? COMPACT_COORD_PAD : COORD_PAD) : BARE_PAD,
  });
}

/** Rendered gap between neighbouring points for a board drawn `boardWidthPx` wide. */
export function goPointSpacingPx(
  size: GoBoardSize,
  boardWidthPx: number,
  coordinates = true,
  compact = false,
): number {
  return (boardWidthPx * GO_CELL) / goBoardGeometry(size, coordinates, compact).edge;
}

const STONE_WORD: Record<GoColor, string> = { black: 'black', white: 'white' };
const FORBIDDEN_WORD: Record<GoForbiddenReason, string> = {
  ko: 'ko, cannot retake yet',
  superko: 'repeats an earlier position',
  suicide: 'no liberties',
};

const FORBIDDEN_MESSAGE: Record<GoForbiddenReason, string> = {
  ko: 'Ko: you cannot retake here until you have played elsewhere.',
  superko: 'That move would repeat an earlier board position.',
  suicide: 'That stone would have no liberties.',
};

/** English notice text for a forbidden tap, for a bubble beside the board. */
export function goForbiddenMessage(reason: GoForbiddenReason): string {
  return FORBIDDEN_MESSAGE[reason];
}

/** Default English accessible name: "D4, black stone, last move". */
export function goPointLabel(info: GoPointInfo): string {
  const parts = [info.coordinate];
  parts.push(info.stone ? `${STONE_WORD[info.stone]} stone` : 'empty');
  if (info.dead) parts.push('dead');
  if (info.territory && !info.stone) parts.push(`${STONE_WORD[info.territory]} territory`);
  if (info.lastMove) parts.push('last move');
  if (info.ghost) parts.push(`${STONE_WORD[info.ghost]} stone to confirm`);
  if (info.forbidden) parts.push(`illegal: ${FORBIDDEN_WORD[info.forbidden]}`);
  return parts.join(', ');
}

function esc(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Label size grows with the point count so a 19x19 label stays legible once
// the whole board is scaled down to a phone (about 9px at 390px wide).
function coordinateFontSize(size: GoBoardSize): number {
  return size === 19 ? 15 : size === 13 ? 13.5 : 9.5;
}

export const GO_BOARD_CSS = `.go-board{--go-wood:var(--go-board-bg,var(--xq-live-board-bg,#f5dca8));--go-ink:var(--go-board-ink,var(--xq-live-ink,#5a3a14));--go-black:#1f1f1f;--go-black-edge:#050505;--go-white:#faf7ee;--go-white-edge:#7d735f;--go-last:#d65330;--go-forbidden:#c4291c;--go-focus:var(--site-brand-accent,#2f7d68);display:block;width:100%;height:auto;user-select:none;-webkit-user-select:none;touch-action:manipulation}
.go-wood{fill:var(--go-wood)}
.go-grid{stroke:var(--go-ink);stroke-width:1px;vector-effect:non-scaling-stroke;fill:none}
.go-edge{stroke:var(--go-ink);stroke-width:1.6px;vector-effect:non-scaling-stroke;fill:none}
.go-star{fill:var(--go-ink)}
.go-coordinate{fill:var(--go-ink);font-family:system-ui,-apple-system,"Segoe UI",sans-serif;font-weight:500;text-anchor:middle;dominant-baseline:central}
.go-stone{stroke-width:1.2}
.go-stone--black{fill:var(--go-black);stroke:var(--go-black-edge)}
.go-stone--white{fill:var(--go-white);stroke:var(--go-white-edge)}
.go-dead{opacity:.42}
.go-dead-mark{fill:none;stroke:var(--go-ink);stroke-width:2;stroke-linecap:round}
.go-ghost{opacity:.5;pointer-events:none}
.go-hover{opacity:.4}
.go-last{fill:none;stroke:var(--go-last);stroke-width:2.6}
.go-territory--black{fill:var(--go-black);stroke:var(--go-black-edge);stroke-width:.8}
.go-territory--white{fill:var(--go-white);stroke:var(--go-black-edge);stroke-width:1.2}
.go-forbidden{fill:none;stroke:var(--go-forbidden);stroke-width:3.2;stroke-linecap:round}
.go-hit{fill:transparent}
.go-hit[aria-disabled="false"]{cursor:pointer}
.go-hit:focus{outline:none}
.go-hit:focus-visible{stroke:var(--go-focus);stroke-width:2.5}`;

/** The board as one SVG string. */
export function renderGoBoardSvg(view: GoBoardView, options: GoBoardOptions = {}): string {
  const { size, board } = view;
  if (board.length !== size * size)
    throw new Error(`A ${size}x${size} Go board needs ${size * size} points`);
  const coordinates = options.coordinates ?? true;
  const interactive = options.interactive ?? false;
  const labelFor = options.pointLabel ?? goPointLabel;
  const geo = goBoardGeometry(size, coordinates, options.compact ?? false);
  const { edge } = geo;
  const dead = new Set(view.scoring?.dead ?? []);
  const ownership = view.scoring?.ownership ?? null;
  const at = (point: number) => ({ x: geo.x(point % size), y: geo.y(Math.floor(point / size)) });

  const out: string[] = [
    `<svg class="go-board go-board--${size}" viewBox="0 0 ${edge} ${edge}" xmlns="http://www.w3.org/2000/svg" data-go-size="${size}"${
      interactive ? ' role="group"' : ' role="img"'
    } aria-label="${esc(options.label ?? `Go board, ${size} by ${size}`)}">`,
  ];
  if (options.includeStyle ?? true) out.push(`<style>${GO_BOARD_CSS}</style>`);
  out.push(`<rect class="go-wood" width="${edge}" height="${edge}"/>`);

  // Furniture: lattice, heavier outer line, star points, coordinates.
  for (let i = 0; i < size; i += 1) out.push(intersectionGridLineSvg(geo, i, 'go-grid'));
  const far = edge - geo.pad;
  out.push(
    `<rect class="go-edge" x="${geo.pad}" y="${geo.pad}" width="${far - geo.pad}" height="${far - geo.pad}"/>`,
  );
  for (const { col, row } of intersectionStarPoints(size)) {
    out.push(`<circle class="go-star" cx="${geo.x(col)}" cy="${geo.y(row)}" r="3.4"/>`);
  }
  if (coordinates) {
    const font = coordinateFontSize(size);
    // Centred between the board edge and the outer stones' rims.
    const mid = (geo.pad - STONE_R) / 2;
    out.push(`<g class="go-coordinates" font-size="${font}" aria-hidden="true">`);
    for (let i = 0; i < size; i += 1) {
      const name = formatGoPoint(i, size);
      out.push(
        `<text class="go-coordinate" x="${geo.x(i)}" y="${edge - mid}">${name.slice(0, 1)}</text>`,
        `<text class="go-coordinate" x="${mid}" y="${geo.y(i)}">${i + 1}</text>`,
      );
    }
    out.push('</g>');
  }

  // Stones, then the marks that sit on them.
  const stones: string[] = [];
  const marks: string[] = [];
  for (let point = 0; point < board.length; point += 1) {
    const color = board[point];
    const { x, y } = at(point);
    if (color) {
      stones.push(
        `<circle class="go-stone go-stone--${color}${dead.has(point) ? ' go-dead' : ''}" data-go-stone="${point}" cx="${x}" cy="${y}" r="${STONE_R}"/>`,
      );
      if (dead.has(point)) {
        // The cross reaches past the territory square, so both read.
        const d = 8.5;
        marks.push(
          `<path class="go-dead-mark" data-go-dead="${point}" d="M${x - d} ${y - d}L${x + d} ${y + d}M${x + d} ${y - d}L${x - d} ${y + d}"/>`,
        );
      }
    }
    const owner = ownership && (!color || dead.has(point)) ? (ownership[point] ?? null) : null;
    if (owner) {
      const half = 5.5;
      marks.push(
        `<rect class="go-territory go-territory--${owner}" data-go-territory="${point}" x="${x - half}" y="${y - half}" width="${half * 2}" height="${half * 2}"/>`,
      );
    }
  }
  out.push(`<g class="go-stones">${stones.join('')}</g>`);
  if (view.ghost && !board[view.ghost.point]) {
    const { x, y } = at(view.ghost.point);
    out.push(
      `<circle class="go-stone go-stone--${view.ghost.color} go-ghost" data-go-ghost="${view.ghost.point}" cx="${x}" cy="${y}" r="${STONE_R}" aria-hidden="true"/>`,
    );
  }
  if (interactive && view.hover) {
    out.push(
      `<circle class="go-stone go-stone--${view.hover} go-ghost go-hover" data-go-hover="" cx="0" cy="0" r="${STONE_R}" visibility="hidden" aria-hidden="true"/>`,
    );
  }
  const last = view.lastMove ?? null;
  if (last !== null && board[last] && !dead.has(last)) {
    const { x, y } = at(last);
    marks.push(`<circle class="go-last" data-go-last="${last}" cx="${x}" cy="${y}" r="7.2"/>`);
  }
  if (view.forbidden && !board[view.forbidden.point]) {
    const { x, y } = at(view.forbidden.point);
    const d = 6.5;
    marks.push(
      `<path class="go-forbidden" data-go-forbidden="${view.forbidden.point}" data-go-reason="${view.forbidden.reason}" d="M${x - d} ${y - d}L${x + d} ${y + d}M${x + d} ${y - d}L${x - d} ${y + d}"/>`,
    );
  }
  if (marks.length)
    out.push(`<g class="go-marks" pointer-events="none" aria-hidden="true">${marks.join('')}</g>`);

  if (interactive) {
    const half = GO_CELL / 2;
    const hits: string[] = [];
    for (let point = 0; point < board.length; point += 1) {
      const { x, y } = at(point);
      const color = board[point] ?? null;
      const owner = ownership && (!color || dead.has(point)) ? (ownership[point] ?? null) : null;
      const label = labelFor({
        point,
        coordinate: formatGoPoint(point, size),
        stone: color,
        dead: dead.has(point),
        territory: owner,
        lastMove: point === last && color !== null,
        ghost: view.ghost?.point === point && !color ? view.ghost.color : null,
        forbidden: view.forbidden?.point === point ? view.forbidden.reason : null,
      });
      const active = options.actionable ? options.actionable.has(point) : true;
      hits.push(
        `<rect class="go-hit" data-go-point="${point}" x="${x - half}" y="${y - half}" width="${GO_CELL}" height="${GO_CELL}" role="button" aria-label="${esc(label)}" aria-disabled="${!active}"${active ? ' tabindex="0"' : ''}/>`,
      );
    }
    out.push(`<g class="go-hits">${hits.join('')}</g>`);
  }
  out.push('</svg>');
  return out.join('');
}
