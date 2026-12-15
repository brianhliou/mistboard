import type { IncomingMessage, ServerResponse } from 'node:http';
import { GAMES_SEARCH_DEFAULT_MIN_PLIES, type GameSpecId, XIANGQI_SPEC_ID } from '@mistboard/game';
import { clientIpForRateLimit, createAuthRateLimiter } from './../auth-rate-limit.js';
import { crosstableReviewUrl } from './../crosstable.js';
import { flipFirstColorForRoom, isFlipInkVariant } from './../flip-first-color.js';
import { PGN_CONTENT_TYPE } from './../game-export-shared.js';
import { buildHistoricalXiangqiPgn } from './../historical-xiangqi-export.js';
import * as persistence from './../persistence.js';
import { isOnlinePlatformEvent } from './../puzzle-setup-move.js';
import { listWatchChannels } from './../watch-channels.js';
import { type HttpApiContext, requireMethod, requirePersistence, writeJson } from './lib.js';

// The search's filters: the archive's own, plus the variant picker. `variant`
// is always a launched spec id by the time it gets here (parse rejects the rest).
export type GameSearchFilters = persistence.HistoricalXiangqiGameQueryFilters & {
  variant?: GameSpecId;
  // Only 'correspondence' so far: the games played here at days per move, which
  // the correspondence page's "All your correspondence games" link asks for.
  speed?: GameSearchSpeed;
};

export const GAME_SEARCH_SPEEDS = ['correspondence'] as const;
export type GameSearchSpeed = (typeof GAME_SEARCH_SPEEDS)[number];

type ParseResult = { ok: true; filters: GameSearchFilters } | { ok: false; error: string };

const RESULTS = new Set<persistence.HistoricalXiangqiResult>(['1-0', '0-1', '1/2-1/2', '*']);
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

// `source` names one lane, or (any other value) one archive source by slug.
// 'archive' is every archive source; 'engine-match' is the off-site engine
// matches imported as games (engine-match-import.ts); 'engine-game' is the
// games the site's own bots play each other on a schedule (#488,
// bot-vs-bot-scheduler.ts).
export const ENGINE_MATCH_SOURCE = 'engine-match';
export const ENGINE_GAME_SOURCE = 'engine-game';
// The games played here, narrowed by opponent (#533): people against people
// ('pvp') or a person against a bot ('pve'). 'mistboard' is both.
export const PLAYED_PVP_SOURCE = 'mistboard-pvp';
export const PLAYED_PVE_SOURCE = 'mistboard-pve';
const PLAYED_SOURCES = new Set(['mistboard', PLAYED_PVP_SOURCE, PLAYED_PVE_SOURCE]);
const RESERVED_SOURCES = new Set([
  ...PLAYED_SOURCES,
  'broadcast',
  'archive',
  ENGINE_MATCH_SOURCE,
  ENGINE_GAME_SOURCE,
]);

export type SearchVariant = { id: GameSpecId; storedVariants: readonly string[] };

// The variants the search offers: exactly the launched variant channels of
// /watch (a registered tenant with a watch surface whose launch flag is on,
// plus Fog Chess), in the canonical shelf order. Derived, so a variant joins
// the picker the day it launches and a hidden one (mahjong) never does. The
// channel's stored variant strings are what games.variant holds for it.
export function searchableVariants(): SearchVariant[] {
  return listWatchChannels()
    .filter((channel) => channel.gameSpecIds.length === 1)
    .map((channel) => ({ id: channel.gameSpecIds[0]!, storedVariants: channel.legacyVariants }));
}

// `tags` is the source's own row, stored verbatim so an import stays lossless and
// re-derivable. Serving it verbatim is a different decision, and the wrong one:
// ElephantChess rows carry `redPlayerId`/`blackPlayerId` (pseudonymous keys that
// are stable within a dump, so publishing them hands out a join key linking one
// player's games) plus `sourceFile`, their internal CSV name. None of that is
// ours to publish and none of it is read by anything.
//
// Allowlist, not denylist: a new source's tags arrive unreviewed, so the default
// has to be "not served". These seven are exactly what the archive page renders
// (see historicalProvenance in historical-xiangqi-postgame.ts). The stored row is
// untouched — this redacts the response, not the import.
const PUBLIC_TAG_KEYS = [
  'timeControl',
  'timeControlCategory',
  'ratingMode',
  'redEloBefore',
  'redEloAfter',
  'blackEloBefore',
  'blackEloAfter',
] as const;

