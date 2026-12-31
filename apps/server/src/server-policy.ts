import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { BlockList, isIP } from 'node:net';
import {
  type GameEvent,
  type GameProjection,
  isPublicGameSpec,
  isRetiredGameSpec,
  maybeGameSpecForId,
  replayGameEvents,
  type VisibilityRulesId,
  xiangqiEndgamePracticeRouteFromPath,
} from '@mistboard/game';
import { isPlayIndexPath, playPageFromPath } from '@mistboard/game/play-pages';
import { renamedPlayerTeamKey } from '@mistboard/game/player-teams';

// Visibility rule: a finished game is public via replay endpoints; a LIVE game
// is observable only when its spec hides nothing (liveObservePolicy === 'open').
// Enforced at two layers — connection accept (canObserveLiveRoom) and replay
// HTTP (eventReplayResponse).

export type GameAccessMode = 'pvp' | 'pve' | 'eve' | 'imported' | 'manual';

type RuntimeEnvKey =
  | 'MISTBOARD_ADMIN_DEBUG_TOKEN'
  | 'MISTBOARD_ALLOW_IN_MEMORY_PERSISTENCE'
  | 'MISTBOARD_ALLOWED_ORIGINS'
  | 'MISTBOARD_ABORT_POLICY_SWEEP_MS'
  | 'MISTBOARD_DRAIN_TOKEN'
  | 'MISTBOARD_GUEST_PRESTART_ABORT_MS'
  | 'MISTBOARD_REQUIRE_DATABASE'
  | 'MISTBOARD_TRUSTED_PROXY_HOPS'
  | 'NODE_ENV'
  | 'RAILWAY_ENVIRONMENT'
  | 'RAILWAY_ENVIRONMENT_NAME'
  | 'RAILWAY_SERVICE_NAME';

export type RuntimeEnv = Partial<Record<RuntimeEnvKey, string>>;

export type EventReplayResponse =
  | { status: 200; body: { events: GameEvent[] } }
  | { status: 403; body: { error: 'game_not_public' } }
  | { status: 404; body: { error: 'not_found' } };

export function eventReplayResponse(events: GameEvent[] | null): EventReplayResponse {
  if (!events) return { status: 404, body: { error: 'not_found' } };
  if (canExposeFullEventReplay(events)) return { status: 200, body: { events } };
  return { status: 403, body: { error: 'game_not_public' } };
}

export function canExposeFullEventReplay(events: GameEvent[]): boolean {
  try {
    return replayGameEvents(events).state.status.type === 'finished';
  } catch {
    // Unknown or non-chess room-family event logs are not public replay data.
    return false;
  }
}

export function modeForProjection(projection: GameProjection): GameAccessMode {
  const whiteIsEngine = isServerEngineClient(projection.seats.white);
  const blackIsEngine = isServerEngineClient(projection.seats.black);
  if (whiteIsEngine && blackIsEngine) return 'eve';
  if (whiteIsEngine !== blackIsEngine) return 'pve';
  return 'pvp';
}

export function isServerEngineClient(clientId: string | undefined): boolean {
  if (!clientId) return false;
  return (
    clientId === 'random-engine' ||
    clientId === 'engine:white' ||
    clientId === 'engine:black' ||
    clientId.startsWith('engine:') ||
    clientId.startsWith('builtin-') ||
    clientId.startsWith('python-')
  );
}

// The ?client= id a socket names for itself. An engine seat holds no seat
// token: its id is its credential, and engine ids are public (snapshot
// `seats`, /api/games/current). So an id that reads as an engine is treated as
// absent and the caller mints a random one; refusing the socket instead would
// loop a browser that stored such an id, since it reuses any id that passes the
// grammar. Engines take their seats server-side and never through this parse.
export function parseNetworkClientId(value: string | null): string | null {
  if (!value) return null;
  if (!/^[a-zA-Z0-9:_-]{8,80}$/.test(value)) return null;
  return isServerEngineClient(value) ? null : value;
}

// May a non-seated client join this room's socket? A finished game is public for
// every spec (the replay/review surfaces already serve it). An IN-PROGRESS game is
// observable exactly when Mistboard TV may broadcast it (canServeLiveBoard): the
// spec hides nothing, or it is a hidden-identity spec whose tenant serves a
// spectator its public view (viewForClient for seat 'spectator', the
// "public view" row of docs-private/spectator-visibility-matrix.md). Until
// 2026-09-20 this was stricter than TV because those tenants handed a socket
// spectator an EMPTY board; they now serve the masked view, so the room URL and
// TV answer the same question with the same predicate.
export function canObserveRoom(isFinished: boolean, gameSpecId: string): boolean {
  if (isFinished) return true;
  return canServeLiveBoard(gameSpecId);
}

// GameProjection-shaped wrapper for the legacy chess room path. Variant-tenant
// rooms carry their own projection type and call canObserveRoom directly, so both
// socket paths decide admission with the same predicate.
export function canObserveLiveRoom(projection: GameProjection, gameSpecId: string): boolean {
  return canObserveRoom(projection.state.status.type === 'finished', gameSpecId);
}

// Per-visibility-class live-observation policy for Mistboard TV. This is the
// single decision point for whether an IN-PROGRESS game's board may leave the
// server, keyed on the spec's visibility axis and exhaustive over it (a new
// VisibilityRulesId member fails the build until it gets an explicit branch —
// the same fail-closed rule as variant dispatch):
//   'open'   — nothing is hidden; the live board is servable to anyone.
//   'masked' — hidden information exists and no public (spectator) view has been
//              built and tested for it, so serving anything would be a leak or a
//              design question we have not answered. No launched spec sits here;
//              it is where an unclassified hidden-identity spec fails closed to.
//   'sealed' — fog: hidden information exists and any pre-completion release
//              leaks it (even time-delayed truth is intel to a live player).
//              Fog games reach TV only via the finished-game replay path.
export type LiveObservePolicy = 'open' | 'masked' | 'sealed';

// The 'hidden-identity' visibility class covers two structurally different games,
// and only one of them can go live (split 2026-07-26; the merged class is why a
// Flip Jungle game could never reach the homepage board):
//
//   SYMMETRIC — the mask is identical for BOTH seats (banqi, jungle-flip: a
//   face-down tile hides its identity from everyone, and the per-seat views
//   differ only in whose turn it is). A spectator board built from either seat's
//   masked view therefore shows exactly what both players already see, so it
//   leaks nothing. These serve live.
//
//   ASYMMETRIC — each player knows something the other does not (jieqi: a
//   capturer learns the role of what it took). No seat's view is honest for a
//   spectator, so these need a PUBLIC view built on purpose: what a neutral
//   observer infers from the board alone, narrower than either seat
//   (getJieqiPublicView: the shared mask, a dark capture listed with no role).
//   Jieqi got one on 2026-09-20 and serves live through it, on the room socket
//   (jieqi-tenant viewForClient) and on TV (jieqiLiveWatchPayloadFor).
//
// Explicit and exhaustive over the hidden-identity specs: a new one fails
// hiddenIdentityLiveObservePolicy's key check in watch-live.test.ts until it is
// classified here, and an unclassified spec falls through to 'masked'.
// Three Kingdoms banqi (#628) serves a spectator the red seat's
// masked board, the same for both seats (three-kingdoms-banqi-hidden-info.test.ts).
// FFQ uses an observer projection that masks capturer-only covered roles,
// including in finished room histories (ffq-banqi-hidden-info.test.ts).
const SYMMETRIC_HIDDEN_IDENTITY_SPEC_IDS = [
  'banqi',
  'jungle-flip',
  'three-kingdoms-banqi',
] as const;
const ASYMMETRIC_HIDDEN_IDENTITY_SPEC_IDS_WITH_PUBLIC_VIEW = ['jieqi', 'ffq-banqi'] as const;

