// Share cards for variant-tenant games (#368): the page meta a scraper reads on
// /<tenant>/game/:id and /room/:id, and the PNG behind it at /og/game/:id.png.
//
// The fog chess card (og-image.ts serveGameOgImage) draws both fog views of the
// final position. A tenant card draws ONE board, the position card's renderer
// (og-position.ts), framed by the pairing and the result; a tile match draws
// its final tai scoreboard instead. The position a board card
// shows is the game's turning point when the review has been analysed, else
// the final position (see cardPly).
//
// Board cards are finished games only, twice over: getGameSummary reads completed rows, and the
// tenant's fenAtPly or finalScores yields nothing for a log that does not end
// finished. A live review page gets only the seat names and variant, never a card.

import type { ServerResponse } from 'node:http';
import { GAME_IMAGE_VERSION, GO_SPEC_ID, maybeGameSpecForId, winPercent } from '@mistboard/game';
import { liveSeatEngineName } from './first-party-bots.js';
import { type CardArt, loadCardArt, renderBoardCard } from './og-card-board.js';
import { serveGameOgImage } from './og-image.js';
import { isPositionOgVariant, positionOgVariantLabel, resolvePositionOg } from './og-position.js';
import { escapeXml, OG_FONT, OG_HEIGHT, OG_WIDTH } from './og-primitives.js';
import { createPngCache, redirectToDefault, svgToPng, writePng } from './og-raster.js';
import * as persistence from './persistence.js';
import type { StoredPlyEval } from './persistence-game-analysis.js';
import { isReplayableGame } from './replayable-games.js';
import { postgamePlayers } from './routes/lib.js';
import {
  type CardLang,
  type TenantManagedRoom,
  type VariantTenantCard,
  type VariantTenantRegistration,
  variantTenantForRoomId,
} from './variant-tenant/registry.js';

/** The card's version (@mistboard/game GAME_IMAGE_VERSION, which the review
 *  page's image download shares). */
export const TENANT_GAME_OG_IMAGE_VERSION = GAME_IMAGE_VERSION;

/** Smallest eval swing, in win% points for the side that moved, that counts as
 *  the turning point. Lichess's "mistake" threshold (analysis.ts moveJudgment);
 *  under it the game had no turning point worth a picture and the final
 *  position is the honest card. */
export const CARD_PLY_MIN_SWING = 10;

/** How a card request reached here. `admitted`: the caller already passed the
 *  variant's own read gate (go-http.ts: an admin account while Go is admin
 *  only), so a hidden playtest's card is drawn for it and sent uncached by any
 *  shared cache. Every other caller gets a hidden spec's card only once its
 *  runtime flag is on (cardEnabled). */
export type CardAccess = { admitted?: boolean };

/** A card request: its access, and the language a card that has words of its
 *  own is drawn in (Go's result line and name; go-http.ts reads `?lang=`).
 *  Every other card ignores `lang` and stays English. */
export type CardRequest = CardAccess & { lang?: CardLang };

const CACHE_ENTRIES = 500;
const cache = createPngCache(CACHE_ENTRIES);

/** The three reads a card needs, injectable so tests run without Postgres. */
export type TenantGameCardStore = {
  summary: (roomId: string) => Promise<persistence.GameRecord | null>;
  events: (roomId: string) => Promise<readonly { type: string; roomId: string }[] | null>;
  analysis: (roomId: string, engineId: string, depth: number) => Promise<StoredPlyEval[] | null>;
  /** In-memory rooms only: a preview must not hydrate a room or reserve an engine. */
  room?: (roomId: string) => Promise<TenantManagedRoom | null>;
};

const liveStore: TenantGameCardStore = {
  summary: (roomId) =>
    persistence.isInitialized() ? persistence.getGameSummary(roomId) : Promise.resolve(null),
  events: (roomId) =>
    persistence.isInitialized() ? persistence.loadRoomEvents(roomId) : Promise.resolve(null),
  analysis: (roomId, engineId, depth) => persistence.getGameAnalysis(roomId, engineId, depth),
};