export function publicTags(tags: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of PUBLIC_TAG_KEYS) {
    if (tags[key] !== undefined && tags[key] !== null) out[key] = tags[key];
  }
  return out;
}

type UnifiedXiangqiSearchItem = {
  id: string;
  kind: 'mistboard' | 'engine-match' | 'engine-game' | 'historical' | 'broadcast';
  // The game spec the row is a game of; the archive and broadcasts are xiangqi.
  variant: string;
  reviewUrl: string;
  sourceSlug: string;
  sourceName: string;
  sourceGameId: string | null;
  sourceUrl: string | null;
  eventName: string | null;
  eventNameEn: string | null;
  site: string | null;
  round: string | null;
  roundNameEn: string | null;
  board: string | null;
  playedOn: string | null;
  sortAt: string | null;
  redNameRaw: string | null;
  redNameEn: string | null;
  blackNameRaw: string | null;
  blackNameEn: string | null;
  result: persistence.HistoricalXiangqiResult;
  plyCount: number;
  moveFormat: string;
  // Flip variants only (banqi, jungle-flip): the ink the first seat bound on the
  // opening flip, so the result chip can name the winner's colour.
  firstColor?: 'red' | 'black' | null;
};

type UnifiedXiangqiSearchChunk = {
  games: UnifiedXiangqiSearchItem[];
  total: number;
};

// One budget per address across the search, a game and its download. A person
// paging results and opening games stays far below it; a loop walking the
// archive game by game gets a 429 after the first minute's share.
export const HISTORICAL_GAMES_LIMIT = 60;
const HISTORICAL_GAMES_WINDOW_MS = 60_000;
let historicalGamesLimiter = createAuthRateLimiter(
  HISTORICAL_GAMES_LIMIT,
  HISTORICAL_GAMES_WINDOW_MS,
);

/** Tests only: start every case with an empty bucket. */
export function resetHistoricalGamesLimiterForTests(): void {
  historicalGamesLimiter = createAuthRateLimiter(
    HISTORICAL_GAMES_LIMIT,
    HISTORICAL_GAMES_WINDOW_MS,
  );
}

function rateLimited(request: IncomingMessage, response: ServerResponse): boolean {
  if (historicalGamesLimiter.check(clientIpForRateLimit(request))) return false;
  writeJson(response, 429, { error: 'rate_limited' });
  return true;
}

