import type { TenantGameOrigin, TenantSeatTokenState } from './tenant.js';
/**
 * VariantTenant registry — the extension point that makes "a new variant is
 * one registry entry" true at the dispatch layer.
 *
 * Registrations are variant-type-ERASED: they carry routing identity (kind,
 * gameSpecId, roomIdPrefix, flag) plus bound closures over the tenant's
 * concrete types, so dispatch sites (index.ts room sweeps,
 * server-ws-connection's runtime resolver, the /api/rooms create dispatch,
 * the /api/lobby matcher) route without knowing any variant's
 * Color/Move/State. Each tenant registers from its *-registration.ts module;
 * variant-tenant/register-tenants.ts is the single side-effect import that
 * populates the registry.
 *
 * Chess is deliberately NOT registered: a registry miss IS the chess
 * fallback (the strangler boundary until the P2 chess migration).
 * game-spec-request-gate.ts also stays hand-coded on purpose — it is a
 * fail-closed allowlist guarding the chess path, and backing it by the
 * registry would fail OPEN whenever the registry is empty.
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import type { FinalBoardHands } from '@mistboard/board-render';
import type {
  GomokuOpening,
  GomokuPlayerView,
  HiddenPieceIdentity,
  RoomTimeControl,
  XmjHandResult,
  XmjMove,
  XmjRoomSetup,
  XmjSeat,
} from '@mistboard/game';
import type { WebSocket } from 'ws';
import {
  censusDeployGate,
  type DeployGateCensus,
  type DeployGateRoom,
  type DrainCreate,
  emptyDeployGateCensus,
  mergeDeployGateCensus,
  resumablePveRoomPredicate,
} from '../deploy-gate.js';
import type { UserAccount } from '../persistence.js';
import type { SeatDecorations, SeatIdentity } from '../seat-decorations.js';

// The structural slice of a live tenant room the dispatch layer touches.
// Registration closures cast back to their concrete room type internally.
// Client identity fields (`id`, `seat`, `userId`) and the projection status
// are in the slice so presence surfaces (/api/players/online, /api/live-stats)
// can enumerate connections and playing seats without knowing any tenant's
// concrete client/state types. The seats / moveNumber / clock / events /
// seatTokens fields are in the slice for the live-TV candidate scan
// (watch-live.ts), which enumerates in-progress OPEN-visibility rooms. All are
// optional in the slice but present on every TenantLiveClient /
// TenantRuntimeRoom at runtime.
export type TenantManagedRoom = {
  id: string;
  // PvE: the engine-service seat, handed back by the shutdown (#567).
  engineReservationId?: string | null;
  engineReservationIds?: Partial<Record<string, string | null>>;
  clients: Iterable<{
    socket: { close(code?: number, reason?: string): unknown; send(data: string): unknown };
    id?: string;
    seat?: string;
    userId?: string | null;
  }>;
  projection?: {
    state: { status: { type: string }; moveNumber?: number };
    seats?: Partial<Record<string, string>>;
    rated?: boolean;
    // Typed rather than `unknown` because the deploy-gate census reads
    // daysPerMove off it; every TenantProjection already declares this shape.
    timeControl?: RoomTimeControl;
    clock?: unknown;
  };
  events?: readonly { type: string; at?: number }[];
  // The first-party bot a PvE room was created for, when one was (the live
  // feeds name the engine seat after it, like the room wire does).
  pveBotId?: string | null;
  seatTokens?: Partial<
    Record<
      string,
      | ({
          userId?: string | null;
          userHandle?: string | null;
          userDisplayName?: string | null;
        } & SeatDecorations)
      | undefined
    >
  >;
  pendingWrites: Promise<void>;
};

// Connection config handed to attachWebSocket by the ws dispatch site.
export type TenantWsAttachContext = {
  defaultRoomRegion: string;
  wsMessageLimit: number;
  wsMessageWindowMs: number;
};

// The slice of the HTTP context a tenant create handler may need. Kept
// structural (and minimal) so this module stays a leaf — routes/lib.ts's
// HttpApiContext satisfies it.
export type TenantCreateHttpContext = {
  databaseRequired: boolean;
  refusesCreate(create?: DrainCreate): boolean;
  drainDeadlineMs(): number | null;
  reserveLiveEngineSeat(engineId: string, color: 'white' | 'black'): Promise<string | null>;
  releaseLiveEngineReservation(reservationId: string, reason: string): void;
};

// Mistboard TV channel metadata for a registered tenant. Optional: tenants
// without a watch surface (correspondence-only dark-chess, the dark-xiangqi
// dev spike) omit it. watch-channels.ts derives the per-variant channels from
// the tenants that set this, keeping "a new watchable variant = one registry
// field" true. `default` only ever describes the dark-chess channel, which is a
// registry MISS (not a tenant), so registered tenants never set it; the field
// is kept for shape completeness.
export type VariantTenantWatchChannel = {
  channelId: string;
  label: string;
  family: string;
  legacyVariants: readonly string[];
  default?: boolean;
};

// One exported ply of a FINISHED tenant game, already type-erased: the mover
// is the tenant's color word. Board moves carry UCI and optionally SAN; mahjong
// carries its canonical action and a readable tile label instead.
export type TenantExportPly = {
  ply: number;
  mover: string;
  // Remaining clock per color after the move, when the event carried a clock.
  clockMsAfter: Readonly<Record<string, number>> | null;
  // Hidden-piece tenants only (jieqi, banqi, jungle-flip): the identity this ply
  // turned over, and the identity of a face-down piece it captured. Absent when
  // the ply did neither, and never stated for a piece whose identity the game
  // never determined. Jieqi never states `capturedHidden`: only the capturer may
  // know a piece taken face-down (Brian, 2026-10-16).
  revealed?: HiddenPieceIdentity;
  capturedHidden?: HiddenPieceIdentity;
  // Public HP variants, by ink: remaining HP and damage taken on this ply.
  hpAfter?: Readonly<Record<string, number>>;
  damage?: Readonly<Record<string, number>>;
} & (
  | { uci: string; san: string | null; move?: never; notation?: never }
  | { move: XmjMove; notation: string; uci?: never; san?: never }
);

// Xiangqi mahjong's replay data, released only after the match finishes.
// Hand results use the rules' seat indices: 0 = east, 1 = west.
export type XmjExportMatch = {
  setup: XmjRoomSetup;
  hands: readonly XmjHandResult[];
  final_score: Record<XmjSeat, number>;
};

export type TenantExportPgnResult = '1-0' | '0-1' | '1/2-1/2' | '*';

export type TenantExportGame = {
  // Move order: [first mover, second mover], the tenant's own color words.
  colors: readonly string[];
  plies: readonly TenantExportPly[];
  match?: XmjExportMatch;
  // Flip variants only (banqi, jungle-flip): the ink the first-mover seat bound
  // on its opening flip. The result is recorded by seat, so a consumer needs
  // this to know which pieces the winner actually played.
  firstMoverInk?: string | null;
  // Imported games only: the room-created origin (event + credit).
  origin?: TenantGameOrigin;
  // Hidden-identity tenants only, when the game's source never determined some
  // identities (an imported jieqi lab game): the squares, per color, holding a
  // piece nobody ever revealed at the end. Their identity is omitted everywhere.
  neverRevealed?: Readonly<Record<string, readonly string[]>> | null;
  // Hidden-piece tenants only: the start as the variant's dealt FEN, when the
  // game had a real deal (every site game). Absent for an imported game, whose
  // source drew identities at reveal time: its stored deal is partly invented.
  dealFen?: string;
  // Public starting snapshot, with covered identities masked.
  initialFen?: string;
  // Fanfanqi's four public opening identities, in setup-square order.
  initialRevealed?: readonly HiddenPieceIdentity[];
  // Gomoku's stored opening, separate from event-counted placements. Legacy
  // games explicitly export the empty board with Black to move.
  opening?: GomokuOpening;
  // Present only for tenants with an honest movetext notation. Receives the
  // full tag block the neutral builder assembled (Event, Site, Date, Round, the
  // two color-named player tags, Result, Variant, ...) and the result token;
  // returns the complete PGN text.
  writePgn?: (tags: Readonly<Record<string, string>>, result: TenantExportPgnResult) => string;
  // Go only: the SGF record. Receives the seats' display names keyed by the
  // tenant's color words (null where the export shows no name) and returns the
  // complete SGF, its result read from the tenant's own stored ending.
  writeSgf?: (players: Readonly<Record<string, string | null>>) => string;
};

// Export capability for `GET /api/games/:roomId/export.{pgn,json,sgf}`. Bound by
// the registration because only the tenant can validate its event log, replay
// it, and read its moves; the route and the builders never learn a variant's
// Color/Move. `finishedGame` returns null unless the log is this tenant's AND
// the replay ends 'finished' (the same rule the postgame routes apply), which
// is what keeps an in-progress fog game's moves off the wire. Absent = the
// tenant exports nothing; the route answers 501 (fail-closed, and
// packages/game export-formats.ts must agree, see game-export-tenant.test.ts).
export type VariantTenantExport = {
  // Review URL base for this tenant's finished games, e.g. '/xiangqi/game'
  // (mirrors gameRouteBase in apps/web's variant-tenant registry).
  gameRouteBase: string;
  finishedGame(events: readonly unknown[], roomId: string): TenantExportGame | null;
};

// The per-game share card (og:image) for a tenant's finished games, bound by
// game-card-tenant.ts. Same finished-only rule as export: an in-progress or
// aborted log yields nothing, so a live fog game's position never reaches a
// scraper. Absent = the tenant's game pages serve the generic site card.
export type VariantTenantBoardCard = {
  layout?: 'board';
  // Position-card variant slug (og-position.ts POSITION_OG_VARIANTS): the
  // board renderer and FEN parser the card draws with.
  variant: string;
  // The stored analysis this tenant's review writes (game_analysis key), read
  // to pick the ply the card shows. Null = the card always shows the final
  // position: the tenant has no analysis, or its eval swings are luck (a
  // reveal or a flip) rather than decisions and would pick a chance ply.
  analysis: { engineId: string; depth: number } | null;
  // Public FEN of a FINISHED game after `ply` plies (0 = the start). Null for a
  // log that is not this tenant's, does not end finished, or a ply past the end.
  fenAtPly(events: readonly unknown[], roomId: string, ply: number): string | null;
  // The ink each SEAT played in a FINISHED game, keyed by seat. A seat is not
  // the ink it plays in the flip variants (banqi, flip jungle bind ink on the
  // first flip); everywhere else seat and ink coincide. Null for a log that is
  // not this tenant's or does not end finished.
  seatInks(events: readonly unknown[], roomId: string): Record<string, 'red' | 'black'> | null;
};

/** A tile match has public totals rather than a board position. `finalScores`
 * returns ONLY those totals (the share card); `finalHands` is the finished
 * match's last table (both hands, the melds, the score, never the wall), which
 * a finished room shows everyone. Both are null unless the log ends finished. */