export const HIDDEN_IDENTITY_LIVE_OBSERVE: Readonly<Record<string, LiveObservePolicy>> = {
  ...Object.fromEntries(SYMMETRIC_HIDDEN_IDENTITY_SPEC_IDS.map((id) => [id, 'open' as const])),
  ...Object.fromEntries(
    ASYMMETRIC_HIDDEN_IDENTITY_SPEC_IDS_WITH_PUBLIC_VIEW.map((id) => [id, 'open' as const]),
  ),
};

// Concealed-hands specs whose tenant serves a spectator a table view with no
// concealed tile in it (no hand, no drawn tile, no wall) until the hand ends:
// Xiangqi Mahjong's xmjViewFor(state, 'spectator'), pinned by the spectator
// golden-wire tests in xiangqi-mahjong-spectate.test.ts. Hong Kong mahjong has
// no such view tested yet and stays sealed (fail-closed default).
export const CONCEALED_HANDS_LIVE_OBSERVE: Readonly<Record<string, LiveObservePolicy>> = {
  'xiangqi-mahjong': 'open',
};

export function liveObservePolicy(
  visibility: VisibilityRulesId,
  gameSpecId?: string,
): LiveObservePolicy {
  switch (visibility) {
    case 'open':
      return 'open';
    case 'hidden-identity':
      // Unknown/unclassified hidden-identity specs fail closed to 'masked'.
      return (gameSpecId && HIDDEN_IDENTITY_LIVE_OBSERVE[gameSpecId]) || 'masked';
    case 'dark':
      return 'sealed';
    case 'concealed-hands':
      // A spectator may see the discards, the melds and the counts, which are
      // public the moment they are made. A spec opens only once its tenant
      // serves a spectator view built for that (CONCEALED_HANDS_LIVE_OBSERVE);
      // every other one serves no live board, because a concealed hand leaking
      // to a spectator is the same class of failure as a fogged piece leaking.
      return (gameSpecId && CONCEALED_HANDS_LIVE_OBSERVE[gameSpecId]) || 'sealed';
  }
}

// True only when a live (in-progress) board for this spec may be served to a
// spectator surface. Unknown/unparseable spec ids refuse (fail-closed).
export function canServeLiveBoard(gameSpecId: string): boolean {
  const spec = maybeGameSpecForId(gameSpecId);
  if (!spec) return false;
  return liveObservePolicy(spec.visibility, spec.id) === 'open';
}

// The homepage TV channel airs a finished game on a delay (from its end, for its
// recorded length) only when the game could never be shown live: a fog/sealed
// variant. A live-capable variant already had its chance on the live board, so
// after the fact it only ever shows frozen. `variant` is the persisted
// games.variant string ('fog' is the pre-rename Fog Chess value). An unknown
// variant answers false: the client treats "not airable" as the safe state (a
// frozen final position), so this fails closed.
export function airsOnDelay(variant: string): boolean {
  const spec = maybeGameSpecForId(variant === 'fog' ? 'dark-chess' : variant);
  if (!spec) return false;
  return !canServeLiveBoard(spec.id);
}

// Tag each /api/games/showcase entry with whether the homepage TV may air it on
// a delay. The client reads a missing field as false.
export function withDelayedAir<T extends { variant: string }>(
  games: readonly T[],
): Array<T & { delayedAir: boolean }> {
  return games.map((game) => ({ ...game, delayedAir: airsOnDelay(game.variant) }));
}

// What a room serves a given client, keyed on the spec's visibility class and
// the game's status. This is the executable form of the signed-off matrix in
// docs-private/spectator-visibility-matrix.md, and it is the ONE place that
// decision lives: both the legacy chess payload path and the variant tenants
// consult it, so the two can never disagree about when a fog board opens up.
//
//   'truth'       — canonical state. Only ever returned for a FINISHED game,
//                   which is exactly what /game/:id already serves to any
//                   signed-out stranger, so this reveals nothing new.
//   'own-view'    — the seat's redacted view; what that player legitimately knows.
//   'public-view' — what a neutral observer infers from play alone. Narrower
//                   than either seat's view for asymmetric variants.
//   'nothing'     — no board at all.
//
// The `finished` argument MUST come from canonical projection state. It is the
// single line separating "reveal a completed game" from "reveal a live fog
// game", which is the only catastrophic failure in this table.
export type RoomViewPolicy = 'truth' | 'own-view' | 'public-view' | 'nothing';

export function roomViewPolicy(
  visibility: VisibilityRulesId,
  finished: boolean,
  seat: 'player' | 'spectator',
  gameSpecId?: string,
): RoomViewPolicy {
  // Every visibility class opens fully at completion, for players and
  // spectators alike (Brian, 2026-09-06). Before this, the room never revealed
  // at any status and the public reveal lived only at /game/:id, which left a
  // shared room link showing a blank board.
  if (gameSpecId === 'ffq-banqi' || gameSpecId === 'three-kingdoms-banqi') {
    return seat === 'player' ? 'own-view' : 'public-view';
  }
  if (finished) return 'truth';
  switch (visibility) {
    case 'open':
      // Nothing is hidden by the rules, so there is nothing to redact.
      return 'truth';
    case 'hidden-identity':
      return seat === 'player' ? 'own-view' : 'public-view';
    case 'dark':
      // The invariant: a live fog board never leaves the server for anyone but
      // the seat that owns it.
      return seat === 'player' ? 'own-view' : 'nothing';
    case 'concealed-hands':
      // Mahjong (added to the union after the matrix was signed). A live hand
      // is the same class of secret as a fogged piece: the seat sees its own.
      // A spectator sees the public table (discards, melds, counts) only for a
      // spec liveObservePolicy opens, and nothing otherwise, so the two agree.
      if (seat === 'player') return 'own-view';
      return liveObservePolicy(visibility, gameSpecId) === 'open' ? 'public-view' : 'nothing';
  }
}

// SPA fallback allowlist. The web client owns these routes (see apps/web/src/main.ts);
// the server must hand them index.html so direct hits and refreshes don't 404. Keep in
// sync with main.ts — server-policy.test.ts covers literal-route parity, and
// apps/web/src/variant-registry-sync.test.ts covers the per-tenant game/review routes.
// Page routes that were renamed, mapped to their canonical path. A renamed page
// keeps exactly one hop here rather than staying a live client route, so there
// is a single canonical URL for crawlers and one place to see what moved.
//
// /historical-xiangqi named the historical corpus, which is one of the three
// sources the games database lists (broadcast boards and games played here are
// the others), so the old path read as a much narrower surface than the page is.
// The database sat at /games from 2026-08-13 until /games became the
// current-games page (lichess: /games is what is being played now, /games/search
// is the database), so the hop now lands on /games/search. The per-game detail
// path is deliberately absent: /historical-xiangqi/game/:id still serves the
// archive review shell and the opening explorer links into it.
// A permanent hop carries the request's query to its target. A published link
// (a post, a video description, an outreach note) is tagged with utm_*, and a
// redirect that drops the query loses the campaign the visit came from, plus
// any shared position or filter. `search` is the raw '?...' part of the request
// target ('' or '?' when there is none); a target that already has a query
// gets the request's parameters appended after its own.
export function withRequestQuery(location: string, search: string): string {
  const query = search.startsWith('?') ? search.slice(1) : search;
  if (!query) return location;
  const hashAt = location.indexOf('#');
  const base = hashAt === -1 ? location : location.slice(0, hashAt);
  const hash = hashAt === -1 ? '' : location.slice(hashAt);
  return `${base}${base.includes('?') ? '&' : '?'}${query}${hash}`;
}