export async function tryHandle(
  _ctx: HttpApiContext,
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
  parsedUrl: URL,
): Promise<boolean> {
  const exportMatch = pathname.match(/^\/api\/historical-xiangqi\/games\/([^/]+)\/export\.pgn$/);
  if (exportMatch) {
    if (!requireMethod(request, response, 'GET')) return true;
    if (rateLimited(request, response)) return true;
    if (!requirePersistence(response)) return true;
    const game = await persistence.getHistoricalXiangqiGame(decodeURIComponent(exportMatch[1]!));
    // Same by-id gate as the detail route below: unlisted games are linked and
    // serve, only 'private' stays hidden.
    if (!game || game.visibility === 'private') {
      writeJson(response, 404, { error: 'not_found' });
      return true;
    }
    // A download republishes the source's game verbatim, so, like the opening
    // explorer's aggregates (listAggregatableXiangqiGames), it waits on the
    // source being license-cleared. Fail-closed: an unknown source is not cleared.
    const source = await persistence.getHistoricalXiangqiSource(game.sourceId);
    if (source?.licenseStatus !== 'cleared') {
      writeJson(response, 403, { error: 'source_not_cleared' });
      return true;
    }
    response.writeHead(200, {
      'content-type': PGN_CONTENT_TYPE,
      'content-disposition': `inline; filename="mistboard-historical-${game.id}.pgn"`,
    });
    response.end(buildHistoricalXiangqiPgn(game, source));
    return true;
  }

  const detailMatch = pathname.match(/^\/api\/historical-xiangqi\/games\/([^/]+)$/);
  if (detailMatch) {
    if (!requireMethod(request, response, 'GET')) return true;
    if (rateLimited(request, response)) return true;
    if (!requirePersistence(response)) return true;
    const game = await persistence.getHistoricalXiangqiGame(decodeURIComponent(detailMatch[1]!));
    // Direct-id access serves unlisted games too: an unlisted corpus is absent
    // from the browsable list (the search route below still gates on public) but
    // its individual games ARE linked — the opening explorer's "Top games" point
    // straight here. Only 'private' stays hidden by id.
    if (!game || game.visibility === 'private') {
      writeJson(response, 404, { error: 'not_found' });
      return true;
    }
    // `pgnExport` tells the review page whether the PGN download above would
    // answer 200, so it renders the link only for license-cleared sources
    // instead of offering one that 403s.
    const source = await persistence.getHistoricalXiangqiSource(game.sourceId);
    writeJson(response, 200, {
      game: {
        ...game,
        tags: publicTags(game.tags),
        pgnExport: source?.licenseStatus === 'cleared',
        // An online platform game: its event is the platform and its players
        // are pseudonyms, so the page keeps both to the Game info tab.
        onlinePlatform: isOnlinePlatformEvent(game.eventName),
      },
    });
    return true;
  }

  if (pathname !== '/api/historical-xiangqi/games') return false;
  if (!requireMethod(request, response, 'GET')) return true;
  if (rateLimited(request, response)) return true;
  if (!requirePersistence(response)) return true;

  const launched = searchableVariants();
  const parsed = parseHistoricalXiangqiGameQuery(
    parsedUrl.searchParams,
    launched.map((variant) => variant.id),
  );
  if (!parsed.ok) {
    writeJson(response, 400, { error: parsed.error });
    return true;
  }

  const page = await queryUnifiedXiangqiGames(parsed.filters, launched);
  writeJson(response, 200, {
    games: page.games,
    total: page.total,
    offset: parsed.filters.offset ?? 0,
    limit: parsed.filters.limit ?? 50,
    // The picker's options, so the page offers exactly what this server accepts.
    variants: launched.map((variant) => variant.id),
    // The floor the games played here were read with when the search set no
    // `plyMin`, or null when it set one, so the page can say what is hidden.
    playedPlyFloor: playedPlyFloor(parsed.filters),
  });
  return true;
}

// Every lane is sorted on its own, so placing page N of the merge needs each
// lane's first (offset + limit) rows, not just its first page. Lanes are read in
// LANE_PAGE chunks (the persistence queries cap a single read at 200), and the
// window bounds how deep that walk may go: past it a page is empty, never wrong.
const LANE_PAGE = 200;
export const SEARCH_WINDOW = 5000;

type LaneReader = (offset: number, limit: number) => Promise<UnifiedXiangqiSearchChunk>;

async function readLaneHead(read: LaneReader, need: number): Promise<UnifiedXiangqiSearchChunk> {
  const games: UnifiedXiangqiSearchItem[] = [];
  let total = 0;
  for (let offset = 0; offset < need; offset += LANE_PAGE) {
    const want = Math.min(LANE_PAGE, need - offset);
    const chunk = await read(offset, want);
    total = chunk.total;
    games.push(...chunk.games);
    if (chunk.games.length < want) break;
  }
  return { games, total };
}

export async function pageAcrossLanes(
  lanes: LaneReader[],
  offset: number,
  limit: number,
  sort: persistence.HistoricalXiangqiGameQueryFilters['sort'],
): Promise<UnifiedXiangqiSearchChunk> {
  const need = Math.min(SEARCH_WINDOW, offset + limit);
  const chunks = await Promise.all(lanes.map((read) => readLaneHead(read, need)));
  const games = chunks
    .flatMap((chunk) => chunk.games)
    .sort((a, b) => compareSearchItems(a, b, sort))
    .slice(offset, Math.min(need, offset + limit));
  return { games, total: chunks.reduce((sum, chunk) => sum + chunk.total, 0) };
}

export type SearchLane = 'played' | 'engine-match' | 'engine-game' | 'broadcast' | 'archive';