// A hidden playtest's public artifacts obey its runtime flag too. Launched
// variants keep their historical cards when room creation is switched off.
function cardEnabled(registration: VariantTenantRegistration): boolean {
  const spec = maybeGameSpecForId(registration.gameSpecId);
  return !!spec && (spec.publicSurface !== 'hidden' || registration.enabled());
}

/** Go is an admin playtest: while its spec is hidden, its card is drawn only
 *  for a caller its own gate admitted (go-http.ts), whatever its flag says.
 *  Every other hidden playtest (Chinese checkers) has a public card once its
 *  flag is on (cardEnabled). */
function adminOnlyCard(registration: VariantTenantRegistration): boolean {
  return (
    registration.gameSpecId === GO_SPEC_ID &&
    maybeGameSpecForId(GO_SPEC_ID)?.publicSurface === 'hidden'
  );
}

async function storedGameReplays(
  registration: VariantTenantRegistration,
  roomId: string,
  store: TenantGameCardStore,
  admitted = false,
): Promise<boolean> {
  return isReplayableGame(roomId, {
    // A replay check, not a list: a hidden playtest's card (Chinese checkers)
    // was already admitted by cardEnabled, so the unlisted-game filter is not
    // what decides it here. Go is the exception: while it is admin only, a
    // caller its gate did not admit keeps the filter, so no card is drawn.
    includeFFQ: admitted || !adminOnlyCard(registration),
    registrationForRoomId: () => registration,
    loadRoomsEvents: async () => {
      const events = await store.events(roomId);
      return new Map(events ? [[roomId, events]] : []);
    },
  });
}

// ── The game behind a URL ──────────────────────────────────────────────────────

export type TenantGameCard = {
  registration: VariantTenantRegistration;
  card: VariantTenantCard;
  game: persistence.GameRecord;
  /** Seat display names in the tenant's colour order (first mover first). */
  players: [string, string];
  /** The variant's site name ("Jieqi"). */
  label: string;
  /** "Pikafish won by resignation" / "Drawn by repetition". */
  outcome: string;
  /** Public final tai totals for a match card; no tile state crosses here. */
  scores: Record<string, number> | null;
  /** Review URL path, the canonical share target. */
  reviewPath: string;
};

/** The finished tenant game a room id names, or null when the id is not a
 *  tenant room, the tenant has no card, or the game is not finished. */
export async function tenantGameCard(
  roomId: string,
  store: TenantGameCardStore = liveStore,
  access: CardAccess = {},
): Promise<TenantGameCard | null> {
  const registration = variantTenantForRoomId(roomId);
  const card = registration?.card;
  // The card's page: the export's game route, else a review page with no export
  // (gomoku while hidden), else the finished room.
  const gameRouteBase = registration?.export?.gameRouteBase ?? registration?.reviewRouteBase;
  if (!registration || !card || !(access.admitted || cardEnabled(registration))) return null;
  if (!gameRouteBase && !registration.finishedGameOpensRoom) return null;
  const label =
    card.layout === 'match' ||
    card.layout === 'gomoku' ||
    card.layout === 'go' ||
    card.layout === 'chinese-checkers'
      ? card.label
      : isPositionOgVariant(card.variant)
        ? positionOgVariantLabel(card.variant)
        : null;
  if (!label) return null;
  const game = await store.summary(roomId);
  if (!game || game.variant !== registration.gameSpecId || game.visibility !== 'public')
    return null;
  // A game whose stored log no longer replays has no card and no page meta
  // (replay-guard.ts): the page keeps its generic meta, the image its default.
  if (!(await storedGameReplays(registration, roomId, store, access.admitted))) return null;
  let scores: Record<string, number> | null = null;
  if (card.layout === 'match') {
    const events = await store.events(roomId);
    scores = events ? card.finalScores(events, roomId) : null;
    if (!scores) return null;
  }
  if (card.layout === 'gomoku' || card.layout === 'go' || card.layout === 'chinese-checkers') {
    const events = await store.events(roomId);
    if (!events || !card.finalPosition(events, roomId)) return null;
  }
  const outcome = outcomeLine(game);
  if (!outcome) return null;
  // Tenant participants are written in tenant.colors order
  // (variant-tenant/events.ts buildTenantGameSummary), so the row order IS the
  // first-mover-first order the card wants, without knowing the colours.
  const named = postgamePlayers(game.participants, {
    whiteName: game.whiteName,
    blackName: game.blackName,
  });
  const players: [string, string] = [named[0]?.name ?? 'Player', named[1]?.name ?? 'Player'];
  return {
    registration,
    card,
    game,
    players,
    label,
    outcome,
    scores,
    reviewPath: `${gameRouteBase ?? '/room'}/${encodeURIComponent(roomId)}`,
  };
}

