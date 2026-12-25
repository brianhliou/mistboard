import type { GameSpecId } from './game-specs.js';

// The play pages: /play/<slug>, one per game, each a board that can be played
// as soon as it loads. One list for the web client (what to mount), the build
// (what to bake) and the server (what to route, index and put in the sitemap).
// The order is the order of the games index at /play.

export const PLAY_PAGE_SLUGS = [
  'xiangqi',
  'jieqi',
  'banqi',
  'jungle',
  'jungle-flip',
  'three-kingdoms-banqi',
  'fanfanqi',
  'go',
  'gomoku',
  'chinese-checkers',
  'crazyhouse-xiangqi',
  'duck-xiangqi',
  'fog-xiangqi',
  'fog-chess',
  'xiangqi-mahjong',
] as const;

export type PlayPageSlug = (typeof PLAY_PAGE_SLUGS)[number];

export type PlayPage = {
  /** The path segment. The rules page's slug, so the two read as a pair. */
  slug: PlayPageSlug;
  gameSpecId: GameSpecId;
  rulesSlug: string;
  /**
   * How a game begins. `board`: the opening position is the same every time,
   * so the page shows it and the first move opens the game. `deal`: part of
   * the opening is dealt at random, so the page shows the board before the
   * deal and a touch deals. `button`: there is no board to show before the
   * game (a hand of tiles) or the room is not one a page can hold (Fog Chess),
   * so the page opens the game from a button.
   */
  start: 'board' | 'deal' | 'button';
};

/** What differs from a page named as its game is, which opens on the board. */
const DIFFERENCES: Partial<Record<PlayPageSlug, Partial<Omit<PlayPage, 'slug'>>>> = {
  fanfanqi: { gameSpecId: 'ffq-banqi', start: 'deal' },
  gomoku: { start: 'deal' },
  'fog-xiangqi': { gameSpecId: 'dark-xiangqi' },
  'fog-chess': { gameSpecId: 'dark-chess', start: 'button' },
  'xiangqi-mahjong': { rulesSlug: 'xiangqi-mahjong-32', start: 'button' },
};

export const PLAY_PAGES: readonly PlayPage[] = PLAY_PAGE_SLUGS.map((slug) => ({
  slug,
  gameSpecId: slug as GameSpecId,
  rulesSlug: slug,
  start: 'board',
  ...DIFFERENCES[slug],
}));

const LOCALE_PREFIX = /^\/zh-han[st](?=\/|$)/;

/** The game a play page's path names, in any language, or null. */
export function playPageFromPath(pathname: string): PlayPage | null {
  const path = pathname.replace(LOCALE_PREFIX, '').replace(/\/+$/, '');
  const slug = /^\/play\/([a-z0-9-]+)$/.exec(path)?.[1];
  return PLAY_PAGES.find((entry) => entry.slug === slug) ?? null;
}

/** Whether a path is the games index, in any language. */
export function isPlayIndexPath(pathname: string): boolean {
  return pathname.replace(LOCALE_PREFIX, '').replace(/\/+$/, '') === '/play';
}

export function playPageForGameSpec(gameSpecId: string): PlayPage | null {
  return PLAY_PAGES.find((entry) => entry.gameSpecId === gameSpecId) ?? null;
}
