// Board renderer for Jungle / Dou Shou Qi (斗兽棋).
//
// A thin variant adapter over the shared descriptor-driven cell-board core
// (@mistboard/board-render renderGridBoardSvg). The core owns geometry
// (orientation flip), furniture (grid, coords, frame, clip) and the generic
// interaction layers (last-move, selection, targets, hit). This file supplies
// what is Jungle-specific: the near-solid 7×9 descriptor, the two river lakes +
// dens + traps drawn as a decoration layer, and the eight animal pieces as
// character tokens.
//
// Jungle's water is NOT a full-width strip (it is two 2×3 lakes with land lanes
// between), so each lake is drawn as a single rounded rectangle (not per-cell, so
// no internal grid lines) inside the renderPieces callback, along with the dens
// and traps. Concrete colours + namespaced <defs> (gradients / drop-shadow) so the
// SAME function renders both in-browser and standalone (OG cards, static previews
// via rsvg/resvg).

import {
  createGridGeometry,
  type GridBoardDescriptor,
  type GridCellRef,
  type GridGeometry,
  renderGridBoardSvg,
} from '@mistboard/board-render';
import {
  ALL_JUNGLE_SQUARES,
  JUNGLE_DENS,
  type JungleBoard,
  type JungleColor,
  type JunglePieceRole,
  type JungleSquare,
  jungleCoordOf,
  jungleTrapOwner,
} from '@mistboard/game';
import { drawMarkerOnArrival, glideSvgPiece, pieceAnimationDurationMs } from './board-anim.js';
import { boardCornerRadius, TOKEN_PIECE_RATIO } from './board-metrics.js';
import { boardCoordinatesEnabled } from './display-preferences.js';
import {
  currentJungleBoardSkin,
  currentJunglePieceSkin,
  currentJungleRankNumbers,
} from './jungle-appearance-storage.js';
import {
  framedTokenSvg,
  type JungleCueBadgeSpec,
  jungleBoardAssetHref,
  jungleCoverImage,
  jungleLastMoveCellSvg,
  jungleShadowFilterDef,
  jungleTokenSize,
} from './jungle-art.js';
import {
  characterTokenSvg,
  JUNGLE_BARE_TERRAIN,
  type JungleBoardSkin,
  type JunglePieceSkin,
  jungleBareDenSvg,
  jungleBareTrapSvg,
} from './jungle-skins.js';
import { animateMoveGlyphsOnLanding } from './review/move-glyph.js';
import { type SvgBoardArrowStyle, svgBoardArrow } from './svg-board-arrow.js';
import {
  GLYPH_OFFSET_RATIO,
  GLYPH_RADIUS_RATIO,
  type SvgBoardGlyphIcon,
  type SvgBoardMarkerStyle,
  svgBoardCircleMarker,
  svgBoardGlyphMarker,
} from './svg-board-marker.js';

const FILES = 7;
const RANKS = 9;
const CELL = 48;

// Warm-tan board, near-solid (the two shades give a faint texture, not a chess
// checker). Water/den/trap furniture carries the Jungle identity.
const PALETTE = {
  // Solid (non-alternating) board: one warm tan for every cell.
  lightCell: '#e7ce96',
  darkCell: '#e7ce96',
  // Borderless: no frame band or board edge (the rivers/dens/traps carry the
  // Jungle identity). The water/den/trap furniture provides all the contrast.
  coord: 'rgba(60,45,30,0.55)',
  lastMove: 'rgba(255,205,80,0.5)',
  selected: 'rgba(31,111,91,0.32)',
  targetDot: 'rgba(31,111,91,0.72)',
  targetRing: 'rgba(31,111,91,0.48)',
  targetHover: 'rgba(31,111,91,0.30)',
  fog: 'rgba(22,18,14,0.66)',
} as const;

// Tile-separating grid lines, banqi-style (matches live-banqi-render's grid ink).
const GRID_STROKE = 'rgba(91,74,50,0.55)';