export type VariantTenantMatchCard = {
  layout: 'match';
  variant: string;
  label: string;
  finalScores(events: readonly unknown[], roomId: string): Record<string, number> | null;
  finalHands(events: readonly unknown[], roomId: string): FinalBoardHands | null;
};

/** Gomoku has placements rather than FEN. Only the finished public board and
 * its marks cross this boundary; no room, setup or engine state is needed. */
export type GomokuCardPosition = Pick<GomokuPlayerView, 'board' | 'lastMove' | 'winningLine'>;

export type VariantTenantGomokuCard = {
  layout: 'gomoku';
  variant: 'gomoku';
  label: string;
  finalPosition(events: readonly unknown[], roomId: string): GomokuCardPosition | null;
};

/** A finished Go board for the share card: the kernel's points (row 0 is the
 *  bottom line, as `formatGoPoint` counts) and the last stone placed, which the
 *  card rings as the live board does. Null when the game ended on passes with
 *  no stone, or no stone was ever placed. */
export type GoCardPosition = {
  size: number;
  board: readonly ('black' | 'white' | null)[];
  lastMove: number | null;
  /** The ending in words, from the stored result ("Black won by 6.5 points",
   *  "White won by resignation"); null when the room recorded none. */
  result: string | null;
  /** The stones both seats accepted as dead, from the finalized score; empty
   *  for a game that did not end by scoring (resignation, time, abandonment). */
  dead: readonly number[];
  /** Who each point counts for in the finalized score (the kernel's
   *  ownership, dead stones already removed), drawn as territory squares on
   *  the empty and dead points; null for a game that did not end by scoring. */
  ownership: readonly ('black' | 'white' | null)[] | null;
  /** Each side's point total for a scored game, White's with komi added (the
   *  room's "Black 5, White 12.5"); null for any other ending. */
  totals: { black: number; white: number } | null;
  /** The same totals as the card writes them in its language: points in
   *  English ("43.5"), 子 in the zh scripts ("21又3/4", one 子 two points) so
   *  they agree with a result line counted in 子; null exactly when `totals` is. */
  totalLabels: { black: string; white: string } | null;
};

