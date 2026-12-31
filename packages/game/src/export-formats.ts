// Which canonical export formats a finished game of each variant can be served
// in (`GET /api/games/:roomId/export.{pgn,json,sgf}`). One table, read by both the
// server route (anything else answers 501) and the review pages (they render one
// download link per listed format), so the two cannot drift.
//
// The split is about honesty, not effort. PGN needs a move notation a reader
// can follow: chess has SAN, xiangqi has WXF/ICCS. Fog xiangqi shares the 9x10
// board and its moves serialize in ICCS coordinates. The hidden-piece variants
// (jieqi, banqi, jungle-flip) write a movetext whose every reveal names the
// piece it turned over (ICGA notation for banqi; hidden-piece-record.ts), so
// their PGN replays on its own. Drops (fortress) and jungle have no notation
// standard; a "PGN" of coordinate pairs would be JSON wearing a hat, so they get
// the JSON publication only. Go has its own standard record, SGF, and no PGN.
//
// Deliberately an explicit map with no fallback: a variant absent here exports
// nothing. An empty entry explicitly reserves an unavailable capability; only
// nonempty entries export, and adding a format is a decision about its notation.

import { hasOwnKey } from './js-compat.js';

export type GameExportFormat = 'pgn' | 'json' | 'sgf';

export const GAME_EXPORT_FORMATS = {
  'dark-chess': ['pgn', 'json'],
  xiangqi: ['pgn', 'json'],
  'dark-xiangqi': ['pgn', 'json'],
  jieqi: ['pgn', 'json'],
  banqi: ['pgn', 'json'],
  // Covered identities stay masked after the game (#1002), so this record is
  // the public view: each flip names the piece it turned over, no deal, and a
  // piece never turned over appears nowhere. It still replays on its own (a
  // covered tile cannot be captured, and legality reads only face-up pieces).
  'three-kingdoms-banqi': ['pgn', 'json'],
  // Observed-outcome replay: four public opening pieces, later flips and
  // public covered victims. No dealt root or still-covered board identities.
  'ffq-banqi': ['pgn', 'json'],
  'fortress-xiangqi': ['json'],
  // JSON only, for the same reason as the others: a turn here is a piece move
  // AND a duck placement, and neither WXF nor ICCS has anything to say about the
  // second half. Publishing the xiangqi half as PGN would emit a movetext that
  // does not reconstruct the game.
  'duck-xiangqi': ['json'],
  // WXF is position-relative, so the PGN writer replays the game through the
  // ATOMIC kernel (atomic-xiangqi-game-export.ts); a standard replay would
  // diverge at the first capture.
  'atomic-xiangqi': ['pgn', 'json'],
  // JSON only. A drop has no WXF or ICCS spelling, so a PGN movetext would
  // not reconstruct the game.
  'crazyhouse-xiangqi': ['json'],
  jungle: ['json'],
  'jungle-flip': ['pgn', 'json'],
  // JSON preserves the dealt opening separately from the played placements.
  // No PGN: Gomoku does not use chess movetext.
  gomoku: ['json'],
  // JSON only, mahjong has no PGN movetext.
  'xiangqi-mahjong': ['json'],
  // SGF (FF[4], Chinese rules), the record every Go program reads; no PGN.
  // The route still answers only where the game page does (go-http.ts).
  go: ['sgf', 'json'],
  // JSON only (#1232). There is no notation standard for Chinese checkers; each
  // ply's `uci` is the origin and destination hole names, "m4-k8"
  // (formatChineseCheckersMove). Every game starts from the one 15-piece setup.
  'chinese-checkers': ['json'],
} as const satisfies Readonly<Record<string, readonly GameExportFormat[]>>;

export type GameExportVariant = keyof typeof GAME_EXPORT_FORMATS;

export function isGameExportVariant(variant: string): variant is GameExportVariant {
  return hasOwnKey(GAME_EXPORT_FORMATS, variant);
}

/** The formats a variant exports, or an empty list when it exports nothing. */
export function exportFormatsForVariant(variant: string): readonly GameExportFormat[] {
  return isGameExportVariant(variant) ? GAME_EXPORT_FORMATS[variant] : [];
}

/** Version of the game's board image (`/og/game/:id.png`), shared by the
 *  tenant game card's og:image URL and the review page's image download (a chess
 *  room's legacy card keeps its own GAME_OG_IMAGE_VERSION). Bumped when the
 *  card's LOOK changes: the PNG is served immutable for a year, so the scraper
 *  and the CDN (which keys on the query) re-fetch only under a new `?v=`. The
 *  content is fixed per game (finished, immutable), so nothing else needs one.
 *  2: piece art drawn from a halving within 2x of its output size (it aliased).
 *  3 (2026-10-15): the piece look of 2026-10-14: one dark ring on both sides, pieces at 98% of the point gap (banqi 92%), no shadow, full-size face-down backs, Jungle rounded squares.
 *  4 (2026-12-31): a Jungle game won in the den shows its last move. */
export const GAME_IMAGE_VERSION = 4;