// Token + terrain art comes from the shared jungle-art.ts recipe (the blog-aligned
// dobutsu look) so this board, the flip board, and the markers never drift apart.

// The two lakes, as [file, file] × [rank…] blocks (0-based files: b=1,c=2,e=4,f=5).
const LAKES: ReadonlyArray<{ files: readonly number[]; ranks: readonly number[] }> = [
  { files: [1, 2], ranks: [4, 5, 6] },
  { files: [4, 5], ranks: [4, 5, 6] },
];

const DESCRIPTOR: GridBoardDescriptor = {
  files: FILES,
  ranks: RANKS,
  cell: CELL,
  palette: PALETTE,
  pad: 0,
  // Jungle paints terrain as full-bleed SVG <image> layers, which the outer
  // [data-board="grid"] CSS border-radius/overflow:hidden does NOT clip. Round
  // the internal clip-path instead, off the shared ratio so it cannot drift from
  // --board-corner-radius the way a hand-computed literal did.
  boardRadius: boardCornerRadius(FILES * CELL),
  svgClass: 'jungle-live-svg',
};

// Board geometry, exported so cropped consumers (the variant marker) can compute a
// sub-region viewBox without re-deriving the cell size.
export const JUNGLE_BOARD_VIEW = { cell: CELL, files: FILES, ranks: RANKS } as const;

export type JungleRenderOptions = {
  arrows?: readonly JungleBoardArrow[];
  markers?: readonly JungleBoardMarker[];
  // Black sees the board flipped (its den at the bottom).
  perspective?: JungleColor;
  lastMove?: { from: JungleSquare; to: JungleSquare } | null;
  selected?: JungleSquare | null;
  targets?: readonly JungleSquare[];
  // The square a piece is being dragged from: its on-board token dims so only the ghost reads.
  draggingFrom?: JungleSquare | null;
  interactive?: boolean;
  idSuffix?: string;
  // Opt in to the per-token drop shadow (off by default since 2026-10-14; with it on,
  // pass an idSuffix when several boards render on one page).
  shadow?: boolean;
  // Pin the look instead of resolving it — for surfaces that must render
  // deterministically (variant markers, rules diagrams, OG cards).
  boardSkin?: JungleBoardSkin;
  pieceSkin?: JunglePieceSkin;
  /** Pin the top-left capture rank numerals (1-8) instead of reading the user setting. */
  showRank?: boolean;
  /**
   * The Rat / Tiger / Lion river-ability badges. ON by default, so a new Jungle
   * surface teaches the river without anyone remembering to ask for it.
   *
   * Set false where the badge cannot do its job: boards rendered so small the
   * ~10px badge is mush (variant markers), and boards whose pixels are published
   * artefacts that should not shift under an article (rules diagrams).
   *
   * NOT available on the Flip Jungle renderer, and that is deliberate rather than
   * an omission: Flip Jungle is a 4x4 bare grid with no rivers, dens, traps or
   * jumps, so a badge there would advertise an ability the rules do not grant.
   */
  cueBadges?: boolean;
  cueBadgeOverrides?: Partial<JungleCueBadgeSpec>;
};

export interface JungleBoardArrow extends SvgBoardArrowStyle {
  from: JungleSquare;
  to: JungleSquare;
  /** Start the shaft at the edge of the moving piece's square instead of near
   *  its centre, so a teaching arrow never covers the animal. */
  clearFrom?: boolean;
  /** Stop the tip at the edge of the destination square: set it when a piece
   *  stands there. A one-step arrow with both set has no room left, so engine
   *  and review arrows keep the centre-to-centre default. */
  clearTo?: boolean;
}

export interface JungleBoardMarker extends SvgBoardMarkerStyle {
  square: JungleSquare;
  kind: 'circle' | 'glyph';
  /** Badge label for kind 'glyph' (e.g. '??'). Ignored by 'circle'. */
  text?: string;
  /** A drawn mark for kind 'glyph' in place of the label (puzzle ✓ / ✗). */
  icon?: SvgBoardGlyphIcon;
}