const TERMINATION_PHRASE: Record<string, string> = {
  checkmate: 'by checkmate',
  resignation: 'by resignation',
  timeout: 'on time',
  'general-captured': 'by capturing the general',
  'king-captured': 'by capturing the king',
  abandonment: 'by abandonment',
  abandoned: 'by abandonment',
  'no-legal-moves': 'on no legal moves',
  stalemate: 'by stalemate',
  repetition: 'by repetition',
  'progress-clock': 'by the no-progress rule',
  'den-entered': 'by entering the den',
  points: 'on points',
  'home-deadline': 'by the starting corner deadline',
};

/** A seat's score for the card: "1" / "0" for a decided game, "½" for a draw,
 *  undefined when the result names no seat. */
export function seatScore(result: string, seat: string): string | undefined {
  if (result === 'draw') return '½';
  const match = /^([a-z]+)-wins$/.exec(result);
  if (!match) return undefined;
  return match[1] === seat ? '1' : '0';
}

/** The result as one clause, naming the winner rather than an ink (a jungle
 *  side is not "Black" on the board). Null for anything that is not a decided
 *  or drawn game, which gets no card. */
export function outcomeLine(game: persistence.GameRecord): string | null {
  const phrase = TERMINATION_PHRASE[game.termination] ?? '';
  const withPhrase = (head: string) => (phrase ? `${head} ${phrase}` : head);
  if (game.result === 'draw') return withPhrase('Drawn');
  const winner = winnerName(game);
  if (!winner) return null;
  return withPhrase(`${winner} won`);
}

function winnerName(game: persistence.GameRecord): string | null {
  const match = /^([a-z]+)-wins$/.exec(game.result);
  if (!match) return null;
  const named = postgamePlayers(game.participants, {
    whiteName: game.whiteName,
    blackName: game.blackName,
  });
  return named.find((player) => player.color === match[1])?.name ?? null;
}

// ── Which ply to draw ─────────────────────────────────────────────────────────

/** The ply whose position the card shows: the position BEFORE the move that
 *  swung the eval the most (a "what happens here?" picture), or the final
 *  position when no analysed swing clears CARD_PLY_MIN_SWING.
 *
 *  Evals are Red-seat POV after `ply` plies, so |Δwin| between consecutive
 *  plies is the mover's loss whichever side moved; parity is not needed.
 *  Unstable plies (parent/child disagreement) are skipped on either side of
 *  the pair rather than trusted. */
export function cardPly(plies: readonly StoredPlyEval[], plyCount: number): number {
  const byPly = new Map<number, StoredPlyEval>();
  for (const entry of plies) {
    if (!entry.unstable && (entry.cp != null || entry.mate != null)) byPly.set(entry.ply, entry);
  }
  let best: { ply: number; swing: number } | null = null;
  for (let ply = 1; ply <= plyCount; ply += 1) {
    const before = byPly.get(ply - 1);
    const after = byPly.get(ply);
    if (!before || !after) continue;
    const swing = Math.abs(winPercent(after.cp, after.mate) - winPercent(before.cp, before.mate));
    if (swing < CARD_PLY_MIN_SWING) continue;
    if (!best || swing > best.swing) best = { ply, swing };
  }
  return best ? best.ply - 1 : plyCount;
}

async function chosenPly(
  entry: TenantGameCard,
  plyCount: number,
  store: TenantGameCardStore,
): Promise<number> {
  if (
    entry.card.layout === 'match' ||
    entry.card.layout === 'gomoku' ||
    entry.card.layout === 'go' ||
    entry.card.layout === 'chinese-checkers'
  )
    return plyCount;
  const { analysis } = entry.card;
  if (!analysis) return plyCount;
  try {
    const stored = await store.analysis(entry.game.roomId, analysis.engineId, analysis.depth);
    return stored ? cardPly(stored, plyCount) : plyCount;
  } catch {
    return plyCount;
  }
}

