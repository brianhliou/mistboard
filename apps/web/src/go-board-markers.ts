// Review marks on the shared Go board (packages/board-render go-board.ts): the
// move-judgment badge, drawn rings and the engine's best point. The board
// itself is renderGoBoardSvg; this only adds a pointer-transparent layer of
// marks before the SVG closes, so the live room's board stays untouched.

import {
  GO_BOARD_CSS,
  type GoBoardOptions,
  type GoBoardView,
  goBoardGeometry,
  renderGoBoardSvg,
} from '@mistboard/board-render';
import type { GoBoardSize } from '@mistboard/game';
import type { MoveGlyphTone } from './review/move-glyph.js';
import { svgBoardGlyphMarker } from './svg-board-marker.js';
import './board-glyph-marker.css';

export type GoBoardMarker =
  | { kind: 'circle' | 'best'; point: number }
  | { kind: 'glyph'; point: number; text: string; tone: MoveGlyphTone };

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
  const rings: string[] = [];
  const glyphs: string[] = [];
  for (const marker of markers) {
    if (!Number.isInteger(marker.point) || marker.point < 0 || marker.point >= size * size)
      continue;
    const x = geo.x(marker.point % size);
    const y = geo.y(Math.floor(marker.point / size));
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
    rings.push(
      `<circle class="go-ring go-ring--${marker.kind}" data-go-ring="${marker.point}" cx="${x}" cy="${y}" r="15.5" fill="none" stroke="${
        marker.kind === 'best' ? 'var(--site-brand-accent,#2f7d68)' : '#2f7d68'
      }" stroke-width="2.4" opacity="0.85"/>`,
    );
  }
  return `<g class="go-review-marks" pointer-events="none" aria-hidden="true">${rings.join('')}${glyphs.join('')}</g>`;
}

/** renderGoBoardSvg plus the review marks. */
export function goBoardSvgWithMarkers(
  view: GoBoardView,
  options: GoBoardOptions,
  markers: readonly GoBoardMarker[] = [],
): string {
  const svg = renderGoBoardSvg(view, options);
  const layer = goMarkerLayer(
    view.size,
    markers,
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