// Which lanes a search reads. Pure, so the lane rules are testable without a
// database.
//
// - Games played here: every launched variant, or the one picked.
// - Engine matches: never in the unfiltered feed (one 400-game import would
//   bury everything played here). They join when asked for by source, or when
//   the search names an event or a player, which is how a match is found.
// - Engine games (the bots' scheduled games): the same rule, for the same
//   reason: several a day, every day, would crowd out the games people play.
//   They have no event, so only a source or a player name brings them in.
// - Broadcasts and the archive are xiangqi by nature: they drop out the moment
//   the picked variant is anything else.
export function searchLanes(filters: GameSearchFilters): SearchLane[] {
  const source = filters.sourceSlug;
  // A speed is a property of games played here: correspondence games are all
  // in the played lane, and no import, engine game or broadcast has one.
  if (filters.speed) return !source || PLAYED_SOURCES.has(source) ? ['played'] : [];
  const xiangqiOnly = !filters.variant || filters.variant === XIANGQI_SPEC_ID;
  const lanes: SearchLane[] = [];
  if (!source || PLAYED_SOURCES.has(source)) lanes.push('played');
  if (source === ENGINE_MATCH_SOURCE || (!source && (filters.event || filters.player))) {
    lanes.push('engine-match');
  }
  if (source === ENGINE_GAME_SOURCE || (!source && filters.player)) lanes.push('engine-game');
  if (xiangqiOnly && (!source || source === 'broadcast')) lanes.push('broadcast');
  if (xiangqiOnly && (!source || source === 'archive' || !RESERVED_SOURCES.has(source))) {
    lanes.push('archive');
  }
  return lanes;
}

async function queryUnifiedXiangqiGames(
  filters: GameSearchFilters,
  launched: readonly SearchVariant[],
) {
  const limit = Math.max(1, Math.min(filters.limit ?? 50, 200));
  const offset = Math.max(0, filters.offset ?? 0);
  // Fail-closed: the stored strings come only from the launched list, so a
  // variant outside it can match nothing rather than everything.
  const storedVariants = launched
    .filter((variant) => !filters.variant || variant.id === filters.variant)
    .flatMap((variant) => [...variant.storedVariants]);
  // Exhaustive over SearchLane: a new lane does not compile until it has a reader.
  const readers: Record<SearchLane, LaneReader> = {
    played: (at, count) => queryPlayedGames(filters, storedVariants, 'played', at, count),
    'engine-match': (at, count) =>
      queryPlayedGames(filters, storedVariants, 'engine-match', at, count),
    'engine-game': (at, count) =>
      queryPlayedGames(filters, storedVariants, 'engine-game', at, count),
    broadcast: (at, count) => queryBroadcastXiangqiGames(filters, at, count),
    archive: (at, count) => queryHistoricalXiangqiGames(filters, at, count),
  };
  const lanes = searchLanes(filters).map((lane) => readers[lane]);
  const page = await pageAcrossLanes(lanes, offset, limit, filters.sort);
  // Per-row extras, read for the one page actually served rather than for every
  // row the lane walk touched.
  await Promise.all([attachFirstColors(page.games), attachOriginEvents(page.games)]);
  return page;
}

async function attachFirstColors(games: UnifiedXiangqiSearchItem[]): Promise<void> {
  await Promise.all(
    games
      .filter((game) => game.kind !== 'historical' && game.kind !== 'broadcast')
      .filter((game) => isFlipInkVariant(game.variant))
      .map(async (game) => {
        game.firstColor = await flipFirstColorForRoom(game.id, game.variant);
      }),
  );
}

async function attachOriginEvents(games: UnifiedXiangqiSearchItem[]): Promise<void> {
  const imported = games.filter((game) => game.kind === 'engine-match');
  if (imported.length === 0) return;
  const events = await persistence.listImportedGameOriginEvents(imported.map((game) => game.id));
  for (const game of imported) {
    const event = events.get(game.id);
    if (event) game.eventName = event;
  }
}