// ── Page meta ─────────────────────────────────────────────────────────────────

export type TenantGamePageMeta = {
  title: string;
  description: string;
  /** Canonical link path (the review URL, also for a /room/ request). */
  urlPath: string;
  /** Card path + cache-busting version. */
  imagePath: string;
};

const GAME_PAGE_ROUTE = /^(\/[a-z0-9-]+)?\/game\/([^/]+)$/;
const ROOM_PAGE_ROUTE = /^\/room\/([^/]+)$/;
// The optional prefix above also matches routes that are not tenant review
// pages. /embed/game/:id (EMBED_ROUTE_PATTERNS) is a client widget with its
// own noindex shell, and /historical-xiangqi/game/:id is the archive; neither
// is a tenant route base, so treating them as one 404'd every game embed
// from 2026-11-07 to 2026-11-27.
const NON_TENANT_GAME_PREFIXES = new Set(['/embed', '/historical-xiangqi']);

export type TenantGameRoutePage = {
  meta?: Omit<TenantGamePageMeta, 'imagePath'> & { imagePath?: string };
  noindex: true;
  notFound?: true;
};

/** Only the tenant review routes. Live previews are a names-only projection;
 * neither the canonical state nor any move/event is copied into page metadata.
 * /room and the historical archive retain their separate policies. */
export async function tenantGameRoutePage(
  pathname: string,
  store: TenantGameCardStore = liveStore,
): Promise<TenantGameRoutePage | null> {
  const normalized = pathname.replace(/\/+$/, '');
  const match = GAME_PAGE_ROUTE.exec(normalized);
  if (!match?.[1] || NON_TENANT_GAME_PREFIXES.has(match[1])) return null;
  const generic = { noindex: true } as const;
  const missing = { ...generic, notFound: true } as const;
  let roomId: string;
  try {
    roomId = decodeURIComponent(match[2]!);
  } catch {
    return missing;
  }
  if (!/^[a-zA-Z0-9_-]+$/.test(roomId)) return missing;
  const registration = variantTenantForRoomId(roomId);
  if (
    !registration ||
    `${match[1]}/game` !== (registration.export?.gameRouteBase ?? registration.reviewRouteBase)
  )
    return missing;
  const spec = maybeGameSpecForId(registration.gameSpecId);
  // Even an enabled admin playtest has no anonymous preview.
  if (!spec || spec.publicSurface === 'hidden' || registration.admitsConnection?.(null) === false)
    return generic;
  try {
    const game = await store.summary(roomId);
    if (game) {
      if (game.variant !== registration.gameSpecId) return missing;
      if (game.visibility !== 'public') return generic;
      const meta = await tenantGamePageMeta(normalized, { ...store, summary: async () => game });
      return meta ? { ...generic, meta } : generic;
    }
    const room = store.room ? await store.room(roomId) : registration.rooms.get(roomId);
    if (!room) {
      // A paused/unloaded persisted room still exists. Do not hydrate it merely
      // to produce a preview: hydration can write pauses and reserve engines.
      const events = await store.events(roomId);
      return events?.some((event) => event.roomId === roomId) ? generic : missing;
    }
    if (room.id !== roomId || room.projection?.state.status.type !== 'playing') return generic;
    const seats = room.projection.seats ?? {};
    // These are seat names, not revealed piece inks. Require a known pair in
    // first-mover order rather than depending on seat-assignment insertion order.
    const colors = [
      ['red', 'black'],
      ['east', 'west'],
      ['black', 'white'],
    ].find((pair) => pair.every((color) => color in seats));
    if (!colors || Object.keys(seats).length !== 2) return generic;
    const players = colors.map((color) => {
      const clientId = seats[color];
      if (clientId && registration.isEngineClientId?.(clientId)) {
        return liveSeatEngineName(
          clientId,
          room.pveBotId,
          () => registration.engineDisplayName?.(clientId) ?? 'Computer',
        );
      }
      const token = room.seatTokens?.[color];
      return token?.userDisplayName ?? token?.userHandle ?? 'Guest';
    });
    const label = spec.publicName;
    return {
      ...generic,
      meta: {
        title: `${players[0]} vs ${players[1]} · ${label}, live · Mistboard`,
        description: `${players[0]} vs ${players[1]}. Live ${label} game on Mistboard.`,
        urlPath: normalized,
      },
    };
  } catch {
    // An unavailable read must neither advertise state nor claim a real room
    // does not exist. Serve the ordinary noindex shell and allow a retry.
    return generic;
  }
}

