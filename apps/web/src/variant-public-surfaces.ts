import {
  CHINESE_CHECKERS_SPEC_ID,
  DARK_CHESS_SPEC_ID,
  DARK_XIANGQI_SPEC_ID,
  FFQ_BANQI_SPEC_ID,
  GAME_SPECS,
  type GameSpecId,
  GO_SPEC_ID,
  GOMOKU_SPEC_ID,
  isPublicGameSpec,
  isRetiredGameSpec,
  THREE_KINGDOMS_BANQI_SPEC_ID,
} from '@mistboard/game';
import {
  chineseCheckersEnabled,
  ffqBanqiEnabled,
  gomokuEnabled,
  threeKingdomsBanqiEnabled,
} from './feature-flags.js';
import { goOffered } from './go-access.js';
import { localizedHref } from './i18n/locale.js';
import { webVariantTenantForRoomId, webVariantTenantForSpecId } from './variant-tenant/registry.js';

// One public-surface switch per game spec: its `publicSurface` in GAME_SPECS
// (packages/game/src/game-specs.ts), read through isPublicGameSpec. This
// controls discoverable UI: rules rails/tiles, homepage article cards, homepage
// News, and /feed entries. Direct URLs can stay reachable for review/backcompat;
// they are not listings. It is the same switch the server's allowlist, rating
// pools, sitemap and /stats read, so a launch is one edit there
// (launch-switch.test.ts). Hidden today: Fortress and Atomic Xiangqi (retired
// 2026-10-11; their rules pages stay up by URL, unindexed), HK mahjong
// (allowlisted playtest), and study-only chess (no rules page, no tile, no feed
// entry). Xiangqi Mahjong launched for search on 2026-10-25.

const gameSpecIds = new Set<string>(GAME_SPECS.map((spec) => spec.id));
// Reachable by URL, unlisted and unindexed. The server's
// NON_INDEXED_ARTICLE_SLUGS carries the same slugs (articles-meta-sync.test.ts
// holds the two together). /rules/shogi4 (a guest page, not a Mistboard
// variant) left on 2026-11-28: indexed and in the sitemap, still unlisted
// through `showInIndex: false`, as a test of whether an unlisted rules page for
// an obscure game earns search impressions. /rules/crazyhouse-xiangqi was held here for polish
// on 2026-10-02 and went public the same day (Brian).
// The Xiangqi Mahjong rules page follows its spec's launch switch through
// RULES_GAME_SPEC_BY_SLUG: unlisted and unindexed while the spec is hidden.
const HIDDEN_RULES_SLUGS = new Set<string>([]);
// Rules pages whose slug is not the spec id. variant-conformance.test.ts holds
// every variant's rules link to a rules page that exists.
const RULES_GAME_SPEC_BY_SLUG: Record<string, GameSpecId> = {
  fanfanqi: 'ffq-banqi',
  'fog-chess': 'dark-chess',
  'fog-xiangqi': 'dark-xiangqi',
  'xiangqi-mahjong-32': 'xiangqi-mahjong',
};
// /rules/chess is the chess primer (hidden from the rail since 2026-07-03,
// indexed, linked from the Fog Chess page). It documents the game, not the
// study-only `chess` spec that shares its name, so it must not inherit that
// spec's hidden surface: the slug resolves to no spec.
const RULES_SLUGS_NOT_A_SPEC = new Set(['chess']);

export function isGameSpecId(value: string): value is GameSpecId {
  return gameSpecIds.has(value);
}

export function variantPublicSurfaceEnabled(id: GameSpecId): boolean {
  return isPublicGameSpec(id);
}

/** The listed `/rules/<slug>` page for a game spec id off the wire, or null
 *  when the variant has no public rules page (study-only, unlisted, retired,
 *  unknown). The forward direction of RULES_GAME_SPEC_BY_SLUG. */
export function rulesHrefForGameSpec(id: string): string | null {
  if (!isGameSpecId(id) || !variantPublicSurfaceEnabled(id) || isRetiredGameSpec(id)) return null;
  return `/rules/${rulesSlugForGameSpec(id)}`;
}

/** The `/rules/<slug>` slug that documents a game spec, whether or not it is
 *  listed. Ungated so a test can hold every variant to a page that exists. */
export function rulesSlugForGameSpec(id: GameSpecId): string {
  const aliased = Object.entries(RULES_GAME_SPEC_BY_SLUG).find(([, specId]) => specId === id);
  return aliased?.[0] ?? id;
}

/** Rules pages served outside the article registry, behind a build flag, for
 *  a variant that is not launched. A room, replay or review of the variant
 *  links its name here while the flag is on. English only: the page has no
 *  locale prefix. `ownPlayCta`: the page ends in its own play section, so the
 *  rules page adds no play row above the intro (articles.ts buildRulesPlayCta). */
export const GATED_RULES_PAGES: Partial<
  Record<
    GameSpecId,
    { readonly href: string; readonly enabled: () => boolean; readonly ownPlayCta?: true }
  >