/** The languages a Go card is drawn in: English, the absent `?lang=`, and the
 *  two zh page languages the article cards already take (og-image.ts
 *  ARTICLE_OG_LANGS). */
export type CardLang = 'en' | 'zh-hans' | 'zh-hant';

export type VariantTenantGoCard = {
  layout: 'go';
  variant: 'go';
  /** The English name; `labels` holds it per zh language for the caption. */
  label: string;
  labels: Readonly<Record<Exclude<CardLang, 'en'>, string>>;
  /** The final position, its result line written in `lang` (default English). */
  finalPosition(events: readonly unknown[], roomId: string, lang?: CardLang): GoCardPosition | null;
};

/** Chinese checkers has hole occupancy rather than FEN (#1232). Only the
 * finished public board, its home size and the last move's path cross here. */
export type ChineseCheckersCardPosition = {
  board: readonly ('red' | 'blue' | null)[];
  piecesPerSide: 10 | 15;
  lastMovePath: readonly number[] | null;
};

export type VariantTenantChineseCheckersCard = {
  layout: 'chinese-checkers';
  variant: 'chinese-checkers';
  label: string;
  finalPosition(events: readonly unknown[], roomId: string): ChineseCheckersCardPosition | null;
};

export type VariantTenantCard =
  | VariantTenantBoardCard
  | VariantTenantMatchCard
  | VariantTenantGomokuCard
  | VariantTenantGoCard
  | VariantTenantChineseCheckersCard;