export function legacyPageRedirect(pathname: string): string | null {
  const normalized = pathname.replace(/\/+$/, '') || '/';
  if (normalized === '/historical-xiangqi' || normalized === '/historical-xiangqi/games') {
    return '/games/search';
  }
  // The announcement archive answers on two paths. /feed is canonical (every
  // internal link points there); /news served the identical page, so the pair
  // read as duplicates to a crawler. One permanent hop, no canonical tag.
  if (normalized === '/news') return '/feed';
  // The engine page moved from brianhliou.com/challenges/ as /challenges and
  // was renamed /champions the same day (2026-10-07): one reigning engine per
  // game. Each language keeps its prefix.
  const challenges = /^(\/zh-hans|\/zh-hant)?\/challenges$/.exec(normalized);
  if (challenges) return `${challenges[1] ?? ''}/champions`;
  // One team used to be a page per name its events printed (#605 Taiwan, #458
  // the rest); each old page goes to the team its players merged into.
  const team = /^\/players\/teams\/([^/]+)$/.exec(normalized);
  const mergedTeam = team ? renamedPlayerTeamKey(team[1]!) : null;
  if (mergedTeam) return `/players/teams/${mergedTeam}`;
  // The site owner's account was @brianhliou-dev until migration 225
  // (2026-12-08). Handles have no general redirect; this one is linked from
  // forum posts, chat and earlier mentions, so its profile pages follow.
  const ownerOldHandle = /^\/@\/brianhliou-dev(\/.*)?$/i.exec(normalized);
  if (ownerOldHandle) return `/@/brianhliou${ownerOldHandle[1] ?? ''}`;
  return null;
}