async function queryHistoricalXiangqiGames(
  filters: GameSearchFilters,
  offset: number,
  limit: number,
): Promise<UnifiedXiangqiSearchChunk> {
  const { variant: _variant, sourceSlug, ...archiveFilters } = filters;
  const page = await persistence.queryHistoricalXiangqiGames({
    ...archiveFilters,
    // 'archive' is every archive source; any other non-lane value is one slug.
    ...(sourceSlug && !RESERVED_SOURCES.has(sourceSlug) ? { sourceSlug } : {}),
    visibility: 'public',
    offset,
    limit,
  });
  return {
    games: page.games.map((game) => ({
      id: game.id,
      kind: 'historical',
      variant: XIANGQI_SPEC_ID,
      reviewUrl: `/historical-xiangqi/game/${encodeURIComponent(game.id)}`,
      sourceSlug: game.sourceSlug,
      sourceName: game.sourceName,
      sourceGameId: game.sourceGameId ?? null,
      sourceUrl: game.sourceUrl ?? null,
      eventName: game.eventName ?? null,
      eventNameEn: null,
      site: game.site ?? null,
      round: game.round ?? null,
      roundNameEn: null,
      board: game.board ?? null,
      playedOn: game.playedOn ?? null,
      sortAt: game.playedOn ?? null,
      redNameRaw: game.redNameRaw ?? null,
      redNameEn: null,
      blackNameRaw: game.blackNameRaw ?? null,
      blackNameEn: null,
      result: game.result,
      plyCount: game.plyCount,
      moveFormat: game.moveFormat,
    })),
    total: page.total,
  };
}

// Modes the public games database lists. Engine-vs-engine rows are lab output —
// a calibration run between two of our own bots, not a game anyone played — and
// they outnumber everything else, so leaving them in buries the real games under
// Pikafish-vs-Fairy-Stockfish self-play. They stay reachable by id and in the
// admin browser; they are just not what "browse xiangqi games" means. The public
// ones (the scheduler's, #488) have their own lane, 'engine-game', off by default.
const PUBLIC_GAME_MODES: persistence.GameMode[] = ['pvp', 'pve'];

type StoredGameLane = 'played' | 'engine-match' | 'engine-game';

// What each lane over `games` reads. Imported rows need a room-created origin
// (older imported corpora have none and are never listed); EvE rows must be the
// scheduler's (public since #488; lab bake-off imports are public 'eve' rows
// too, and stay out).
function laneModeFilters(
  lane: StoredGameLane,
  source: string | undefined,
): Partial<persistence.GameQueryFilters> {
  if (lane === 'played') return { modes: playedLaneModes(source) };
  if (lane === 'engine-match') return { modes: ['imported'], importedOrigin: true };
  return { modes: ['eve'], scheduledEngine: true };
}

/** The modes the played-here lane reads for a source: one side of it when the
 *  search picked an opponent (#533), else both. */
export function playedLaneModes(source: string | undefined): persistence.GameMode[] {
  if (source === PLAYED_PVP_SOURCE) return ['pvp'];
  if (source === PLAYED_PVE_SOURCE) return ['pve'];
  return PUBLIC_GAME_MODES;
}

const LANE_SOURCE: Record<
  StoredGameLane,
  { kind: UnifiedXiangqiSearchItem['kind']; name: string }
> = {
  played: { kind: 'mistboard', name: 'Mistboard' },
  'engine-match': { kind: 'engine-match', name: 'Engine match' },
  'engine-game': { kind: 'engine-game', name: 'Engine game' },
};