const CAPTURE_TINT =
  'fill: var(--board-move-hint, rgba(31, 111, 91, 0.72)); opacity: 0.5; mix-blend-mode: multiply;';

/** A capture target's mark: its cell tinted in the move-hint green, drawn over
 *  the tile because the tile fills nine tenths of the cell and would hide a
 *  tint beneath it. Multiplied at half strength, the paint of a 3D capture
 *  target's face (board-select-3d.css), so the animal still reads through. */
function captureCells(
  board: JungleBoard,
  targets: readonly JungleSquare[],
  geom: GridGeometry,
): string {
  const marks = targets
    .filter((square) => board[square] !== undefined)
    .map((square) => {
      const { file, rank } = cellRef(square);
      const { x, y } = geom.topLeft(file, rank);
      return `<rect class="jungle-capture-target" x="${x}" y="${y}" width="${geom.cell}" height="${geom.cell}" style="${CAPTURE_TINT}"/>`;
    })
    .join('');
  return marks
    ? `<g class="jungle-capture-targets" aria-hidden="true" pointer-events="none">${marks}</g>`
    : '';
}

function cellRef(square: JungleSquare): GridCellRef {
  const { file, rank } = jungleCoordOf(square);
  return { file, rank };
}

function defs(gid: string): string {
  return jungleShadowFilterDef(`${gid}-shadow`);
}

// The terrain layers (grass land, water lakes, dobutsu den + trap tiles) + the grid,
// painted under the pieces. Mirrors the blog's terrainSvg: grass → grid → water/den/trap
// images, then the last-move ring on top of the terrain (the core's last-move layer sits
// UNDER renderPieces, so the grass would otherwise hide it).
function furniture(
  geom: GridGeometry,
  board: JungleBoard,
  lastMove: { from: JungleSquare; to: JungleSquare } | null,
  boardSkin: JungleBoardSkin,
): string {
  const parts: string[] = [];
  const c = geom.cell;
  const boardW = FILES * c;
  const boardH = RANKS * c;
  const bare = boardSkin === 'bare';

  // Land under everything. Both skins paint an OPAQUE base: the core stack draws
  // its last-move and selection fills BEFORE renderPieces, so a transparent land
  // would let those show through on the plain skin only (each board draws its own
  // last-move marks below, over the terrain, precisely because of this order).
  parts.push(
    bare
      ? `<rect x="0" y="0" width="${boardW}" height="${boardH}" style="fill: var(--jungle-bare-land, ${PALETTE.lightCell})"/>`
      : jungleCoverImage(jungleBoardAssetHref('grass'), 0, 0, boardW, boardH),
  );

  // Each lake as ONE water layer over its 6-cell bounding box (flip-safe).
  for (const lake of LAKES) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const f of lake.files) {
      for (const r of lake.ranks) {
        const { x, y } = geom.topLeft(f, r);
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x + c);
        maxY = Math.max(maxY, y + c);
      }
    }
    parts.push(
      bare
        ? `<rect x="${minX}" y="${minY}" width="${maxX - minX}" height="${maxY - minY}" fill="${JUNGLE_BARE_TERRAIN.water}"/>`
        : jungleCoverImage(jungleBoardAssetHref('water'), minX, minY, maxX - minX, maxY - minY),
    );
  }

  // Den + trap tiles, one per cell: the painted tile, or the bare board's vector
  // mark (same silhouette, no baked-in grass texture and no character to read).
  for (const square of ALL_JUNGLE_SQUARES) {
    const { file, rank } = jungleCoordOf(square);
    const { x, y } = geom.topLeft(file, rank);
    const isDen = square === JUNGLE_DENS.red || square === JUNGLE_DENS.black;
    if (!isDen && !jungleTrapOwner(square)) continue;
    if (bare) {
      parts.push(isDen ? jungleBareDenSvg(x, y, c) : jungleBareTrapSvg(x, y, c));
    } else {
      parts.push(jungleCoverImage(jungleBoardAssetHref(isDen ? 'den' : 'trap'), x, y, c, c));
    }
  }

  // Tile-separating grid on interior cell boundaries (banqi-style), drawn OVER all
  // the terrain (grass, water, den, trap) so every tile — including the river
  // lakes — reads as a discrete cell. The playable background itself defines the
  // board edge, so do not add perimeter lines that get visibly clipped at the
  // rounded corners.
  for (let i = 1; i < FILES; i += 1) {
    const x = i * c;
    parts.push(
      `<line x1="${x}" y1="0" x2="${x}" y2="${boardH}" stroke="${GRID_STROKE}" stroke-width="1" stroke-linecap="round"/>`,
    );
  }
  for (let j = 1; j < RANKS; j += 1) {
    const y = j * c;
    parts.push(
      `<line x1="0" y1="${y}" x2="${boardW}" y2="${y}" stroke="${GRID_STROKE}" stroke-width="1" stroke-linecap="round"/>`,
    );
  }

  // Last-move marks over the terrain (shared JUNGLE_LAST_MOVE spec): the origin
  // and destination CELLS tinted in the ink of the side that moved.
  //
  // Jungle reads that ink straight off the destination piece, which is sound
  // ONLY here: sides are fixed and there are no flips, so whatever sits on `to`
  // after the move belongs to the mover. Flip Jungle cannot do this and derives
  // the ink from ply parity instead (jungleFlipLastMoverInk).
  if (lastMove) {
    const to = jungleCoordOf(lastMove.to);
    const toTopLeft = geom.topLeft(to.file, to.rank);
    const ink = board[lastMove.to]?.color ?? null;
    const from = jungleCoordOf(lastMove.from);
    const fromTopLeft = geom.topLeft(from.file, from.rank);
    parts.push(jungleLastMoveCellSvg(fromTopLeft.x, fromTopLeft.y, c, 'from', ink));
    parts.push(jungleLastMoveCellSvg(toTopLeft.x, toTopLeft.y, c, 'to', ink));
  }
  return parts.join('');
}