/** Meta for a tenant game page, or null when the path is not one, names no
 *  finished tenant game, or pairs a tenant's room id with ANOTHER tenant's
 *  route base (fail closed: no card is better than a mislabelled one). */
export async function tenantGamePageMeta(
  pathname: string,
  store: TenantGameCardStore = liveStore,
): Promise<TenantGamePageMeta | null> {
  const gameMatch = GAME_PAGE_ROUTE.exec(pathname);
  if (gameMatch?.[1] && NON_TENANT_GAME_PREFIXES.has(gameMatch[1])) return null;
  const roomMatch = gameMatch ? null : ROOM_PAGE_ROUTE.exec(pathname);
  const encodedId = gameMatch?.[2] ?? roomMatch?.[1];
  if (!encodedId) return null;
  let roomId: string;
  try {
    roomId = decodeURIComponent(encodedId);
  } catch {
    return null;
  }
  const entry = await tenantGameCard(roomId, store);
  if (!entry) return null;
  if (
    gameMatch &&
    `${gameMatch[1] ?? ''}/game` !==
      (entry.registration.export?.gameRouteBase ?? entry.registration.reviewRouteBase)
  ) {
    return null;
  }
  const { scores } = entry;
  return {
    title: `${entry.players[0]} vs ${entry.players[1]} · ${entry.label} | Mistboard`,
    description: scores
      ? `${entry.outcome}. ${entry.game.participants.map((participant, index) => `${entry.players[index]}: ${scores[participant.color]} tai`).join(', ')}. Replay this ${entry.label} match on Mistboard.`
      : `${entry.outcome} after ${plural(moveCount(entry.game.plyCount), 'move')}. Replay this ${entry.label} game move by move on Mistboard.`,
    urlPath: entry.reviewPath,
    imagePath: `/og/game/${encodeURIComponent(roomId)}.png?v=${TENANT_GAME_OG_IMAGE_VERSION}`,
  };
}

function moveCount(plyCount: number): number {
  return Math.max(1, Math.ceil(plyCount / 2));
}

// ── The image ─────────────────────────────────────────────────────────────────

/** /og/game/:id.png for any room: a tenant room with a card draws here, every
 *  other id (chess rooms, tenants without a card) keeps the fog chess path.
 *  `staticDir` is the web build the piece art is read from. */
export async function serveAnyGameOgImage(
  roomId: string,
  response: ServerResponse,
  staticDir?: string,
): Promise<void> {
  if (variantTenantForRoomId(roomId)?.card) {
    await serveTenantGameOgImage(roomId, response, liveStore, staticDir);
    return;
  }
  await serveGameOgImage(roomId, response);
}

export async function serveTenantGameOgImage(
  roomId: string,
  response: ServerResponse,
  store: TenantGameCardStore = liveStore,
  staticDir?: string,
  access: CardRequest = {},
): Promise<void> {
  const registration = variantTenantForRoomId(roomId);
  // Only a card with words of its own has a version per language.
  const lang = registration?.card?.layout === 'go' ? (access.lang ?? 'en') : 'en';
  // Go is enabled wherever its admins play it, so while it is hidden its
  // spec, not its flag, decides whether a card is public; any other hidden
  // playtest's card is public once its flag is on.
  const publicCard = !!registration && cardEnabled(registration) && !adminOnlyCard(registration);
  // Check BEFORE the PNG cache: a warmed card must disappear with the flag,
  // and one an admitted caller warmed is never a guest's cache hit.
  if (!registration || !(access.admitted || publicCard)) {
    redirectToDefault(response);
    return;
  }
  // A card drawn for an admitted caller of a hidden variant must not reach a
  // CDN or browser cache a guest is later served from.
  const caching = publicCard ? undefined : 'private, no-store';
  const key = `tenant-game:v${TENANT_GAME_OG_IMAGE_VERSION}:${roomId}:${lang}`;
  const cached = cache.get(key);
  if (cached) {
    writePng(response, cached, 'HIT', caching);
    return;
  }
  const entry = await tenantGameCard(roomId, store, access);
  if (!entry) {
    redirectToDefault(response);
    return;
  }
  const art = staticDir ? await loadCardArt(staticDir) : new Map();
  const svg = await renderTenantGameCard(entry, store, art, lang);
  const png = await svgToPng(svg);
  cache.set(key, png);
  writePng(response, png, 'MISS', caching);
}