export type VariantTenantRegistration = {
  kind: string;
  gameSpecId: string;
  roomIdPrefix: string;
  // PGN/JSON export of finished games, or null/absent when the tenant exports
  // nothing (see VariantTenantExport).
  export?: VariantTenantExport | null;
  // A finished game opens at its own room (/room/:id) when the tenant has no
  // postgame route but its room client draws a finished match for a visitor
  // (canObserveRoom admits every finished room). crosstableReviewUrl links it
  // there instead of marking the game unsupported; the web tenant carries the
  // same flag (apps/web/src/variant-registry-sync.test.ts holds the two).
  finishedGameOpensRoom?: true;
  // Review page base for a tenant that has a postgame page but no export, e.g.
  // '/three-kingdoms-banqi/game' (the admin playtest, whose games must not be
  // exportable). crosstableReviewUrl links a finished game there when no
  // export.gameRouteBase does; mirrors gameRouteBase in apps/web's registry.
  reviewRouteBase?: string;
  // Share card for finished games, or null/absent (see VariantTenantCard).
  card?: VariantTenantCard | null;
  // The final position for the profile games list, for a tenant whose public
  // share card is closed (Fanfanqi, #1118). Same binding, same masked view; it
  // opens no image, page meta or embed.
  profileCard?: VariantTenantBoardCard;
  // Does a stored log still replay under the current rules? Bound with
  // tenantReplayCheck(tenant) (variant-tenant/runtime.ts). The list and picker
  // surfaces (homepage TV, /watch, recent games, profile history) run it
  // through filterReplayableGames before showing a game, so a game whose rules
  // changed under it is skipped instead of failing to load (replay-guard.ts).
  // Absent: only games already known to fail are skipped.
  replays?: (events: readonly unknown[], roomId: string) => boolean;
  // Mistboard TV channel for this tenant, or null/absent when it has no watch
  // surface. Derived into WatchChannel by watch-channels.ts.
  watch?: VariantTenantWatchChannel | null;
  // Engine-seat predicate for composition labeling (PvP vs PvE) on live
  // surfaces. Tenants keep their own engine id namespaces (e.g. xiangqi's
  // 'fairy-stockfish-xiangqi-level-4'), which the shared isServerEngineClient
  // heuristic does not recognize — bind tenant.engine?.isEngineClientId here.
  // Absent/undefined falls back to the shared heuristic at the call site. The
  // labeled-as-engine guardrail rides on this: an unrecognized engine seat
  // would present as a human player on TV.
  isEngineClientId?: (clientId: string | undefined) => boolean;
  // Human-readable name for an engine seat's client id (e.g.
  // 'fairy-stockfish-xiangqi-level-4' -> 'Fairy-Stockfish - Level 4'), bound
  // from tenant.engine?.displayName. Null/absent falls back to the raw id.
  engineDisplayName?: (clientId: string) => string | null;
  // Whether this registration is the spec's PRIMARY routing surface
  // (variantTenantForSpecId — today that means the lobby). True for tenants
  // that solely own their spec (DMX, Dark Xiangqi). False for
  // registrations owning only a prefixed slice of a spec whose primary
  // surface lives elsewhere — dark-chess correspondence (dchx_) must not
  // shadow the legacy chess stack's lobby, which is reached via registry
  // MISS.
  ownsSpecRouting: boolean;
  // snake_case identity used in wire error codes: `${errorPrefix}_disabled`,
  // `${errorPrefix}_not_integrated`.
  errorPrefix: string;
  enabled(): boolean;
  // A playtest open to some accounts while enabled() is off (Three Kingdoms
  // banqi: admins, #684). Present, it replaces enabled() at the WebSocket door
  // and is also applied to LIVE rooms, which otherwise route before any flag
  // check: a refused account cannot sit, watch or hydrate. Absent, the door is
  // enabled() for persisted rooms and open for live ones, as before.
  admitsConnection?(accountUser: UserAccount | null): boolean;
  // The tenant's live room map (adapter-owned). Read by the ws resolver
  // (live rooms route before flag checks) and the shutdown sweeps.
  rooms: ReadonlyMap<string, TenantManagedRoom>;
  // Public discovery must use the same delivery frontier as a spectator's
  // snapshot, including events, move count and clock. Absent: no held moves.
  publicRoom?: (room: TenantManagedRoom) => TenantManagedRoom;
  // Rooms holding a live in-progress game. Feeds the drain controller's
  // activeGames gate (/api/server-status) so safe deploys wait on tenant
  // games exactly like chess games. Bound by the adapter because the
  // playing-status check needs the tenant's concrete room type.
  activeGameCount(): number;
  // Hydrate a persisted room into the live map (null = unknown/invalid room).
  getOrLoadRoom(roomId: string): Promise<TenantManagedRoom | null>;
  // The board the given seat sees in the room, exactly the `state` half of
  // that seat's own snapshot (tenantSeatStateView), for the account-only
  // /correspondence inbox. The caller must already have proven the requester
  // holds `seat`. Absent, or null for anything that is not one of the tenant's
  // colors, means no board: fail-closed, so a tenant that never opts in can
  // never leak a position through the inbox.
  seatBoard?: (room: TenantManagedRoom, seat: string) => unknown | null;
  // Hand a resolved live room its WebSocket connection.
  attachWebSocket(
    ctx: TenantWsAttachContext,
    socket: WebSocket,
    request: IncomingMessage,
    room: TenantManagedRoom,
  ): Promise<void>;
  // Shutdown sweep hook: clear this room's runtime timers.
  clearRuntimeTimers(room: TenantManagedRoom): void;
  // Shutdown hook, run before the timer sweep: pause every live game in the
  // room map so the outage is not charged to whoever is on move
  // (pauseTenantRoomsOnShutdown over the ws runtime's lifecycleCtx). Required
  // so a new tenant cannot register without it. Resolves to rooms paused.
  pauseOnShutdown(at: number): Promise<number>;
  // Shutdown/test-teardown hook: empty the live map.
  clearRooms(): void;
  http: {
    // Claim a POST /api/rooms body (matchers are disjoint across tenants).
    matchesCreateRequest(body: Record<string, unknown>): boolean;
    // Full create flow including the tenant's own flag/rated/engine gates and
    // error strings; writes the response itself. `accountUser` is the signed-in
    // requester, resolved once by POST /api/rooms whenever the body asks for a
    // rated room (null otherwise), so no registration can forget to look it up;
    // lobby-rated.test.ts holds every rated tenant to forwarding it.
    handleCreate(
      ctx: TenantCreateHttpContext,
      request: IncomingMessage,
      response: ServerResponse,
      body: Record<string, unknown>,
      accountUser: UserAccount | null,
    ): Promise<void>;
  };
  // Matchmaking capability; null = no lobby surface (the lobby route answers
  // `${errorPrefix}_not_integrated` when the tenant is enabled).
  lobby: {
    supportsRated: boolean;
    allowsTimeControl(timeControl: RoomTimeControl): boolean;
    createRoom(
      timeControl: RoomTimeControl | undefined,
      rated: boolean,
    ): Promise<{ id: string; region: string }>;
  } | null;
  // Rematch room factory for a tenant with no lobby, whose games between people
  // start from an invite link only (Chinese checkers, #1232). Unused when
  // `lobby` is set; a rematch made here is always casual.
  rematchRoom?: {
    createRoom(timeControl: RoomTimeControl | undefined): Promise<{ id: string }>;
  };
  // Correspondence capability; null = the tenant hosts no days-per-move
  // rooms. Implementations hydrate the room, re-derive its deadline from the
  // event log (never trusting the room_deadlines row), and when actually due
  // append the timeout/abort event through the tenant's writer with
  // broadcast (sweepTenantRoomDeadline over the ws runtime's lifecycleCtx).
  sweepDueDeadline: ((roomId: string) => Promise<void>) | null;
  // Correspondence rematches reserve seats before redirecting. Record the seat
  // through the tenant writer too, so its first-move deadline survives a restart
  // even if neither player follows the redirect.
  issueCorrespondenceSeatToken?: (
    room: TenantManagedRoom,
    seat: string,
    identity: SeatIdentity,
  ) => Promise<{ rawToken: string; state: TenantSeatTokenState<string> }>;
  // Operator repair reads the same event-log derivation as the writer/sweeper.
  correspondenceDeadline?: (room: TenantManagedRoom) => { seat: string; dueAt: number } | null;
  // Seek-accept capability: create a correspondence room seating BOTH accounts, for a
  // seek the accepter just won. null = this tenant cannot back a correspondence seek.
  //
  // Colors never cross this boundary: the seek stores move order (migration 106) and the
  // tenant maps `first`/`second` onto its own colors pair, which is what lets one seek
  // board serve chess and xiangqi at once.
  //
  // PAIRS WITH sweepDueDeadline — a correspondence game with no deadline sweeper never
  // times out and hangs forever. The two are separate fields rather than one object to
  // spare 17 non-correspondence registrations a churn, so the pairing is held by
  // correspondence-eligibility.test.ts instead of the type: every spec in
  // CORRESPONDENCE_ELIGIBLE_SPECS must supply BOTH.
  // `seats` reports the concrete colors first/second landed on, so the route can name the
  // accepter's seat without knowing any variant's colors itself.
  //
  // `rated` (rated correspondence, 2026-10-02) asks for a rated room; the route sends true
  // only for isCorrespondenceRatedSpec. `room.rated` reports what the room actually is, so
  // the route can refuse to call a casual room rated; correspondence-eligibility.test.ts
  // proves every rated-eligible spec's factory honours it.
  createCorrespondenceGameForSeek:
    | ((args: {
        timeControl: RoomTimeControl;
        first: { userId: string };
        second: { userId: string };
        rated?: boolean;
      }) => Promise<
        | {
            ok: true;
            room: { id: string; gameSpecId: string; rated?: boolean };
            seats: { first: string; second: string };
          }
        | { ok: false; error: 'disabled' | 'persistence_failure' | 'room_id_collision' }
      >)
    | null;
  // The direct invite room a Challenge a friend correspondence create opens on
  // POST /api/rooms (#1059): unseated, casual, the creator's side preference
  // stored. A signed-out creator takes the first seat as a guest; the friend's
  // seat needs an account (seat-session.ts). Optional so the 17
  // non-correspondence registrations need no churn; every eligible spec supplies
  // it through tenantCorrespondenceBinding.
  createCorrespondenceRoom?: (
    timeControl: RoomTimeControl,
    preference?: string,
  ) => Promise<
    | { ok: true; room: { id: string; gameSpecId: string } }
    | { ok: false; error: 'disabled' | 'persistence_failure' | 'room_id_collision' }
  >;
};