// Each piece: the shared framed dobutsu token (cream rounded square + cutout + ring),
// its outer edge on the cell edge (JUNGLE_TOKEN_REACH, 2026-10-15), so a tile in an
// edge cell meets the board edge. The last move is a cell tint, so
// nothing has to fit inside it. The river badge keeps its size from the 0.9-of-a-cell
// token it was tuned on, so it lands inside the tile's corner.
function pieces(
  board: JungleBoard,
  geom: GridGeometry,
  gid: string,
  shadow: boolean,
  draggingFrom: JungleSquare | null,
  pieceSkin: JunglePieceSkin,
  cueBadge: boolean,
  cueBadgeOverrides: Partial<JungleCueBadgeSpec> | undefined,
  showRank: boolean,
): string {
  const parts: string[] = [];
  const s = jungleTokenSize(geom.cell);
  const badgeSize = geom.cell * TOKEN_PIECE_RATIO;
  const tokenSvg = pieceSkin === 'characters' ? characterTokenSvg : framedTokenSvg;
  for (const square of ALL_JUNGLE_SQUARES) {
    const piece = board[square];
    if (!piece) continue;
    const { file, rank } = jungleCoordOf(square);
    const { x, y } = geom.center(file, rank);
    const token = tokenSvg({
      cx: x,
      cy: y,
      size: s,
      ink: piece.color,
      role: piece.role,
      filterId: shadow ? `${gid}-shadow` : undefined,
      cueBadge,
      cueBadgeOverrides,
      badgeSize,
      showRank,
    });
    // While this piece is being dragged, dim its on-board token so only the ghost
    // reads. The keyed outer slot lets a post-render glide find the token
    // (animateJungleBoardMove); the drag-source dimmer stays an inner wrapper.
    const slotBody = square === draggingFrom ? `<g class="jungle-drag-source">${token}</g>` : token;
    parts.push(`<g class="jgl-piece-slot" data-piece-square="${square}">${slotBody}</g>`);
  }
  return parts.join('');
}