/** The card SVG: the chosen position at full height, the pairing and the
 *  variant beside it (og-card-board.ts). Falls back one ply at a time when a
 *  position will not render (a final position the parser refuses, say a
 *  captured general), and to a board-less card when none does, so a shared
 *  link always resolves to some image. */
export async function renderTenantGameCard(
  entry: TenantGameCard,
  store: TenantGameCardStore = liveStore,
  art: CardArt = new Map(),
  lang: CardLang = 'en',
): Promise<string> {
  if (entry.card.layout === 'match') return matchCard(entry);
  const events = await store.events(entry.game.roomId);
  if (entry.card.layout === 'gomoku' || entry.card.layout === 'go') {
    const { card } = entry;
    const player = (color: 'black' | 'white', totals?: { black: string; white: string } | null) => {
      const index = entry.game.participants.findIndex((participant) => participant.color === color);
      return {
        name: entry.players[index] ?? 'Player',
        ink: color,
        // A scored Go game shows each side's total in the card's language
        // (points, or 子 in zh), as its result line counts; any other ending
        // keeps the 1 and 0.
        score: totals ? totals[color] : seatScore(entry.game.result, color),
      };
    };
    if (card.layout === 'go') {
      const position = events ? card.finalPosition(events, entry.game.roomId, lang) : null;
      if (!position) return pairingOnlyCard(entry);
      return renderBoardCard({ kind: 'go', position }, art, {
        players: {
          top: player('black', position.totalLabels),
          bottom: player('white', position.totalLabels),
          variant: lang === 'en' ? entry.label : card.labels[lang],
          ...(position.result ? { result: position.result } : {}),
        },
      });
    }
    const players = { top: player('black'), bottom: player('white'), variant: entry.label };
    const position = events ? card.finalPosition(events, entry.game.roomId) : null;
    if (!position) return pairingOnlyCard(entry);
    return renderBoardCard({ kind: 'gomoku', position }, art, { players });
  }
  if (entry.card.layout === 'chinese-checkers') {
    const position = events ? entry.card.finalPosition(events, entry.game.roomId) : null;
    if (!position) return pairingOnlyCard(entry);
    // Blue's home is at the top of the board as drawn, Red's at the bottom.
    const player = (color: 'red' | 'blue') => {
      const index = entry.game.participants.findIndex((participant) => participant.color === color);
      return {
        name: entry.players[index] ?? 'Player',
        ink: color,
        score: seatScore(entry.game.result, color),
      };
    };
    return renderBoardCard({ kind: 'chinese-checkers', position }, art, {
      players: { top: player('blue'), bottom: player('red'), variant: entry.label },
    });
  }
  const plyCount = entry.game.plyCount;
  if (events) {
    // Seats sit level with their back rank: black ink at the top of the board
    // as drawn, red at the bottom. The flip variants bind ink on the first
    // flip, so the card asks the finished state which ink each seat played.
    const inks = entry.card.seatInks(events, entry.game.roomId) ?? {};
    const seated = entry.game.participants.map((participant, index) => ({
      name: entry.players[index] ?? 'Player',
      ink: inks[participant.color] ?? (participant.color === 'black' ? 'black' : 'red'),
      score: seatScore(entry.game.result, participant.color),
    }));
    const black = seated.find((seat) => seat.ink === 'black') ?? seated[1];
    const red = seated.find((seat) => seat.ink === 'red') ?? seated[0];
    const caption = {
      players: {
        top: black ?? { name: 'Player', ink: 'black' as const },
        bottom: red ?? { name: 'Player', ink: 'red' as const },
        variant: entry.label,
      },
    };
    const wanted = await chosenPly(entry, plyCount, store);
    const candidates = [wanted, plyCount, plyCount - 1].filter(
      (ply, index, all) => ply >= 0 && all.indexOf(ply) === index,
    );
    for (const ply of candidates) {
      const fen = entry.card.fenAtPly(events, entry.game.roomId, ply);
      const resolved = fen ? resolvePositionOg(entry.card.variant, fen) : null;
      if (!resolved) continue;
      return renderBoardCard(resolved.board, art, caption);
    }
  }
  return pairingOnlyCard(entry);
}

