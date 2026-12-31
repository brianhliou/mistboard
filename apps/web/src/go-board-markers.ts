// Review marks on the shared Go board (packages/board-render go-board.ts): the
// move-judgment badge, drawn rings, the engine's best point and the played one. The board
// itself is renderGoBoardSvg; this only adds a pointer-transparent layer of
// marks before the SVG closes, so the live room's board stays untouched.

import {
  GO_BOARD_CSS,
  type GoBoardOptions,
  type GoBoardView,
  goBoardGeometry,
  renderGoBoardSvg,
} from '@mistboard/board-render';
import {
  type GoBoardSize,
  type GoColor,
  type GoMove,
  type GoState,
  playGoMove,
} from '@mistboard/game';
import { type PlayedPointMark, playedPointRingAttributes } from './review/engine/engine-arrows.js';
import type { MoveGlyphTone } from './review/move-glyph.js';
import { svgBoardGlyphMarker } from './svg-board-marker.js';
import './board-glyph-marker.css';

export type GoBoardMarker =
  | { kind: 'circle' | 'best'; point: number }
  | (PlayedPointMark & { point: number })
  | { kind: 'glyph'; point: number; text: string; tone: MoveGlyphTone }
  // The engine's line, played out from the shown position by goLineStones.
  | { kind: 'pv'; moves: readonly GoMove[] }
  | { kind: 'line'; point: number; n: number; color: GoColor };

/** How far along the engine's line the board numbers stones. */
export const GO_LINE_STONES = 10;

/** The engine's line as numbered stones on the position it was searched from:
 *  each move played by the rules, so the colours alternate from the side to
 *  move and a pass takes a number without a stone. A point is numbered once
 *  (the first time the line plays it), a point still holding a stone on the
 *  shown board is skipped, and the line stops at a move the rules refuse. */
export function goLineStones(
  state: GoState,
  moves: readonly GoMove[],
  limit = GO_LINE_STONES,
): Extract<GoBoardMarker, { kind: 'line' }>[] {
  const stones: Extract<GoBoardMarker, { kind: 'line' }>[] = [];
  const used = new Set<number>();
  let at = state;
  for (const [index, move] of moves.slice(0, limit).entries()) {
    if (at.phase !== 'play') break;
    const color = at.turn;
    const played = playGoMove(at, move);
    if (!played.ok) break;
    if (move.type === 'place' && !used.has(move.point) && !state.board[move.point]) {
      used.add(move.point);
      stones.push({ kind: 'line', point: move.point, n: index + 1, color });
    }
    at = played.state;
  }
  return stones;
}

// A stone's radius is 14.5 of the 32-unit gap; the badge sits on its upper
// right like the Gomoku board's.
const GLYPH_RADIUS = 6;
const GLYPH_OFFSET = 10;

export function goMarkerLayer(
  size: GoBoardSize,
  markers: readonly GoBoardMarker[],
  coordinates: boolean,
  compact = false,
): string {
  if (!markers.length) return '';
  const geo = goBoardGeometry(size, coordinates, compact);
  const stones: string[] = [];
  const rings: string[] = [];
  const glyphs: string[] = [];
  for (const marker of markers) {
    // An unresolved line has no point; goBoardSvgWithMarkers resolves it.
    if (marker.kind === 'pv') continue;
    if (!Number.isInteger(marker.point) || marker.point < 0 || marker.point >= size * size)
      continue;
    const x = geo.x(marker.point % size);
    const y = geo.y(Math.floor(marker.point / size));
    if (marker.kind === 'line') {
      stones.push(
        `<g class="go-line-stone" data-go-line="${marker.n}" opacity="0.5"><circle class="go-stone go-stone--${marker.color}" cx="${x}" cy="${y}" r="14.5"/><text class="go-line-number" x="${x}" y="${y}" fill="${marker.color === 'black' ? '#fff' : '#111'}" font-size="15" font-weight="700" font-family="system-ui,sans-serif" text-anchor="middle" dominant-baseline="central">${marker.n}</text></g>`,
      );
      continue;
    }
    if (marker.kind === 'glyph') {
      const inset = GLYPH_RADIUS + 1;
      const cx = Math.min(geo.edge - inset, x + GLYPH_OFFSET);
      const cy = Math.max(inset, y - GLYPH_OFFSET);
      glyphs.push(
        `<g class="go-glyph" data-go-glyph="${marker.point}">${svgBoardGlyphMarker(
          { text: marker.text, className: `xq-marker--${marker.tone}` },
          { x: cx - GLYPH_OFFSET, y: cy + GLYPH_OFFSET },
          GLYPH_RADIUS,
          GLYPH_OFFSET,
        )}</g>`,
      );
      continue;
    }
    const ink =
      marker.kind === 'played'
        ? playedPointRingAttributes(marker.judgment)
        : `stroke="${marker.kind === 'best' ? 'var(--site-brand-accent,#2f7d68)' : '#2f7d68'}" opacity="0.85"`;
    rings.push(
      `<circle class="go-ring go-ring--${marker.kind}" data-go-ring="${marker.point}" cx="${x}" cy="${y}" r="15.5" fill="none" stroke-width="2.4" ${ink}/>`,
    );
  }
  return `<g class="go-review-marks" pointer-events="none" aria-hidden="true">${stones.join('')}${rings.join('')}${glyphs.join('')}</g>`;
}

/** renderGoBoardSvg plus the review marks. An engine line ('pv') is drawn as
 *  numbered stones played out from `state`, the position the board shows;
 *  without it the line draws nothing. */
export function goBoardSvgWithMarkers(
  view: GoBoardView,
  options: GoBoardOptions,
  markers: readonly GoBoardMarker[] = [],
  state?: GoState,
): string {
  const svg = renderGoBoardSvg(view, options);
  const resolved = markers.flatMap((marker) =>
    marker.kind === 'pv' ? (state ? goLineStones(state, marker.moves) : []) : [marker],
  );
  const layer = goMarkerLayer(
    view.size,
    resolved,
    options.coordinates ?? true,
    options.compact ?? false,
  );
  return layer ? svg.replace(/<\/svg>$/, `${layer}</svg>`) : svg;
}

/** The board stylesheet once per document, so each frame can skip its copy. */
export function installGoBoardCss(doc: Document = document): void {
  if (doc.querySelector('style[data-go-board-css]')) return;
  const style = doc.createElement('style');
  style.dataset.goBoardCss = '';
  style.textContent = GO_BOARD_CSS;
  doc.head.append(style);
}