/**
 * Glide the piece that settled on `move.to` from its origin (or with `reverse`
 * the piece back on `move.from`). Call AFTER the innerHTML swap. Deltas come
 * from the same grid geometry the renderer uses (flip-aware). No-op at duration
 * 0 or when the slot is missing. Move payloads only, never board diffs.
 */
export function animateJungleBoardMove(
  host: HTMLElement,
  move: { from: JungleSquare; to: JungleSquare },
  perspective: JungleColor,
  opts: { reverse?: boolean } = {},
): void {
  const duration = pieceAnimationDurationMs();
  if (duration <= 0) return;
  const settleSquare = opts.reverse ? move.from : move.to;
  const originSquare = opts.reverse ? move.to : move.from;
  const slot = host.querySelector(`[data-piece-square="${settleSquare}"]`);
  if (!slot) return;
  const geom = createGridGeometry(DESCRIPTOR, perspective === 'black');
  const origin = jungleCoordOf(originSquare);
  const settle = jungleCoordOf(settleSquare);
  const from = geom.center(origin.file, origin.rank);
  const to = geom.center(settle.file, settle.rank);
  glideSvgPiece(slot, from.x - to.x, from.y - to.y, duration);
  if (from.x !== to.x || from.y !== to.y) animateMoveGlyphsOnLanding(host, duration);
  // Fade the destination tint in as the piece lands, the way the banqi and
  // xiangqi boards do. A reverse step renders the PRIOR move's mark on a
  // different cell, so fading it would not track the reverse glide.
  if (!opts.reverse) {
    drawMarkerOnArrival(host.querySelector('.jungle-last-move-to'), duration);
  }
}

// The floating ghost piece shown while dragging (a framed token in a one-cell SVG box),
// appended to <body> by installBoardDrag.
export function junglePieceGhostSvg(entry: { color: JungleColor; role: JunglePieceRole }): string {
  const tokenSvg = currentJunglePieceSkin() === 'characters' ? characterTokenSvg : framedTokenSvg;
  const inner = tokenSvg({
    cx: CELL / 2,
    cy: CELL / 2,
    size: jungleTokenSize(CELL),
    ink: entry.color,
    role: entry.role,
    showRank: currentJungleRankNumbers(),
  });
  return `<svg viewBox="0 0 ${CELL} ${CELL}" xmlns="http://www.w3.org/2000/svg" width="100%" height="100%">${inner}</svg>`;
}

