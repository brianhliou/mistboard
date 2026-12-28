import { canonicalVariantOrderIndex, type GameSpecId } from '@mistboard/game/game-specs';
import { variantDisplayLabel } from './game-display.js';
import { t } from './i18n/catalog.js';
import type { Locale } from './i18n/locale.js';
import { renderVariantMarker } from './variant-markers.js';
import { variantMiniIdForGameSpec } from './variants.js';

// A game as a small tile: its marker and a name short enough to sit under or
// beside it. The homepage's row of games and the Play Brian window draw these.

/** The order games are shown as tiles (decided 2026-12-27); a game not named
 *  here follows in the site's own order. */
const TILE_ORDER: readonly GameSpecId[] = [
  'xiangqi',
  'jieqi',
  'gomoku',
  'jungle',
  'banqi',
  'ffq-banqi',
  'go',
  'three-kingdoms-banqi',
  'duck-xiangqi',
  'crazyhouse-xiangqi',
  'jungle-flip',
  'chinese-checkers',
  'xiangqi-mahjong',
];

/** Where a game stands among the tiles; smaller comes first. */
export function variantTileRank(gameSpecId: string): number {
  const at = TILE_ORDER.indexOf(gameSpecId as GameSpecId);
  return at >= 0 ? at : TILE_ORDER.length + canonicalVariantOrderIndex(gameSpecId as GameSpecId);
}

const TILE_NAME_KEYS: Partial<Record<string, Parameters<typeof t>[0]>> = {
  'three-kingdoms-banqi': 'variant.threeKingdomsBanqi.tileName',
  'crazyhouse-xiangqi': 'variant.crazyhouseXiangqi.tileName',
  'chinese-checkers': 'variant.chineseCheckers.tileName',
  'xiangqi-mahjong': 'variant.xiangqiMahjong.tileName',
};

/** The game's name, shortened where the full one does not fit a tile. */
export function variantTileName(gameSpecId: string, locale: Locale): string {
  const short = TILE_NAME_KEYS[gameSpecId];
  return short ? t(short, {}, locale) : variantDisplayLabel(gameSpecId, locale);
}

/** The game's marker on its own, drawn in the text colour. */
export function variantTileMarker(gameSpecId: string, size: number): HTMLElement {
  const mark = document.createElement('span');
  mark.className = 'variant-tile-marker';
  mark.setAttribute('aria-hidden', 'true');
  const miniId = variantMiniIdForGameSpec(gameSpecId as GameSpecId);
  if (miniId) mark.innerHTML = renderVariantMarker(miniId, { size, label: '' });
  return mark;
}
