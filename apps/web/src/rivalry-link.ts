// The light half of the rivalry page (#1428): its link, the score-only read and
// the one-line "You lead Ana 13 : 9". The Friends page, a profile and the
// game-end subtitle import this, never rivalry.ts, so the page's module and
// styles stay out of their chunks.

import { type I18nKey, t } from './i18n/catalog.js';
import { currentLocale, type Locale } from './i18n/locale.js';

export type RivalrySide = 'a' | 'b';
export type RivalryPlayer = {
  handle: string;
  displayName: string;
  title: string | null;
  flair: string | null;
};
export type RivalryScore = { a: number; b: number; draws: number; total: number };

/** The score alone, from `?view=score`. */
export type RivalryScoreOnly = {
  players: [RivalryPlayer, RivalryPlayer];
  viewerSide: RivalrySide | null;
  score: RivalryScore;
  firstGameAt: string | null;
  lastGameAt: string | null;
};

/** The links that open the page, sent as `?from=` so `rivalry_viewed` can say
 *  which one brought the viewer. A link with none (shared, typed) is `direct`. */
export const RIVALRY_ENTRIES = ['friends', 'profile', 'card', 'postgame'] as const;
export type RivalryEntry = (typeof RIVALRY_ENTRIES)[number];

export function rivalryHref(handle: string, other: string, from?: RivalryEntry): string {
  const path = `/@/${encodeURIComponent(handle)}/vs/${encodeURIComponent(other)}`;
  return from ? `${path}?from=${from}` : path;
}

/** The entry a `?from=` value names, or `direct` for none or an unknown one. */
export function rivalryEntryFrom(value: string | null): RivalryEntry | 'direct' {
  return (RIVALRY_ENTRIES as readonly string[]).includes(value ?? '')
    ? (value as RivalryEntry)
    : 'direct';
}

export function rivalryPlayerName(
  rivalry: Pick<RivalryScoreOnly, 'players'>,
  side: RivalrySide,
): string {
  const player = rivalry.players[side === 'a' ? 0 : 1];
  return player.displayName || player.handle;
}

/** "You lead Ana 13 : 9", from the viewer's side. Null when the viewer is not
 *  one of the two or they have no counted game. */
export function rivalryViewerLine(
  rivalry: RivalryScoreOnly,
  locale: Locale = currentLocale(),
): string | null {
  const side = rivalry.viewerSide;
  if (!side || rivalry.score.total === 0) return null;
  const other: RivalrySide = side === 'a' ? 'b' : 'a';
  const own = rivalry.score[side];
  const theirs = rivalry.score[other];
  const key: I18nKey =
    own > theirs
      ? 'rivalry.viewerLead'
      : own < theirs
        ? 'rivalry.viewerTrail'
        : 'rivalry.viewerLevel';
  return t(key, { name: rivalryPlayerName(rivalry, other), score: `${own} : ${theirs}` }, locale);
}

/** The score-only read; null on any failure, so a caller just leaves its line out. */
export async function fetchRivalryScore(
  handle: string,
  other: string,
): Promise<RivalryScoreOnly | null> {
  try {
    const response = await fetch(
      `/api/users/${encodeURIComponent(handle)}/vs/${encodeURIComponent(other)}?view=score`,
      { credentials: 'same-origin' },
    );
    if (!response.ok) return null;
    return ((await response.json()) as { rivalry: RivalryScoreOnly }).rivalry;
  } catch {
    return null;
  }
}