// Games stored in `games`: played here (pvp/pve), an off-site engine match
// imported as games, or the bots' scheduled engine games. Public rows only, in
// the launched variants only.
async function queryPlayedGames(
  filters: GameSearchFilters,
  storedVariants: readonly string[],
  lane: StoredGameLane,
  offset: number,
  limit: number,
): Promise<UnifiedXiangqiSearchChunk> {
  const results = mistboardResults(filters.result);
  if (filters.result && results.length === 0) return { games: [], total: 0 };
  // Every filter goes to SQL. Post-filtering the fetched page (the old shape)
  // both under-reports — rows matching the filter past the limit never load —
  // and makes an honest total impossible, since the count would describe the
  // unfiltered slice.
  const page = await persistence.queryGames({
    variants: storedVariants,
    ...(filters.sort ? { sort: filters.sort } : {}),
    ...laneModeFilters(lane, filters.sourceSlug),
    visibility: 'public',
    ...(results.length > 0 ? { results } : {}),
    ...(filters.player ? { player: filters.player } : {}),
    ...(filters.event ? { event: filters.event } : {}),
    ...(filters.speed === 'correspondence' ? { correspondence: true } : {}),
    ...playedPlyMin(filters, lane),
    ...(typeof filters.plyMax === 'number' ? { plyMax: filters.plyMax } : {}),
    ...(filters.playedFrom ? { endedFrom: new Date(`${filters.playedFrom}T00:00:00.000Z`) } : {}),
    ...(filters.playedTo ? { endedTo: new Date(`${filters.playedTo}T00:00:00.000Z`) } : {}),
    offset,
    limit,
  });
  const games: UnifiedXiangqiSearchItem[] = [];
  for (const game of page.games) {
    // Every launched variant routes (searchableVariants.test pins it); a row
    // that somehow does not is dropped rather than linked to a guessed page.
    const reviewUrl = crosstableReviewUrl(game.roomId, game.variant);
    if (!reviewUrl) continue;
    games.push(playedGameItem(game, lane, reviewUrl));
  }
  return { games, total: page.total };
}

/** The default floor this search applied, or null: it set its own `plyMin`, or
 *  it does not read the games played here at all (a broadcast-only search). */
export function playedPlyFloor(filters: GameSearchFilters): number | null {
  if (typeof filters.plyMin === 'number') return null;
  return searchLanes(filters).includes('played') ? GAMES_SEARCH_DEFAULT_MIN_PLIES : null;
}

// The minimum length a played-games lane reads: the search's own `plyMin` when
// it set one (0 included), else the default floor for games played here, which
// hides openings abandoned at ply 2 (GAMES_SEARCH_DEFAULT_MIN_PLIES). Engine
// matches are imported real games and keep no floor, as broadcasts and the
// archive do; so do engine games, where no one abandons an opening.
export function playedPlyMin(
  filters: Pick<GameSearchFilters, 'plyMin'>,
  lane: StoredGameLane,
): { plyMin?: number } {
  if (typeof filters.plyMin === 'number') return { plyMin: filters.plyMin };
  return lane === 'played' ? { plyMin: GAMES_SEARCH_DEFAULT_MIN_PLIES } : {};
}

function playedGameItem(
  game: persistence.RecentEveGameRecord,
  lane: StoredGameLane,
  reviewUrl: string,
): UnifiedXiangqiSearchItem {
  const source = LANE_SOURCE[lane];
  return {
    id: game.roomId,
    kind: source.kind,
    variant: game.variant,
    reviewUrl,
    sourceSlug: source.kind,
    sourceName: source.name,
    sourceGameId: game.roomId,
    sourceUrl: null,
    eventName: game.corpusId,
    eventNameEn: null,
    site: null,
    round: null,
    roundNameEn: null,
    board: null,
    playedOn: game.endedAt.toISOString().slice(0, 10),
    sortAt: game.endedAt.toISOString(),
    redNameRaw: seatName(game, 'white'),
    redNameEn: null,
    blackNameRaw: seatName(game, 'black'),
    blackNameEn: null,
    result: playedGameResult(game.result),
    plyCount: game.plyCount,
    moveFormat: 'mistboard',
  };
}

// games.white_name / black_name are only populated for the lab rows; a live PvP
// or PvE game keeps its seat names on game_participants, which is why the
// listing used to render real games as a nameless pair.
//
// The two stores disagree on what the first seat is called. The games row calls
// it white (the generic chess-family column), while game_participants records
// the seat in the VARIANT's own vocabulary: a xiangqi game stores 'red', not
// 'white'. Matching only 'white' silently drops every red seat, so accept both
// spellings of the same seat. GameParticipantColor is `Color | XiangqiColor` for
// exactly this reason. Chinese checkers seats red against blue and Xiangqi
// Mahjong east against west, so those are the same two seats again.
const SEAT_COLORS = {
  white: ['white', 'red', 'east'],
  black: ['black', 'blue', 'west'],
} as const satisfies Record<string, readonly persistence.GameParticipantColor[]>;