> = {
  // Must match CHINESE_CHECKERS_RULES_HREF (chinese-checkers-rules-route.ts).
  [CHINESE_CHECKERS_SPEC_ID]: { href: '/rules/chinese-checkers', enabled: chineseCheckersEnabled },
  // Must match GO_RULES_HREF (go-rules-route.ts). Admin only while Go is
  // hidden: the build flag or an admin account, as the page itself (#1231).
  [GO_SPEC_ID]: { href: '/rules/go', enabled: goOffered, ownPlayCta: true },
};

/** The variant link on a meta card (a room's info card, a replay, a review):
 *  rulesHrefForGameSpec in the page locale, or a flag-gated variant's own
 *  rules page while its flag is on. Null when the variant has no rules page
 *  to show. */
export function localizedRulesHref(gameSpecId: string | null | undefined): string | null {
  const href = gameSpecId ? rulesHrefForGameSpec(gameSpecId) : null;
  if (href) return localizedHref(href);
  const gated = gameSpecId && isGameSpecId(gameSpecId) ? GATED_RULES_PAGES[gameSpecId] : undefined;
  return gated?.enabled() ? gated.href : null;
}

/** The same link for a room id, resolved by its tenant's prefix (review pages
 *  know the room, not the spec). */
export function localizedRulesHrefForRoom(roomId: string): string | null {
  return localizedRulesHref(webVariantTenantForRoomId(roomId)?.gameSpecId);
}

/** Preview a hidden spec in an explicitly enabled build. Launched rules pages
 * follow publicSurface independently of their build-time play gate. */
export function variantPlaytestSurfaceEnabled(id: GameSpecId): boolean {
  return (
    (id === THREE_KINGDOMS_BANQI_SPEC_ID && threeKingdomsBanqiEnabled()) ||
    (id === GOMOKU_SPEC_ID && gomokuEnabled()) ||
    (id === FFQ_BANQI_SPEC_ID && ffqBanqiEnabled())
  );
}

export function rulesSlugPublicSurfaceEnabled(slug: string): boolean {
  if (HIDDEN_RULES_SLUGS.has(slug)) return false;
  if (RULES_SLUGS_NOT_A_SPEC.has(slug)) return true;
  const gameSpecId = RULES_GAME_SPEC_BY_SLUG[slug] ?? slug;
  return (
    !isGameSpecId(gameSpecId) ||
    variantPublicSurfaceEnabled(gameSpecId) ||
    variantPlaytestSurfaceEnabled(gameSpecId)
  );
}

/** Whether a published page carries `noindex, follow`: a rules page whose
 *  variant is off the public surfaces, or any article marked `noindex`. The
 *  prerenderer stamps it and the server's sitemap mirrors it
 *  (articleIsIndexable; articles-meta-sync.test.ts holds the two together). */
export function articleIsNoindex(article: {
  kind: string;
  slug: string;
  noindex?: boolean;
}): boolean {
  if (article.noindex === true) return true;
  return article.kind === 'rules' && !rulesSlugPublicSurfaceEnabled(article.slug);
}

export function rulesHrefPublicSurfaceEnabled(href: string | undefined): boolean {
  const slug = rulesSlugFromHref(href);
  return slug === null || rulesSlugPublicSurfaceEnabled(slug);
}

export function gameSpecIdFromRulesHref(href: string | undefined): GameSpecId | null {
  const slug = rulesSlugFromHref(href);
  if (slug === null) return null;
  return gameSpecIdFromRulesSlug(slug);
}

/** The variant a `/rules/<slug>` page documents, or null when the slug is a
 *  concept page (`server-enforced-fog`) rather than a game. */
export function gameSpecIdFromRulesSlug(slug: string): GameSpecId | null {
  // Without this, /rules/chess would resolve to the study-only spec and the
  // rules page would grow a "play a friend" button leading to a 501.
  if (RULES_SLUGS_NOT_A_SPEC.has(slug)) return null;
  const gameSpecId = RULES_GAME_SPEC_BY_SLUG[slug] ?? slug;
  return isGameSpecId(gameSpecId) ? gameSpecId : null;
}

/** Whether a variant is offered a computer opponent in the play menu.
 *
 *  This is the ONE answer to "does this variant have a bot" on the web client,
 *  and it is deliberately not derivable from the tenant registry alone: the
 *  chess stack (dark chess) and the Xiangqi fog variants default their engines
 *  server-side and carry no tenant `engineOptions`, so a registry-only read
 *  reports "no bot" for variants that have one. Any surface that offers a
 *  "play the computer" link must call this rather than re-deriving it, or the
 *  link and the dialog it opens will disagree. */
export function variantSupportsPve(gameSpecId: GameSpecId): boolean {
  if (gameSpecId === DARK_CHESS_SPEC_ID || gameSpecId === DARK_XIANGQI_SPEC_ID) return true;
  return Boolean(webVariantTenantForSpecId(gameSpecId)?.landing?.engineOptions);
}

function rulesSlugFromHref(href: string | undefined): string | null {
  if (!href) return null;
  let pathname: string;
  try {
    pathname = new URL(href, 'https://mistboard.local').pathname;
  } catch {
    return null;
  }
  const match = pathname.match(/^\/rules\/([^/]+)$/);
  if (!match) return null;
  return decodeURIComponent(match[1]);
}