const registrationsByPrefix = new Map<string, VariantTenantRegistration>();

// Room-id collision lookup for rooms living OUTSIDE the registry (the chess
// map in index.ts). Installed at server wiring time; factories only consult it
// at room-creation time, long after startup.
let fallbackRoomLookup: (roomId: string) => boolean = () => false;

export function registerVariantTenant(registration: VariantTenantRegistration): void {
  // A retired spec (runtimeStatus 'retired' in packages/game) still registers:
  // its routes are how a game in progress finishes and a finished game
  // replays, exports and embeds. Retirement closes the doors instead: the
  // request gate answers 410 and createTenantRuntimeRoom refuses a new room,
  // and every listing reads isRetiredGameSpec. Until 2026-10-11 a retired spec
  // skipped registration here, which took its replays down with it.
  const existing = registrationsByPrefix.get(registration.roomIdPrefix);
  if (existing && existing.kind !== registration.kind) {
    throw new Error(
      `variant tenant room-id prefix collision: '${registration.roomIdPrefix}' claimed by both '${existing.kind}' and '${registration.kind}'`,
    );
  }
  registrationsByPrefix.set(registration.roomIdPrefix, registration);
}

export function variantTenantForRoomId(roomId: string): VariantTenantRegistration | null {
  for (const registration of registrationsByPrefix.values()) {
    if (roomId.startsWith(registration.roomIdPrefix)) return registration;
  }
  return null;
}