export function seatName(
  game: Pick<persistence.RecentEveGameRecord, 'whiteName' | 'blackName' | 'participants'>,
  seat: 'white' | 'black',
): string | null {
  const stored = seat === 'white' ? game.whiteName : game.blackName;
  if (stored) return stored;
  const accepted: readonly string[] = SEAT_COLORS[seat];
  const participant = game.participants.find((entry) => accepted.includes(entry.color));
  return participant?.displayName ?? null;
}

async function queryBroadcastXiangqiGames(
  filters: GameSearchFilters,
  offset: number,
  limit: number,
): Promise<UnifiedXiangqiSearchChunk> {
  if (filters.result === '*') return { games: [], total: 0 };
  const page = await persistence.queryCompletedXiangqiBroadcastBoards({
    ...(filters.sort ? { sort: filters.sort } : {}),
    player: filters.player,
    event: filters.event,
    result: filters.result,
    playedFrom: filters.playedFrom,
    playedTo: filters.playedTo,
    plyMin: filters.plyMin,
    plyMax: filters.plyMax,
    // Boards relayed from dpxq.com open from their event and round pages but
    // are not listed in the search.
    excludeDpxq: true,
    offset,
    limit,
  });
  const games: UnifiedXiangqiSearchItem[] = page.boards.map((board) => ({
    id: board.id,
    kind: 'broadcast',
    variant: XIANGQI_SPEC_ID,
    reviewUrl: `/broadcast/xiangqi/board/${encodeURIComponent(board.id)}`,
    sourceSlug: 'broadcast',
    sourceName: 'Broadcast',
    sourceGameId: board.sourceBoardId,
    sourceUrl: board.sourceUrl,
    eventName: board.tourName,
    eventNameEn: board.tourNameEn,
    site: null,
    round: board.roundName,
    roundNameEn: board.roundNameEn,
    board: String(board.boardNumber),
    playedOn: board.playedOn,
    sortAt: board.playedOn ?? board.updatedAt.toISOString(),
    redNameRaw: board.redName,
    redNameEn: board.redNameEn,
    blackNameRaw: board.blackName,
    blackNameEn: board.blackNameEn,
    result: board.result,
    plyCount: board.plyCount,
    moveFormat: 'broadcast',
  }));
  return { games, total: page.total };
}

// MUST agree with the ORDER BY each lane pushes down (historicalOrderBy,
// broadcastOrderBy, playedGamesOrderBy). Each lane returns its own top N and
// this merges them; if the keys disagree the page is drawn from the wrong
// candidate set and reads as plausible nonsense rather than an error.
export function compareSearchItems(
  a: UnifiedXiangqiSearchItem,
  b: UnifiedXiangqiSearchItem,
  sort: persistence.XiangqiGameSort | undefined,
): number {
  if (sort === 'longest' || sort === 'shortest') {
    if (a.plyCount !== b.plyCount) {
      return sort === 'longest' ? b.plyCount - a.plyCount : a.plyCount - b.plyCount;
    }
    return sort === 'longest' ? b.id.localeCompare(a.id) : a.id.localeCompare(b.id);
  }
  const left = a.sortAt ?? '';
  const right = b.sortAt ?? '';
  if (left !== right) {
    return sort === 'oldest' ? left.localeCompare(right) : right.localeCompare(left);
  }
  return sort === 'oldest' ? a.id.localeCompare(b.id) : b.id.localeCompare(a.id);
}

// The stored results a seat-keyed filter means. '1-0' is "the first seat won":
// 'red-wins' in the red/black variants (Chinese checkers' red included),
// 'white-wins' in chess, 'east-wins' in Xiangqi Mahjong (east deals first).
// '0-1' is the second seat: black, Chinese checkers' blue, mahjong's west.
// The inverse of playedGameResult; a stored value either misses reads as '*'.
const FIRST_SEAT_WINS = ['red-wins', 'white-wins', 'east-wins'] as const;
const SECOND_SEAT_WINS = ['black-wins', 'blue-wins', 'west-wins'] as const;