// Puzzles have one URL in every language: the trainer is translated by the
// stored locale, not a path prefix. A /zh-hans/puzzles or /zh-hant/puzzles link
// (hand-typed, or guessed from the rules and blog pages that do have one) used
// to land on the 404 shell; it hops to the same page without the prefix and
// carries the language as ?lang=, which the client stores and then drops.
export function localePuzzlesRedirect(pathname: string, search: string): string | null {
  const match = /^\/(zh-hans|zh-hant)(\/puzzles(?:\/[^?#]*)?)$/i.exec(pathname);
  if (!match) return null;
  const rest = match[2]!.replace(/\/+$/, '');
  const params = new URLSearchParams(search);
  params.set('lang', match[1]!.toLowerCase());
  return `${rest}?${params.toString()}`;
}

// The games database's filter links carried their query on /games for three
// weeks (2026-08-13 to 2026-09-02). A hit on /games with any database parameter
// is one of those links, not the current-games page, so it hops to
// /games/search with the query intact. A bare /games, or /games with the
// current-games page's own parameters, stays put.
const GAMES_SEARCH_QUERY_KEYS: readonly string[] = [
  'player',
  'event',
  'source',
  'result',
  'from',
  'to',
  'plyMin',
  'plyMax',
  'sort',
  'offset',
  'limit',
];

export function gamesSearchQueryRedirect(pathname: string, search: string): string | null {
  const normalized = pathname.replace(/\/+$/, '') || '/';
  if (normalized !== '/games' || !search || search === '?') return null;
  const params = new URLSearchParams(search);
  return GAMES_SEARCH_QUERY_KEYS.some((key) => params.has(key)) ? `/games/search${search}` : null;
}

/**
 * Paths served to be embedded in a third-party page. Everything else on this
 * site is same-origin only; these are deliberately frameable, so the patterns
 * are narrow on purpose: a study chapter or a finished game by id, the live
 * board, a puzzle, the analysis board, and nothing else. The web side mirrors
 * this list in embed/embed-route.ts.
 */
export const EMBED_ROUTE_PATTERNS = [
  {
    id: 'embed-study',
    test: (path: string) => /^\/embed\/study\/[A-Za-z0-9_-]{1,64}\/[A-Za-z0-9_-]{1,64}$/.test(path),
  },
  // A finished game, by room id. The page only ever shows what the public
  // review page already shows (the summary and events endpoints apply the
  // post-terminal reveal gate), so framing it widens nothing.
  { id: 'embed-game', test: (path: string) => /^\/embed\/game\/[A-Za-z0-9_-]{1,64}$/.test(path) },
  // The live board (a channel's featured game, else its last finished one),
  // today's puzzle or one by id, and the xiangqi analysis board. Each shows
  // only what the anonymous public sees on /watch, /puzzles and /analysis.
  {
    id: 'embed-puzzle',
    test: (path: string) => /^\/embed\/puzzle(?:\/[A-Za-z0-9_-]{1,64})?$/.test(path),
  },
  { id: 'embed-analysis', test: (path: string) => /^\/embed\/analysis(?:\/xiangqi)?$/.test(path) },
  // A bare move list carried in the query string, no game or study behind
  // it, so nothing stored is read: the page shows only what the embedder
  // typed. The variant list is the client's (EMBED_LINE_VARIANTS); an
  // unknown one gets the embed shell and a refusal there.
  { id: 'embed-line', test: (path: string) => /^\/embed\/line\/[a-z-]{1,32}$/.test(path) },
  // One relayed professional game: the same moves and names the public
  // broadcast page shows, nothing hidden (xiangqi is open information).
  {
    id: 'embed-broadcast-board',
    test: (path: string) => /^\/embed\/broadcast\/xiangqi\/board\/[A-Za-z0-9_-]{1,160}$/.test(path),
  },
  // The live board (a channel's featured game, else its last finished one),
  // today's puzzle or one by id, and the xiangqi analysis board. Each shows
  // only what the anonymous public sees on /watch, /puzzles and /analysis.
  { id: 'embed-tv', test: (path: string) => path === '/embed/tv' },
];

export function isEmbedRoute(pathname: string): boolean {
  const normalized = pathname.replace(/\/+$/, '') || '/';
  return EMBED_ROUTE_PATTERNS.some((row) => row.test(normalized));
}

export type ClientRoutePattern = { id: string; test(path: string): boolean };
/** Every /analysis/<slug> board, mirroring ANALYSIS_VARIANTS in
 *  apps/web/src/analysis-catalog.ts (analysis-catalog.test.ts checks both ways). */
export const ANALYSIS_BOARD_SLUGS: readonly string[] = [
  'xiangqi',
  'jieqi',
  'banqi',
  'ffq-banqi',
  'three-kingdoms-banqi',
  'duck-xiangqi',
  'crazyhouse-xiangqi',
  'dark-xiangqi',
  'dark-chess',
  'jungle',
  'jungle-flip',
  'chinese-checkers',
  'xiangqi-mahjong',
  'go',
  'gomoku',
  'fortress-xiangqi',
  'atomic-xiangqi',
];

/** Boards shown only to signed-in admins although their game is launched
 *  (mirrors ADMIN_ONLY_ANALYSIS_VARIANT_IDS in apps/web/src/analysis-catalog.ts):
 *  no zh URL, no head copy, no crawler entry and no sitemap line. */
export const ADMIN_ONLY_ANALYSIS_SLUGS: readonly string[] = ['xiangqi-mahjong'];

/** The boards that also answer under /zh-hans and /zh-hant: the launched ones
 *  that are not admin-only, read from each spec's launch switch (the web's LOCALIZED_ANALYSIS_VARIANT_IDS
 *  derives the same list). */
export const LOCALIZED_ANALYSIS_SLUGS: readonly string[] = ANALYSIS_BOARD_SLUGS.filter(
  (slug) =>
    isPublicGameSpec(slug) && !isRetiredGameSpec(slug) && !ADMIN_ONLY_ANALYSIS_SLUGS.includes(slug),
);

/** Unreleased boards and the flag each one's zh URLs answer behind (decided
 *  2026-12-02: every analysis board has /zh-hans and /zh-hant URLs). Never in
 *  LOCALIZED_ANALYSIS_SLUGS, so no sitemap or crawler row names them; with the
 *  flag off a zh prefix on one is an unknown path, and with it on every
 *  language of the board is noindex. The web mirrors it in analysis-catalog.ts. */
// Empty since Chinese Checkers launched (#1232); its zh URLs come from its
// launch switch through LOCALIZED_ANALYSIS_SLUGS like every launched board.
const UNRELEASED_LOCALIZED_ANALYSIS: Readonly<Record<string, () => boolean>> = {};

/** The unreleased boards whose zh URLs answer right now (their flag is on). */
export function unreleasedLocalizedAnalysisSlugs(): string[] {
  return Object.entries(UNRELEASED_LOCALIZED_ANALYSIS)
    .filter(([, enabled]) => enabled())
    .map(([slug]) => slug);
}

function isUnreleasedAnalysisPath(path: string): boolean {
  const match = /^(?:\/(?:zh-hans|zh-hant))?\/analysis\/([a-z0-9-]+)$/.exec(path);
  return match !== null && Object.hasOwn(UNRELEASED_LOCALIZED_ANALYSIS, match[1]);
}

/** Every /editor/<slug> board, mirroring EDITOR_VARIANT_IDS in
 *  apps/web/src/editor/editor-catalog.ts (editor-catalog.test.ts checks it). */
export const EDITOR_BOARD_SLUGS: readonly string[] = [
  'xiangqi',
  'jieqi',
  'banqi',
  'ffq-banqi',
  'three-kingdoms-banqi',
  'duck-xiangqi',
  'crazyhouse-xiangqi',
  'dark-xiangqi',
  'dark-chess',
  'jungle',
  'jungle-flip',
  'chinese-checkers',
  'go',
  'gomoku',
  'fortress-xiangqi',
  'atomic-xiangqi',
];

/** The editors that also answer under /zh-hans and /zh-hant: every editor whose
 *  board has zh analysis URLs (the web's LOCALIZED_EDITOR_VARIANT_IDS). */
export const LOCALIZED_EDITOR_SLUGS: readonly string[] = EDITOR_BOARD_SLUGS.filter((slug) =>
  LOCALIZED_ANALYSIS_SLUGS.includes(slug),
);

export function isLocalizedEditorPath(path: string): boolean {
  const match = /^\/(?:zh-hans|zh-hant)\/editor\/([a-z0-9-]+)$/.exec(path);
  return match !== null && LOCALIZED_EDITOR_SLUGS.includes(match[1]);
}

export function isLocalizedAnalysisPath(path: string): boolean {
  const match = /^\/(?:zh-hans|zh-hant)\/analysis\/([a-z0-9-]+)$/.exec(path);
  if (match === null) return false;
  return (
    LOCALIZED_ANALYSIS_SLUGS.includes(match[1]) ||
    UNRELEASED_LOCALIZED_ANALYSIS[match[1]]?.() === true
  );
}

const exact = (path: string): ClientRoutePattern => ({ id: path, test: (value) => value === path });
const prefix = (path: string): ClientRoutePattern => ({
  id: `${path}*`,
  test: (value) => value.startsWith(path),
});

// The complete admission table. The crawler manifest independently classifies
// every row; adding an unclassified route fails its conformance test.
export const CLIENT_ROUTE_PATTERNS: readonly ClientRoutePattern[] = [
  // The Chinese home pages. Served from their own prerendered files, but they
  // need to be client routes too, or the SPA fallback hands a reader the 404
  // shell when the prerender is missing — and before they existed the static
  // handler answered /zh-hans/ with a directory listing of the build.
  exact('/zh-hans'),
  exact('/zh-hant'),
  exact('/about'),
  exact('/zh-hans/about'),
  exact('/zh-hant/about'),
  // The legacy /learn hub is intentionally NOT here: it is gated off in the
  // web build (learnEnabled), so a prod direct hit falls through to the
  // branded 404 shell instead of booting a dead route. /learn/xiangqi (the
  // ungated xiangqi course) stays a client route.
  exact('/learn/xiangqi'),
  exact('/zh-hans/learn/xiangqi'),
  exact('/zh-hant/learn/xiangqi'),
  // /embed/study/:studyId/:chapterId — the one route on this site meant to be
  // rendered inside someone else's page. It is a client route like any other;
  // what makes it an embed is that the framing headers let it be framed and
  // the page renders the board alone (see isEmbedRoute).
  ...EMBED_ROUTE_PATTERNS,
  exact('/rules'),
  exact('/zh-hans/rules'),
  exact('/zh-hant/rules'),
  // /play lists the games; /play/<game> is one of them, ready to play. Both
  // answer in all three languages, and an unknown game under /play is a 404.
  {
    id: 'play',
    test: (path) =>
      !path.endsWith('/') && (isPlayIndexPath(path) || playPageFromPath(path) !== null),
  },
  exact('/watch'),
  exact('/videos'),
  exact('/zh-hans/videos'),
  exact('/zh-hant/videos'),
  exact('/streamer'),
  exact('/puzzles'),
  exact('/source'),
  exact('/zh-hans/source'),
  exact('/zh-hant/source'),
  exact('/contact'),
  exact('/patron'),
  exact('/faq'),
  exact('/zh-hans/faq'),
  exact('/zh-hant/faq'),
  exact('/terms'),
  exact('/zh-hans/terms'),
  exact('/zh-hant/terms'),
  exact('/privacy'),
  exact('/zh-hans/privacy'),
  exact('/zh-hant/privacy'),
  exact('/contribute'),
  exact('/zh-hans/contribute'),
  exact('/zh-hant/contribute'),
  exact('/creators'),
  exact('/zh-hans/creators'),
  exact('/zh-hant/creators'),
  exact('/champions'),
  exact('/zh-hans/champions'),
  exact('/zh-hant/champions'),
  // Renamed to /champions; legacyPageRedirect 301s these before the SPA
  // fallback, and main.ts still takes them (like /news).
  exact('/challenges'),
  exact('/zh-hans/challenges'),
  exact('/zh-hant/challenges'),
  exact('/changelog'),
  { id: 'changelog-month', test: (path) => /^\/changelog\/\d{4}-\d{2}$/.test(path) },
  exact('/developers'),
  exact('/api-docs'),
  exact('/thanks'),
  exact('/lag'),
  exact('/washington-xiangqi'),
  exact('/zh-hans/washington-xiangqi'),
  exact('/zh-hant/washington-xiangqi'),
  exact('/account'),
  exact('/account/settings'),
  prefix('/account/settings/'),
  exact('/inbox'),
  prefix('/inbox/'),
  exact('/following'),
  // #1427: the Friends page answers at /friends too (same page as /following).
  exact('/friends'),
  exact('/notifications'),
  exact('/correspondence'),
  // #1359: the page's copy is in the zh catalogs, so it answers in both scripts.
  exact('/zh-hans/correspondence'),
  exact('/zh-hant/correspondence'),
  prefix('/challenge/'),
  exact('/player'),
  exact('/player/rating-stats'),
  exact('/leaderboard'),
  exact('/news'),
  exact('/feed'),
  { id: 'feed-month', test: (path) => /^\/feed\/\d{4}-\d{2}$/.test(path) },
  exact('/forum'),
  exact('/forum/reports'),
  exact('/forum/etiquette'),
  exact('/database'),
  exact('/stats'),
  exact('/ops'),
  exact('/metrics'),
  exact('/verify-title'),
  exact('/titles'),
  exact('/report'),
  exact('/reports'),
  // Coach directory: /coach (list), /coach/edit (own editor), /coach/:handle
  // (public detail). All three are SPA client routes (apps/web/src/coach.ts).
  exact('/coach'),
  prefix('/coach/'),
  // Current games (/games: everything in progress right now) and the games
  // database (/games/search). The /historical-xiangqi index paths 301 to the
  // database in server-http and are not client routes any more. The per-game
  // detail path (/historical-xiangqi/game/:id) is unchanged and still below.
  exact('/games'),
  exact('/games/search'),
  // Monthly game downloads (apps/web/src/data-page.ts; the files are /api/data).
  exact('/data'),
  exact('/data/about'),
  exact('/zh-hans/data/about'),
  exact('/zh-hant/data/about'),
  // Import: paste a game, land on the analysis board. Mints nothing, so it
  // needs no server route of its own beyond being served the SPA shell.
  exact('/import'),
  exact('/engines'),
  exact('/accounts'),
  exact('/readouts'),
  exact('/bots'),
  exact('/zh-hans/bots'),
  exact('/zh-hant/bots'),
  exact('/blog'),
  exact('/zh-hans/blog'),
  exact('/zh-hant/blog'),
  prefix('/blog/'),
  prefix('/puzzles/'),
  prefix('/zh-hans/blog/'),
  prefix('/zh-hant/blog/'),
  prefix('/rules/'),
  { id: 'forum-category', test: (path) => /^\/forum\/[^/]+$/.test(path) },
  prefix('/forum/t/'),
  prefix('/forum/redirect/post/'),
  exact('/players'),
  { id: 'player-detail', test: (path) => /^\/players\/[^/]+$/.test(path) },
  { id: 'player-team', test: (path) => /^\/players\/teams\/[^/]+$/.test(path) },
  // #1314: the index and each player page under /zh-hans and /zh-hant; the
  // teams pages stay English-only.
  {
    id: 'localized-players',
    test: (path) => /^\/zh-han[st]\/players(?:\/(?!teams$)[^/]+)?$/.test(path),
  },
  exact('/broadcast/xiangqi'),
  exact('/broadcast/xiangqi/ops'),
  { id: 'broadcast-tour', test: (path) => /^\/broadcast\/xiangqi\/(?!board$)[^/]+$/.test(path) },
  {
    id: 'broadcast-round',
    test: (path) => /^\/broadcast\/xiangqi\/[^/]+\/round\/[^/]+$/.test(path),
  },
  { id: 'broadcast-board', test: (path) => /^\/broadcast\/xiangqi\/board\/[^/]+$/.test(path) },
  // #1314: the broadcast index and each event page under /zh-hans and /zh-hant;
  // rounds, boards and the section's own pages stay English-only.
  {
    id: 'localized-broadcast',
    test: (path) =>
      /^\/zh-han[st]\/broadcast\/xiangqi(?:\/(?!(?:board|calendar|about|ops)$)[^/]+)?$/.test(path),
  },
  prefix('/zh-hans/rules/'),
  prefix('/zh-hant/rules/'),
  prefix('/xiangqi/game/'),
  prefix('/historical-xiangqi/game/'),
  prefix('/dark-xiangqi/game/'),
  prefix('/banqi/game/'),
  prefix('/ffq-banqi/game/'),
  prefix('/three-kingdoms-banqi/game/'),
  prefix('/jungle/game/'),
  prefix('/jungle-flip/game/'),
  prefix('/jieqi/game/'),
  prefix('/fortress-xiangqi/game/'),
  prefix('/duck-xiangqi/game/'),
  prefix('/atomic-xiangqi/game/'),
  prefix('/crazyhouse-xiangqi/game/'),
  prefix('/xiangqi-mahjong/game/'),
  prefix('/gomoku/game/'),
  prefix('/go/game/'),
  prefix('/chinese-checkers/game/'),
  prefix('/game/'),
  // Study browse index (/study) + persisted study chapters. The study pages
  // serves the review SPA shell + mounts the ceval engine, so it is also a
  // review-shell route (COOP/COEP) below; the bare index is a plain client page.
  // The practice index is a plain client page: it lists curated studies and
  // mounts no board, so unlike /study/:id it is not a review-shell route.
  exact('/practice'),
  // The shelf in Chinese: the page and its zh catalogue shipped with the
  // English URL alone, and /zh-hans/practice 404'd (2026-10-07).
  exact('/zh-hans/practice'),
  exact('/zh-hant/practice'),
  // Practice from any position (?fen=&goal=&side=): the endgames page and the
  // board editor link here. It mounts the ceval engine, so it is also a
  // review-shell route below. The query is read fail-closed by the client.
  exact('/practice/position'),
  // One shelf exercise by set slug and position (/practice/endgames-horse/
  // horse-vs-advisor): the client looks the chapter up in this database and
  // replaces the URL with /study/:id/:chapter, so article links survive a
  // reseed and work off prod (#521). Only real set/position pairs are routes.
  { id: 'endgame-practice', test: (path) => xiangqiEndgamePracticeRouteFromPath(path) !== null },
  exact('/study'),
  exact('/zh-hans/study'),
  exact('/zh-hant/study'),
  { id: 'study-detail', test: (path) => /^\/study\/[A-Za-z0-9]+(?:\/[A-Za-z0-9]+)?$/.test(path) },
  // Locale-prefixed study permalinks (/zh-hans/study/:id) serve the same SPA
  // shell with localized meta; without these they would 404.
  {
    id: 'localized-study-detail',
    test: (path) => /^\/(?:zh-hans|zh-hant)\/study\/[A-Za-z0-9]+(?:\/[A-Za-z0-9]+)?$/.test(path),
  },
  // Standalone analysis board: bare /analysis (opens the flagship variant) or
  // /analysis/:variant, fed by a move list rather than a room. Serves the
  // review SPA shell and mounts the ceval engine, so it must also be a
  // review-shell route (COOP/COEP) below. Mirror analysis-catalog.ts, including
  // Gomoku's gated roomless board. The client checks gomokuOffered before
  // mounting; protected game data independently requires gomokuAdmits.
  // Chinese checkers (#1232) is gated the same way, by its build flag on the
  // client; the board reads no game data.
  {
    id: 'analysis',
    test: (path) => {
      if (path === '/analysis') return true;
      const match = /^\/analysis\/([a-z0-9-]+)$/.exec(path);
      return match !== null && ANALYSIS_BOARD_SLUGS.includes(match[1]);
    },
  },
  // Board editor: bare /editor (the flagship) or /editor/:variant, the same
  // catalog as /analysis. Plain client page: no engine, so not a review-shell
  // route.
  { id: 'editor', test: (path) => /^\/editor(?:\/[a-z0-9-]+)?$/.test(path) },
  // The boards in Chinese (象棋AI, 揭棋在线分析, 摆残局): every launched
  // analysis board and board editor. A retired or unknown slug under a zh
  // prefix still 404s, and a hidden one does while its flag is off.
  {
    id: 'localized-board',
    test: (path) => isLocalizedAnalysisPath(path) || isLocalizedEditorPath(path),
  },
  // /engine/:id is the admin engine-profile SPA page (single segment). Deeper
  // paths like /engine/fairy-stockfish/stockfish.js are vendored ceval assets
  // and MUST fall through to the static handler, not the index.html rewrite.
  { id: 'engine-detail', test: (path) => /^\/engine\/[^/]+$/.test(path) },
  prefix('/bot/'),
  prefix('/@/'),
  prefix('/room/'),
];

export function isClientRoute(pathname: string): boolean {
  const normalized = pathname.replace(/\/+$/, '') || '/';
  return CLIENT_ROUTE_PATTERNS.some((route) => route.test(normalized));
}

// Client routes that must never appear in a search index: the signed-in surface
// (auth, settings, inbox) and the per-account feeds, whose content is either
// per-account or empty to a crawler.
//
// /feed is NOT one of them and was removed 2026-08-27. Its name put it in this
// list on 2026-08-14, but it is the public announcement archive (the same class
// of page as /blog), not a personalised timeline, and it had been carrying a
// noindex while every internal link on the site pointed at it.
//
// These are already absent from the sitemap, which is not sufficient — a
// sitemap invites crawling, it does not forbid it, and Search Console showed
// /account?tab=login and /following picking up impressions on brand queries in
// the 90 days to 2026-08-14. A login page as a search result is the
// visible symptom; the quieter cost is that a dozen thin account pages compete
// with the real pages for the same query.
//
// robots.txt Disallow is the wrong tool here. These URLs are already indexed,
// and disallowing them would block the recrawl that is required to *see* the
// noindex, freezing them in the index instead of removing them. Serve the tag
// and let the crawler act on it.
//
// Deliberately excluded: /player, /source, /leaderboard, /privacy and /terms.
// The first two are in the sitemap on purpose and the rest are ordinary public
// pages — thin is not the same as private.
export function isNoindexRoute(pathname: string): boolean {
  const normalized = pathname.replace(/\/+$/, '') || '/';
  return (
    // Frame-only widgets duplicate the full public pages and have no useful
    // search landing content. They keep working in third-party iframes.
    isEmbedRoute(normalized) ||
    // Admin shells have no public preview or search content.
    normalized === '/ops' ||
    normalized === '/metrics' ||
    normalized === '/readouts' ||
    isNoFollowRoute(normalized) ||
    normalized === '/account' ||
    normalized === '/account/settings' ||
    normalized.startsWith('/account/settings/') ||
    normalized === '/inbox' ||
    normalized.startsWith('/inbox/') ||
    normalized === '/following' ||
    normalized === '/friends' ||
    normalized === '/notifications' ||
    normalized === '/correspondence' ||
    normalized === '/zh-hans/correspondence' ||
    normalized === '/zh-hant/correspondence' ||
    normalized.startsWith('/challenge/') ||
    // Utility pages with nothing to find in search: the connection-lag
    // diagnostic and the title-verification form. They served the homepage
    // title until 2026-10-24, and Bing filed them as duplicates of it.
    normalized === '/lag' ||
    normalized === '/verify-title' ||
    // The player report form: signed-in only, and empty without a player.
    normalized === '/report' ||
    // A signed-in player's own puzzle results: nothing for search. It was
    // noindex only because no puzzle answers to "dashboard" until #1440.
    normalized === '/puzzles/dashboard' ||
    // Unlisted since 2026-11-25: the rating distribution stays reachable by
    // URL, but nothing links it and search should drop it.
    normalized === '/player/rating-stats' ||
    // A live or finished room is a play surface, not a landing page: every
    // finished room duplicates its review page, and Google filed them as
    // "Duplicate without user-selected canonical" until 2026-11-27. Link
    // previews keep their own og: meta; only search drops them.
    /^\/room\/[^/]+$/.test(normalized) ||
    // One puzzle (and the fixed trainer pages beside it, /puzzles/dashboard
    // included): playable and shareable, never a search landing page. Decided
    // 2026-12-15: ~70% of the URLs we submitted for one search click in 28
    // days. The /puzzles hub stays indexed. zh-hans/zh-hant twins redirect here.
    /^\/puzzles\/[^/]+$/.test(normalized) ||
    isSitePlayedGamePage(normalized) ||
    // An unreleased analysis board, in any language: reachable by URL for
    // testers, never a search landing page.
    isUnreleasedAnalysisPath(normalized)
  );
}

// Decided 2026-11-07 (#963): admin and utility shells stay fetchable so
// crawlers can see noindex; their links do not need search discovery.
export function isNoFollowRoute(pathname: string): boolean {
  const normalized = pathname.replace(/\/+$/, '') || '/';
  return (
    normalized === '/titles' ||
    normalized === '/reports' ||
    normalized === '/engines' ||
    /^\/engine\/[^/]+$/.test(normalized) ||
    normalized === '/accounts' ||
    normalized === '/database' ||
    normalized === '/forum/reports' ||
    normalized === '/broadcast/xiangqi/ops' ||
    normalized === '/practice/position'
  );
}

// A finished game played on the site (/<variant>/game/:id) is one board under
// a "<name> vs <name>" title, thousands of them, most against a bot: thin and
// near-identical to a crawler, and none is in a sitemap. They served with no
// canonical and indexable until 2026-10-17, the way the bare /game/:id did
// until SEO backlog D8 (serveGamePage). `follow` keeps the player links.
// The archive (/historical-xiangqi/game/:id) is a record of real events and
// stays indexable.
function isSitePlayedGamePage(normalized: string): boolean {
  return (
    /^\/[a-z0-9-]+\/game\/[^/]+$/.test(normalized) && !normalized.startsWith('/historical-xiangqi/')
  );
}

// Review-shell document routes: the postgame board at /game/:id and each
// /<variant>/game/:id, the standalone analysis board /analysis/:variant, study
// pages, and the puzzle trainer /puzzles(/:id). These serve a SPA shell that can
// mount the in-browser analysis engine (WASM threads, SharedArrayBuffer, which
// requires cross-origin isolation). server-http sends COOP/COEP on exactly these
// responses so the isolation stays scoped to these surfaces. Live /room/ routes
// are deliberately excluded: the engine is postgame-only, and isolation there
// would buy nothing.
//
// Both /puzzles (the list) and /puzzles/:id are included: cross-origin isolation
// is fixed at document-load time and client-side pushState navigation between
// puzzles does not re-request the document, so whichever puzzle URL the user
// first loads must already carry the headers for the post-completion engine to
// run. COEP is `require-corp` (see server-http), so a cross-origin subresource
// on any of these pages must be CORS-loaded or send CORP.
//
// Keep the single optional variant segment in sync with the /<variant>/game/
// tenants in isClientRoute above; apps/web/src/variant-registry-sync.test.ts
// fails for any tenant postgame or review route this does not isolate.
export function isReviewShellRoute(pathname: string): boolean {
  const normalized = pathname.replace(/\/+$/, '') || '/';
  return (
    /^(?:\/[a-z0-9-]+)?\/game\/[^/]+$/.test(normalized) ||
    /^\/historical-xiangqi\/game\/[^/]+$/.test(normalized) ||
    /^\/analysis(?:\/[a-z0-9-]+)?$/.test(normalized) ||
    // A Chinese board runs the same engine as its English one.
    isLocalizedAnalysisPath(normalized) ||
    // Both the bare and locale-prefixed study permalinks mount the ceval engine,
    // so both need the COOP/COEP headers or SharedArrayBuffer silently goes away
    // on the localized URL only.
    /^(?:\/(?:zh-hans|zh-hant))?\/study\/[A-Za-z0-9]+(?:\/[A-Za-z0-9]+)?$/.test(normalized) ||
    // Practice from a position runs the engine against the learner, so it needs
    // SharedArrayBuffer like a study practice chapter does.
    normalized === '/practice/position' ||
    normalized === '/puzzles' ||
    /^\/puzzles\/[^/]+$/.test(normalized) ||
    // A finished broadcast board is a review with the ceval engine, and it opens
    // in place from its event page (pushState, no reload), so every broadcast
    // reader page must be isolated, not just the board URL: isolation is fixed
    // when the document loads. The operator console keeps a plain document.
    // Missing entirely until 2026-09-23: the local engine told Chrome readers
    // "Safari cannot run it yet" on every broadcast board in prod.
    (/^\/broadcast\/xiangqi(?:\/.*)?$/.test(normalized) &&
      !/^\/broadcast\/xiangqi\/ops(?:\/|$)/.test(normalized)) ||
    // The Chinese index and event pages open boards in place the same way (#1314).
    /^\/zh-han[st]\/broadcast\/xiangqi(?:\/(?!(?:board|calendar|about|ops)$)[^/]+)?$/.test(
      normalized,
    )
  );
}

export function adminDebugTokenFromProtocolHeader(
  value: string | string[] | undefined,
): string | undefined {
  return tokenFromProtocolHeader(value, 'mistboard-admin-debug.');
}

export function seatTokenFromProtocolHeader(
  value: string | string[] | undefined,
): string | undefined {
  return tokenFromProtocolHeader(value, 'mistboard-seat.');
}

function tokenFromProtocolHeader(
  value: string | string[] | undefined,
  prefix: string,
): string | undefined {
  const header = Array.isArray(value) ? value.join(',') : value;
  if (!header) return undefined;
  return header
    .split(',')
    .map((part) => part.trim())
    .find((part) => part.startsWith(prefix))
    ?.slice(prefix.length);
}

export function isAdminDebugToken(
  candidate: string | undefined,
  env: RuntimeEnv = process.env,
): boolean {
  const expected = env.MISTBOARD_ADMIN_DEBUG_TOKEN;
  if (!expected || !candidate) return false;
  const left = Buffer.from(candidate);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

// Drain-token check. Uses a SEPARATE env var from the debug token so a leak in
// either secret doesn't escalate. Constant-time compare. See
// docs/server-restart-pause-resume.md (Security & hardening).
export function isDrainToken(
  candidate: string | undefined,
  env: RuntimeEnv = process.env,
): boolean {
  const expected = env.MISTBOARD_DRAIN_TOKEN;
  if (!expected || !candidate) return false;
  const left = Buffer.from(candidate);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function isDatabaseRequired(env: RuntimeEnv = process.env): boolean {
  if (parseBooleanEnv(env.MISTBOARD_ALLOW_IN_MEMORY_PERSISTENCE)) return false;
  if (parseBooleanEnv(env.MISTBOARD_REQUIRE_DATABASE)) return true;
  return isProductionLikeRuntime(env);
}

export function isProductionLikeRuntime(env: RuntimeEnv = process.env): boolean {
  return (
    env.NODE_ENV === 'production' ||
    env.RAILWAY_ENVIRONMENT === 'production' ||
    env.RAILWAY_ENVIRONMENT_NAME === 'production' ||
    env.RAILWAY_SERVICE_NAME !== undefined
  );
}

export function isAllowedWebSocketOrigin(
  origin: string | undefined,
  host: string | undefined,
  env: RuntimeEnv = process.env,
): boolean {
  if (!isProductionLikeRuntime(env)) return true;
  if (!origin) return false;
  return allowedWebSocketOrigins(host, env).has(origin);
}

export function allowedWebSocketOrigins(
  host: string | undefined,
  env: RuntimeEnv = process.env,
): Set<string> {
  const configured = parseCsvEnv(env.MISTBOARD_ALLOWED_ORIGINS);
  if (configured.length > 0) return new Set(configured);
  return host ? new Set([`https://${host}`]) : new Set();
}

// The site's own pages, which read GET /api/ping from the socket host (a
// different origin) so the account dropdown times the path games take.
const SITE_ORIGINS = ['https://mistboard.com', 'https://www.mistboard.com'];

// The Access-Control-Allow-Origin value for a cross-origin /api/ping: the
// request's origin echoed when it is the site or an origin the socket already
// accepts, else null (no header, so the browser withholds the response). Never
// paired with Allow-Credentials: the probe sends no cookies.
export function pingCorsAllowOrigin(
  origin: string | undefined,
  host: string | undefined,
  env: RuntimeEnv = process.env,
): string | null {
  if (!origin) return null;
  if (SITE_ORIGINS.includes(origin)) return origin;
  return allowedWebSocketOrigins(host, env).has(origin) ? origin : null;
}

export function recordMessageTimestamp(
  timestamps: number[],
  now: number,
  limit: number,
  windowMs: number,
): boolean {
  const cutoff = now - windowMs;
  while (timestamps.length > 0 && timestamps[0]! < cutoff) timestamps.shift();
  timestamps.push(now);
  return timestamps.length <= limit;
}

export function parsePositiveInteger(value: string | undefined): number | null {
  if (!value) return null;
  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

export function parseNonNegativeInteger(value: string | undefined): number | null {
  if (!value) return null;
  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
}

// Number of proxy hops in front of the server that we trust to have appended a
// correct client address to X-Forwarded-For. The trusted client IP is that many
// hops from the END of the list — everything to its left is client-supplied and
// must not be trusted. Defaults to 1, matching the Railway deployment (a single
// edge proxy). Set MISTBOARD_TRUSTED_PROXY_HOPS to the real depth if the request
// path changes. A value of 0 means "trust no forwarded hop" — use the socket
// address only.
export function trustedProxyHops(env: RuntimeEnv = process.env): number {
  return parseNonNegativeInteger(env.MISTBOARD_TRUSTED_PROXY_HOPS) ?? 1;
}

// Source: https://www.cloudflare.com/ips-v4 and https://www.cloudflare.com/ips-v6,
// fetched 2026-11-09. Only these hops may vouch for cf-connecting-ip.
export const CLOUDFLARE_IP_RANGES = [
  '173.245.48.0/20',
  '103.21.244.0/22',
  '103.22.200.0/22',
  '103.31.4.0/22',
  '141.101.64.0/18',
  '108.162.192.0/18',
  '190.93.240.0/20',
  '188.114.96.0/20',
  '197.234.240.0/22',
  '198.41.128.0/17',
  '162.158.0.0/15',
  '104.16.0.0/13',
  '104.24.0.0/14',
  '172.64.0.0/13',
  '131.0.72.0/22',
  '2400:cb00::/32',
  '2606:4700::/32',
  '2803:f800::/32',
  '2405:b500::/32',
  '2405:8100::/32',
  '2a06:98c0::/29',
  '2c0f:f248::/32',
] as const;

const cloudflareAddresses = new BlockList();
for (const range of CLOUDFLARE_IP_RANGES) {
  const [address, prefix] = range.split('/');
  cloudflareAddresses.addSubnet(address!, Number(prefix), isIP(address!) === 4 ? 'ipv4' : 'ipv6');
}

// True if `ip` is private, loopback, link-local, CGNAT, unspecified, or the
// 'unknown' sentinel — i.e. not a public address. A correctly-resolved client
// IP should be public, so a private one signals that MISTBOARD_TRUSTED_PROXY_HOPS
// no longer matches the real proxy topology. Handles IPv4, IPv6, and IPv4-mapped
// IPv6 (::ffff:a.b.c.d).
export function isPrivateOrReservedIp(ip: string): boolean {
  if (!ip || ip === 'unknown') return true;
  let addr = ip.trim().toLowerCase();
  if (addr.startsWith('[')) addr = addr.slice(1);
  if (addr.endsWith(']')) addr = addr.slice(0, -1);
  const zone = addr.indexOf('%');
  if (zone !== -1) addr = addr.slice(0, zone);
  const mapped = addr.match(/^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
  if (mapped) addr = mapped[1]!;

  if (addr.includes(':')) {
    if (addr === '::1' || addr === '::') return true; // loopback / unspecified
    const head = Number.parseInt(addr.split(':')[0] ?? '', 16);
    if (Number.isNaN(head)) return true; // unparseable → not a usable public addr
    if ((head & 0xfe00) === 0xfc00) return true; // fc00::/7 unique-local
    if ((head & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    return false;
  }

  const octets = addr.split('.');
  if (octets.length !== 4) return true;
  const o = octets.map((p) => Number.parseInt(p, 10));
  if (o.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;
  const [a, b] = o as number[];
  if (a === 10 || a === 127 || a === 0) return true; // 10/8, loopback, 0/8
  if (a === 192 && b === 168) return true; // 192.168/16
  if (a === 172 && b! >= 16 && b! <= 31) return true; // 172.16/12
  if (a === 169 && b === 254) return true; // 169.254/16 link-local
  if (a === 100 && b! >= 64 && b! <= 127) return true; // 100.64/10 CGNAT
  return false;
}

let cachedProxyTrustWarning: string | null = null;

// Returns a warning string if `ip` (resolved from X-Forwarded-For) is
// private/reserved in a production-like runtime — the signature of a proxy-depth
// misconfiguration — else null. Pure; the once-per-process side effect lives in
// clientIpForRateLimit.
export function proxyTrustWarningFor(
  ip: string,
  hops: number,
  env: RuntimeEnv = process.env,
): string | null {
  if (!isProductionLikeRuntime(env)) return null;
  if (!isPrivateOrReservedIp(ip)) return null;
  return (
    `[proxy-trust] client IP resolved from X-Forwarded-For is private/reserved; ` +
    `MISTBOARD_TRUSTED_PROXY_HOPS=${hops} likely no longer matches the real proxy depth. ` +
    `Rate-limit keys may collapse into one bucket (over-throttle), or if hops is too high the ` +
    `spoofable X-Forwarded-For prefix is being read (GHSA-3fx7 reopened). Verify the proxy topology.`
  );
}

// The first proxy-trust warning observed this process, or null. Exposed on
// /api/server-status so the proxy-depth assumption can be checked without log access.
export function getProxyTrustWarning(): string | null {
  return cachedProxyTrustWarning;
}

// Resolve the client IP used as a rate-limit / abuse key. We trust only the hop
// the proxy appended (counted from the right), never the leftmost hop, which is
// fully attacker-controlled: a client can send any X-Forwarded-For it likes, and
// the proxy only appends — it does not strip — so the first entry is spoofable.
// Reading the wrong end let an attacker rotate the header to land in a fresh
// bucket every request and bypass every per-IP limit. Falls back to the socket
// address when the header is missing, has too few hops, or hop trust is disabled,
// and to a stable 'unknown' so address-less requests still share one bucket
// rather than slipping past the limiter.
// A Cloudflare hop may supply the visitor address in cf-connecting-ip. Check
// only the already-trusted hop against Cloudflare's ranges, so direct-origin
// callers cannot forge that header to rotate rate-limit keys.
export function clientIpForRateLimit(
  request: Pick<IncomingMessage, 'headers' | 'socket'>,
  env: RuntimeEnv = process.env,
): string {
  const hops = trustedProxyHops(env);
  const header = request.headers['x-forwarded-for'];
  const raw = Array.isArray(header) ? header.join(',') : header;
  let trusted = request.socket.remoteAddress ?? 'unknown';
  if (hops > 0 && typeof raw === 'string' && raw.length > 0) {
    const forwarded = raw
      .split(',')
      .map((part) => part.trim())
      .filter((part) => part.length > 0);
    const forwardedHop = forwarded[forwarded.length - hops];
    if (forwardedHop) {
      trusted = forwardedHop;
      if (cachedProxyTrustWarning === null) {
        const warning = proxyTrustWarningFor(trusted, hops, env);
        if (warning) {
          cachedProxyTrustWarning = warning;
          console.warn(warning);
        }
      }
    }
  }
  const visitorHeader = request.headers['cf-connecting-ip'];
  const visitor = typeof visitorHeader === 'string' ? visitorHeader.trim() : '';
  const family = isIP(trusted);
  // BlockList's IPv6 lookup also matches IPv4 subnets for mapped IPv6 addresses.
  if (
    family !== 0 &&
    cloudflareAddresses.check(trusted, family === 4 ? 'ipv4' : 'ipv6') &&
    isIP(visitor) !== 0
  ) {
    return visitor;
  }
  return trusted;
}

function parseBooleanEnv(value: string | undefined): boolean {
  return value === '1' || value === 'true' || value === 'yes';
}

function parseCsvEnv(value: string | undefined): string[] {
  if (!value) return [];
  return value
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
}