export function renderJungleBoardSvg(
  board: JungleBoard,
  options: JungleRenderOptions = {},
): string {
  const gid = `jungle${options.idSuffix ?? ''}`;
  // Off by default since 2026-10-14 (no shadow on the new tokens); still opt-in.
  const shadow = options.shadow ?? false;
  // Resolved once per render; a caller may pin either axis (markers, diagrams).
  const boardSkin = options.boardSkin ?? currentJungleBoardSkin();
  const pieceSkin = options.pieceSkin ?? currentJunglePieceSkin();
  const showRank = options.showRank ?? currentJungleRankNumbers();
  return renderGridBoardSvg(DESCRIPTOR, {
    id: gid,
    flip: options.perspective === 'black',
    extraDefs: shadow ? defs(gid) : '',
    coords: boardCoordinatesEnabled(),
    renderPieces: (geom) =>
      furniture(geom, board, options.lastMove ?? null, boardSkin) +
      pieces(
        board,
        geom,
        gid,
        shadow,
        options.draggingFrom ?? null,
        pieceSkin,
        options.cueBadges ?? true,
        options.cueBadgeOverrides,
        showRank,
      ) +
      captureCells(board, options.targets ?? [], geom) +
      `<g class="jungle-board-markers xq-live-markers" aria-hidden="true" pointer-events="none">${(options.markers ?? []).map((marker) => jungleMarkerSvg(marker, geom)).join('')}</g>` +
      `<g class="jungle-board-arrows xq-live-arrows" aria-hidden="true" pointer-events="none">${jungleArrowLayer(options.arrows ?? [], geom)}</g>`,
    // Last-move is drawn inside furniture (over the grass terrain); the core's own
    // last-move layer sits under renderPieces and would be hidden by the grass.
    lastMove: null,
    selected: options.selected ? cellRef(options.selected) : null,
    // Occupied targets are tinted cells over the tiles (captureCells), not
    // the grid's round ring, which the square tile cuts off at its corners.
    captureRing: false,
    targets: (options.targets ?? []).map((sq) => {
      const ref = cellRef(sq);
      return { ...ref, occupied: board[sq] !== undefined };
    }),
    squareName: (file, rank) => `${'abcdefg'[file]}${rank}`,
    interactive: options.interactive ?? false,
  });
}

export function jungleArrowSvg(arrow: JungleBoardArrow, perspective: JungleColor): string {
  const geom = createGridGeometry(DESCRIPTOR, perspective === 'black');
  return jungleArrowSvgWithGeometry(arrow, geom);
}

/** A marker drawn for a perspective, for patching the marker layer in place. */
export function jungleMarkerSvgFor(marker: JungleBoardMarker, perspective: JungleColor): string {
  return jungleMarkerSvg(marker, createGridGeometry(DESCRIPTOR, perspective === 'black'));
}

export function jungleMarkerSvg(marker: JungleBoardMarker, geom: GridGeometry): string {
  const { file, rank } = jungleCoordOf(marker.square);
  const center = geom.center(file, rank);
  if (marker.kind === 'glyph') {
    return svgBoardGlyphMarker(
      marker,
      center,
      geom.cell * GLYPH_RADIUS_RATIO,
      geom.cell * GLYPH_OFFSET_RATIO,
      { baseClassName: 'xq-marker' },
    );
  }
  return svgBoardCircleMarker(marker, center, geom.cell * 0.42, {
    baseClassName: 'xq-marker engine-marker',
  });
}

const JUNGLE_ARROW_WIDTH = 6;

function jungleArrowLayer(arrows: readonly JungleBoardArrow[], geom: GridGeometry): string {
  return arrows.map((arrow) => jungleArrowSvgWithGeometry(arrow, geom)).join('');
}

function jungleArrowSvgWithGeometry(arrow: JungleBoardArrow, geom: GridGeometry): string {
  const from = jungleCoordOf(arrow.from);
  const to = jungleCoordOf(arrow.to);
  const scaledArrow = {
    ...arrow,
    width: arrow.width === undefined ? undefined : arrow.width * (CELL / 72),
  };
  const start = geom.center(from.file, from.rank);
  const end = geom.center(to.file, to.rank);
  // Distance from a square's centre to its edge along the arrow's direction.
  const dx = Math.abs(end.x - start.x);
  const dy = Math.abs(end.y - start.y);
  const edge = dx + dy > 0 ? ((geom.cell / 2) * Math.hypot(dx, dy)) / Math.max(dx, dy) : 0;
  const width = scaledArrow.width ?? JUNGLE_ARROW_WIDTH;
  return svgBoardArrow(scaledArrow, start, end, {
    baseClassName: 'xq-arrow',
    defaultWidth: JUNGLE_ARROW_WIDTH,
    // The shaft's round cap reaches half a width behind its start point.
    startInset: arrow.clearFrom ? edge + width / 2 : 8,
    tipInset: arrow.clearTo ? edge : 0,
  });
}