export function mistboardResults(
  result: persistence.HistoricalXiangqiResult | undefined,
): persistence.GameResult[] {
  if (result === '1-0') return [...FIRST_SEAT_WINS];
  if (result === '0-1') return [...SECOND_SEAT_WINS];
  if (result === '1/2-1/2') return ['draw'];
  return [];
}

export function playedGameResult(result: string): persistence.HistoricalXiangqiResult {
  if ((FIRST_SEAT_WINS as readonly string[]).includes(result)) return '1-0';
  if ((SECOND_SEAT_WINS as readonly string[]).includes(result)) return '0-1';
  if (result === 'draw') return '1/2-1/2';
  return '*';
}

export function parseHistoricalXiangqiGameQuery(
  search: URLSearchParams,
  launchedVariants: readonly GameSpecId[] = searchableVariants().map((variant) => variant.id),
): ParseResult {
  const filters: GameSearchFilters = {};
  // Fail-closed: only a launched spec id passes, matched exactly. No alias, no
  // fallback; anything else is a 400, never "all variants".
  const variant = search.get('variant')?.trim();
  if (variant) {
    const match = launchedVariants.find((id) => id === variant);
    if (!match) return { ok: false, error: 'invalid_variant' };
    filters.variant = match;
  }
  setTrimmed(filters, 'sourceSlug', search.get('source'));
  setTrimmed(filters, 'player', search.get('player'));
  setTrimmed(filters, 'event', search.get('event'));

  const speed = search.get('speed')?.trim();
  if (speed) {
    const match = GAME_SEARCH_SPEEDS.find((id) => id === speed);
    if (!match) return { ok: false, error: 'invalid_speed' };
    filters.speed = match;
  }

  const result = search.get('result');
  if (result) {
    if (!RESULTS.has(result as persistence.HistoricalXiangqiResult)) {
      return { ok: false, error: 'invalid_result' };
    }
    filters.result = result as persistence.HistoricalXiangqiResult;
  }

  const from = search.get('from');
  if (from) {
    if (!isDateOnly(from)) return { ok: false, error: 'invalid_from' };
    filters.playedFrom = from;
  }

  const to = search.get('to');
  if (to) {
    if (!isDateOnly(to)) return { ok: false, error: 'invalid_to' };
    filters.playedTo = nextUtcDate(to);
  }

  const plyMin = parseBoundedInt(search.get('plyMin'), 0, 1000);
  if (!plyMin.ok) return { ok: false, error: 'invalid_ply_min' };
  if (plyMin.value !== null) filters.plyMin = plyMin.value;

  const plyMax = parseBoundedInt(search.get('plyMax'), 0, 1000);
  if (!plyMax.ok) return { ok: false, error: 'invalid_ply_max' };
  if (plyMax.value !== null) filters.plyMax = plyMax.value;

  const sort = search.get('sort');
  if (sort) {
    if (!persistence.isXiangqiGameSort(sort)) return { ok: false, error: 'invalid_sort' };
    filters.sort = sort;
  }

  const offset = parseBoundedInt(search.get('offset'), 0, 1_000_000);
  if (!offset.ok) return { ok: false, error: 'invalid_offset' };
  if (offset.value !== null) filters.offset = offset.value;

  const limit = parseBoundedInt(search.get('limit'), 1, 200);
  if (!limit.ok) return { ok: false, error: 'invalid_limit' };
  if (limit.value !== null) filters.limit = limit.value;

  return { ok: true, filters };
}

function setTrimmed<T extends Record<string, unknown>, K extends keyof T>(
  target: T,
  key: K,
  value: string | null,
): void {
  const trimmed = value?.trim();
  if (trimmed) target[key] = trimmed as T[K];
}

function isDateOnly(value: string): boolean {
  if (!DATE_ONLY.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function nextUtcDate(value: string): string {
  const date = new Date(`${value}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

function parseBoundedInt(
  value: string | null,
  min: number,
  max: number,
): { ok: true; value: number | null } | { ok: false } {
  if (value === null || value.trim() === '') return { ok: true, value: null };
  if (!/^\d+$/.test(value)) return { ok: false };
  const parsed = Number.parseInt(value, 10);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) return { ok: false };
  return { ok: true, value: parsed };
}