export function variantTenantForSpecId(gameSpecId: string): VariantTenantRegistration | null {
  for (const registration of registrationsByPrefix.values()) {
    if (!registration.ownsSpecRouting) continue;
    if (registration.gameSpecId === gameSpecId) return registration;
  }
  return null;
}

/**
 * The registration that backs this spec's CORRESPONDENCE rooms, or null.
 *
 * Deliberately not variantTenantForSpecId: that one answers "who owns this spec's primary
 * routing" and so skips ownsSpecRouting:false — which is exactly the dark-chess
 * correspondence registration (it owns only the dchx_ slice and must not shadow the legacy
 * chess lobby). Routing ownership and correspondence ownership are different questions, and
 * for dark chess they have different answers.
 *
 * Selecting on the capability itself keeps it unambiguous: at most one registration per spec
 * offers a seek factory.
 */
export function correspondenceTenantForSpecId(
  gameSpecId: string,
): VariantTenantRegistration | null {
  for (const registration of registrationsByPrefix.values()) {
    if (registration.gameSpecId !== gameSpecId) continue;
    if (registration.createCorrespondenceGameForSeek) return registration;
  }
  return null;
}

/**
 * Whether this spec's live games may be rated: its lobby offers rated seeks.
 *
 * The single source of truth for live rated play on a tenant. A friend room
 * (POST /api/rooms, mode 'pvp') is rated on exactly the variants where Find
 * opponent is (lichess-style challenges), so the create route reads this rather
 * than keeping its own per-variant policy. Until 2026-10-03 each route file
 * carried a hand-set rated policy, and when rated lobby play widened on
 * 2026-10-02 only `lobby.supportsRated` moved: seven variants rated their seeks
 * while their friend rooms still refused rated. lobby-rated.test.ts drives every
 * registration's real create handler against this.
 */