/** A match scoreboard, entirely inside the shared 1200 x 630 card frame.
 * No board, tile art, filters or oversized layers are needed for public tai. */
function matchCard(entry: TenantGameCard): string {
  const text = (
    x: number,
    y: number,
    size: number,
    fill: string,
    value: string,
    anchor = 'start',
  ) =>
    `<text x="${x}" y="${y}" text-anchor="${anchor}" fill="${fill}" font-family="${OG_FONT}" font-size="${size}" font-weight="700">${escapeXml(value)}</text>`;
  // Limit wide (including CJK) names and outcome lines before rendering, so
  // user text cannot extend a layer beyond the card or collide with a score.
  const fit = (value: string, size: number, width: number) => {
    let used = 0;
    let result = '';
    for (const ch of value) {
      used += size; // A full em per character also bounds wide Latin names.
      if (used > width - size) return `${result}…`;
      result += ch;
    }
    return result;
  };
  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${OG_WIDTH}" height="${OG_HEIGHT}" viewBox="0 0 ${OG_WIDTH} ${OG_HEIGHT}">`,
    `<rect width="${OG_WIDTH}" height="${OG_HEIGHT}" fill="#0f1115"/>`,
    text(72, 100, 44, '#c9cfc3', fit(entry.label, 44, OG_WIDTH - 144)),
    text(72, 160, 24, '#9ca3af', 'Final tai totals'),
  ];
  for (const [index, participant] of entry.game.participants.slice(0, 2).entries()) {
    const y = 270 + index * 110;
    const winner = seatScore(entry.game.result, participant.color) === '1';
    const fill = winner ? '#d6dfb8' : '#f3f4f6';
    parts.push(
      text(72, y, 40, fill, fit(entry.players[index] ?? 'Player', 40, 760)),
      text(OG_WIDTH - 72, y, 52, fill, `${entry.scores?.[participant.color] ?? 0} tai`, 'end'),
    );
  }
  parts.push(
    text(72, 480, 32, '#c9cfc3', fit(entry.outcome, 32, OG_WIDTH - 144)),
    text(72, 566, 26, '#9ca3af', 'mistboard.com'),
    '</svg>',
  );
  return parts.join('');
}

/** No renderable position: the pairing carries the card. */
function pairingOnlyCard(entry: TenantGameCard): string {
  const line = (y: number, size: number, fill: string, text: string) =>
    `<text x="${OG_WIDTH / 2}" y="${y}" text-anchor="middle" fill="${fill}" font-family="${OG_FONT}" font-size="${size}" font-weight="700">${escapeXml(text)}</text>`;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${OG_WIDTH}" height="${OG_HEIGHT}" viewBox="0 0 ${OG_WIDTH} ${OG_HEIGHT}">`,
    `<rect width="${OG_WIDTH}" height="${OG_HEIGHT}" fill="#0f1115"/>`,
    line(290, 56, '#f3f4f6', `${truncate(entry.players[0])} vs ${truncate(entry.players[1])}`),
    line(350, 30, '#c9cfc3', entry.label),
    line(560, 22, '#9ca3af', 'mistboard.com'),
    `</svg>`,
  ].join('');
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

function truncate(name: string): string {
  return name.length > 24 ? `${name.slice(0, 23)}…` : name;
}