export function lobbyOffersRated(gameSpecId: string): boolean {
  return variantTenantForSpecId(gameSpecId)?.lobby?.supportsRated === true;
}

export function registeredVariantTenants(): VariantTenantRegistration[] {
  return [...registrationsByPrefix.values()];
}

export function setVariantTenantFallbackRoomLookup(lookup: (roomId: string) => boolean): void {
  fallbackRoomLookup = lookup;
}

// Live in-progress games across every registered tenant. Summed into the
// drain controller's chess count for the deploy-safety activeGames gate.
export function variantTenantActiveGameCount(): number {
  let count = 0;
  for (const registration of registrationsByPrefix.values()) {
    count += registration.activeGameCount();
  }
  return count;
}

// Why each tenant room did or didn't gate a deploy. Walks the room maps
// directly rather than adding a per-registration binding: the census is
// diagnostic (it explains a blocked or a suspiciously empty deploy gate), and
// every registration already exposes `rooms` for the drain broadcast.
export function variantTenantDeployGateCensus(nowMs: number = Date.now()): DeployGateCensus {
  let census = emptyDeployGateCensus();
  for (const registration of registrationsByPrefix.values()) {
    const rooms: DeployGateRoom[] = [];
    for (const room of registration.rooms.values()) {
      if (room.projection) rooms.push({ events: room.events, projection: room.projection });
    }
    const isResumablePve = resumablePveRoomPredicate({
      gameSpecId: registration.gameSpecId,
      engine: registration.isEngineClientId
        ? { isEngineClientId: registration.isEngineClientId }
        : null,
    });
    census = mergeDeployGateCensus(census, censusDeployGate(rooms, nowMs, isResumablePve));
  }
  return census;
}

// Broadcast a raw wire message to every connected client of every registered
// tenant's live rooms. Used by the drain controller's restart broadcasts so
// tenant players see the countdown banner exactly like chess players.
export function variantTenantBroadcast(message: string): void {
  for (const registration of registrationsByPrefix.values()) {
    for (const room of registration.rooms.values()) {
      for (const client of room.clients) {
        try {
          client.socket.send(message);
        } catch {
          /* socket closed */
        }
      }
    }
  }
}

// Cross-variant room-id collision check used by tenant room factories. The
// caller's own map is checked by the factory itself, so it excludes its kind.
export function variantTenantRoomIdTaken(roomId: string, excludeKind?: string): boolean {
  if (fallbackRoomLookup(roomId)) return true;
  for (const registration of registrationsByPrefix.values()) {
    if (registration.kind === excludeKind) continue;
    if (registration.rooms.has(roomId)) return true;
  }
  return false;
}
