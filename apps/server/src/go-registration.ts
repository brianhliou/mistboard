/**
 * Go 9x9 rooms (#1231), against the bot or between two people by invite link,
 * a Find opponent seek or a named live challenge (the lobby block below).
 * MISTBOARD_GO_ENABLED is the kill switch: off, only admins are admitted
 * (go-access.ts) and the lobby admits no one. A game between two signed-in
 * people may be rated at a rated pace, writing the go pool; a bot game never
 * rates. Correspondence, casual or rated, runs through the shared seek and
 * challenge routes, which admit accounts goAdmits passes
 * (correspondence-access.ts). A finished game reviews at /go/game/:id
 * (routes/go-games.ts) and exports as SGF and JSON with a share card at
 * /og/game/:id.png, all behind the same gate (go-http.ts).
 */
import {
  formatGoPoint,
  GO_ROOM_SIZE,
  GO_SPEC_ID,
  type GoColor,
  type GoRoomMove,
  type GoRoomState,
  gameSpecForId,
  goBotEngineId,
  goBotLevelForEngineId,
  goRoomSgfResult,
  goToSgf,
  type RoomTimeControl,
} from '@mistboard/game';
import { currentAccountUser } from './account-session.js';
import { goEnabled } from './feature-flags.js';
import { tenantExportBinding } from './game-export-tenant.js';
import { goAdmits } from './go-access.js';
import { warmGoKatago } from './go-katago-engine.js';
import { type GoEvent, type GoRuntimeRoom, goTenant, isGoEngineClientId } from './go-tenant.js';
import * as persistence from './persistence.js';
import { isAllowedFullTimeControl } from './routes/lib.js';
import { scheduleGoBotMove } from './server-go-bots.js';
import { tenantCorrespondenceBinding } from './variant-tenant/correspondence.js';
import { recordTenantPersistenceError } from './variant-tenant/events.js';
import { getOrLoadTenantRoom } from './variant-tenant/hydration.js';
import { pauseTenantRoomsOnShutdown } from './variant-tenant/lifecycle.js';
import {
  type CardLang,
  registerVariantTenant,
  type TenantManagedRoom,
  variantTenantRoomIdTaken,
} from './variant-tenant/registry.js';
import { createTenantLiveRoom, type TenantRoomEngineSeat } from './variant-tenant/room-factory.js';
import {
  createTenantRoomsRoute,
  type TenantRoomCreateBaseContext,
} from './variant-tenant/rooms-route.js';
import {
  countActiveTenantGames,
  isTenantEventLog,
  replayTenantEvents,
  tenantReplayCheck,
} from './variant-tenant/runtime.js';
import {
  clearTenantRuntimeTimers,
  createTenantWsRuntime,
  type TenantLiveRoom,
} from './variant-tenant/ws.js';

export const goRooms = new Map<string, GoRuntimeRoom>();

/** Stones and passes are the game's plies; marking dead stones, accepting the
 *  count and resuming play are scoring actions that SGF does not record. */
function isGoPly(move: GoRoomMove): boolean {
  return move.type === 'place' || move.type === 'pass';
}

/** The SGF record of a finished room, its RE from the stored ending. */
export function goRoomSgf(
  state: GoRoomState,
  players: Readonly<Record<string, string | null>>,
): string {
  return goToSgf(state.go, {
    players: { black: players.black ?? null, white: players.white ?? null },
    result: goRoomSgfResult(state),
  });
}

type GoCardText = {
  black: string;
  white: string;
  draw: string;
  resignation: (winner: string) => string;
  time: (winner: string) => string;
  abandonment: (winner: string) => string;
  points: (winner: string, margin: string) => string;
};

/** A count in points (a margin or a side's total) as Chinese rules state it,
 *  in 子 (one 子 is two points), with the fraction written the way Chinese
 *  results and komi are (黑贴3又3/4子): 7.5 -> "3又3/4", 1.5 -> "3/4",
 *  2 -> "1", 43.5 -> "21又3/4". Points come in steps of 0.5, so the 子 count
 *  is a whole number of quarters. */
export function goPointsInZi(points: number): string {
  const quarters = Math.round(points * 2);
  const whole = Math.floor(quarters / 4);
  const rest = quarters % 4;
  if (rest === 0) return String(whole);
  const fraction = rest === 2 ? '1/2' : `${rest}/4`;
  return whole === 0 ? fraction : `${whole}又${fraction}`;
}

/** The card's words per language. The zh lines use the site's colour words
 *  (setup.black / setup.white, 黑方 and 白方) and the usual Go phrasing: 中盘胜
 *  for a resignation, and a margin counted in 子 as Chinese rules count it
 *  (decided 2026-12-01: Mistboard's Go follows Chinese rules). English keeps
 *  points. */
const GO_CARD_TEXT: Readonly<Record<CardLang, GoCardText>> = {
  en: {
    black: 'Black',
    white: 'White',
    draw: 'Drawn on points',
    resignation: (winner) => `${winner} won by resignation`,
    time: (winner) => `${winner} won on time`,
    abandonment: (winner) => `${winner} won by abandonment`,
    points: (winner, margin) => `${winner} won by ${margin} ${margin === '1' ? 'point' : 'points'}`,
  },
  'zh-hans': {
    black: '黑方',
    white: '白方',
    draw: '数子和棋',
    resignation: (winner) => `${winner}中盘胜`,
    time: (winner) => `${winner}超时胜`,
    abandonment: (winner) => `对方弃局，${winner}胜`,
    points: (winner, margin) => `${winner}胜${goPointsInZi(Number(margin))}子`,
  },
  'zh-hant': {
    black: '黑方',
    white: '白方',
    draw: '數子和棋',
    resignation: (winner) => `${winner}中盤勝`,
    time: (winner) => `${winner}逾時勝`,
    abandonment: (winner) => `對方棄局，${winner}勝`,
    points: (winner, margin) => `${winner}勝${goPointsInZi(Number(margin))}子`,
  },
};

/** A side's total as the card writes it beside the name: points in English,
 *  子 in the zh scripts, so the two totals differ by the result line's margin
 *  (decided 2026-12-01). No 子 suffix: the slot sits at the name row's edge,
 *  and the 又a/4 form and the result line already say the unit. */
export function goCardTotal(points: number, lang: CardLang = 'en'): string {
  return lang === 'en' ? String(points) : goPointsInZi(points);
}

/** The card's result line in `lang`, read from the same stored ending as the
 *  SGF. */
export function goCardResultLine(state: GoRoomState, lang: CardLang = 'en'): string | null {
  const result = goRoomSgfResult(state);
  if (result === null) return null;
  const text = GO_CARD_TEXT[lang];
  if (result === '0') return text.draw;
  const winner = result.startsWith('B') ? text.black : text.white;
  const how = result.slice(2);
  if (how === 'R') return text.resignation(winner);
  if (how === 'T') return text.time(winner);
  if (how === 'F') return text.abandonment(winner);
  return text.points(winner, how);
}

const goExport = tenantExportBinding(goTenant, {
  gameRouteBase: '/go/game',
  uci: (move) => (move.type === 'place' ? formatGoPoint(move.point, GO_ROOM_SIZE) : 'pass'),
  isPly: isGoPly,
  writeSgf: (state) => (players) => goRoomSgf(state, players),
});
export const goWs = createTenantWsRuntime(goTenant, {
  scheduleEngineMove: (ctx, room) => scheduleGoBotMove(ctx, room),
});
type LiveRoom = TenantLiveRoom<
  'go',
  GoColor,
  import('@mistboard/game').GoRoomMove,
  import('@mistboard/game').GoRoomState,
  typeof goTenant.gameSpecId
>;

export async function createGoRoom(
  timeControl: RoomTimeControl | undefined,
  creatorPreference: GoColor | 'random' | undefined,
  engine?: TenantRoomEngineSeat<GoColor>,
  rated = false,
) {
  if (engine && (!isGoEngineClientId(engine.engineId) || !goTenant.rules.isColor(engine.seat)))
    throw new Error('go: invalid engine seat');
  // Start the level's engine while the player's page loads.
  const level = goBotLevelForEngineId(engine?.engineId);
  if (level !== null && goTenant.enabled()) void warmGoKatago(level);
  const created = await createTenantLiveRoom(
    goTenant,
    {
      rooms: goRooms,
      isRoomIdTaken: (roomId) => variantTenantRoomIdTaken(roomId, goTenant.kind),
      appendRoomEvent: (roomId, seq, event: GoEvent) =>
        persistence.appendRoomEvent(roomId, seq, event),
      isPersistenceEnabled: persistence.isInitialized,
      recordPersistenceError: (roomId, seq, eventType, err) =>
        recordTenantPersistenceError(goTenant, roomId, seq, eventType, err),
    },
    {
      timeControl,
      creatorPreference,
      engine: engine ? { engineId: engine.engineId, seat: engine.seat } : undefined,
      // A bot game is never rated; a game between people only when asked
      // (the route's shared rated gate, or a rated seek or challenge).
      rated: engine ? false : rated,
    },
  );
  if (!created.ok && created.error === 'disabled')
    return { ok: false as const, error: 'go_disabled' as const };
  return created;
}

const route = createTenantRoomsRoute<
  TenantRoomCreateBaseContext & { createGoRoom: typeof createGoRoom },
  GoColor | 'random',
  GoColor
>({
  gameSpecId: GO_SPEC_ID,
  errorPrefix: 'go',
  hasDisabledFlag: true,
  admits: goAdmits,
  preferredColors: ['black', 'white', 'random'],
  engine: {
    kind: 'seated',
    defaultEngineId: goBotEngineId(1),
    isEngineClientId: isGoEngineClientId,
    seats: ['black', 'white'],
  },
  createRoom: (ctx, { timeControl, preferredColor, engine, rated }) =>
    ctx.createGoRoom(timeControl, preferredColor, engine, rated),
});

/** A bot room or a room between people, casual or rated. A rated request goes
 *  through the route's shared rated gate (PvP only, signed in, a rated pace),
 *  and its clock parser keeps no days per move, so every Go room made here is
 *  real-time. */
export const handleGoCreate = route.handleCreate;

registerVariantTenant({
  kind: goTenant.kind,
  gameSpecId: goTenant.gameSpecId,
  roomIdPrefix: goTenant.roomIdPrefix,
  // With the kill switch off go-http.ts answers first, for the review page, the
  // export and the card alike.
  reviewRouteBase: '/go/game',
  export: goExport,
  watch: {
    channelId: GO_SPEC_ID,
    family: GO_SPEC_ID,
    label: gameSpecForId(GO_SPEC_ID).publicName,
    legacyVariants: [GO_SPEC_ID],
  },
  card: {
    layout: 'go',
    variant: 'go',
    label: 'Go',
    // The play catalogs' variant.go.name in each zh script.
    labels: { 'zh-hans': '围棋', 'zh-hant': '圍棋' },
    finalPosition(events, roomId, lang = 'en') {
      if (!isTenantEventLog(goTenant, events, roomId)) return null;
      const { state } = replayTenantEvents(goTenant, events);
      if (state.status.type !== 'finished') return null;
      const { go } = state;
      let lastMove: number | null = null;
      for (let index = go.moves.length - 1; index >= 0; index -= 1) {
        const move = go.moves[index]!;
        if (move.type === 'place') {
          lastMove = move.point;
          break;
        }
      }
      // A scored game carries the kernel's finalized count, the one both seats
      // accepted; any other ending has no dead set and no totals.
      const scored = state.status.reason === 'score' ? go.result : null;
      const totals = scored ? { black: scored.black, white: scored.white + scored.komi } : null;
      return {
        size: go.size,
        board: go.board,
        lastMove,
        result: goCardResultLine(state, lang),
        dead: scored ? [...scored.dead] : [],
        ownership: scored ? [...scored.ownership] : null,
        totals,
        totalLabels: totals
          ? { black: goCardTotal(totals.black, lang), white: goCardTotal(totals.white, lang) }
          : null,
      };
    },
  },
  isEngineClientId: isGoEngineClientId,
  engineDisplayName: (clientId) =>
    isGoEngineClientId(clientId) ? (goTenant.engine?.displayName(clientId) ?? null) : null,
  ownsSpecRouting: true,
  replays: tenantReplayCheck(goTenant),
  errorPrefix: 'go',
  enabled: goEnabled,
  admitsConnection: goAdmits,
  rooms: goRooms as unknown as ReadonlyMap<string, TenantManagedRoom>,
  activeGameCount: () => countActiveTenantGames(goRooms.values(), goTenant),
  getOrLoadRoom: (roomId) =>
    getOrLoadTenantRoom(goTenant, goRooms, roomId) as Promise<TenantManagedRoom | null>,
  attachWebSocket: (ctx, socket, request, room) =>
    goWs.handleConnection(ctx, socket, request, room as unknown as LiveRoom),
  clearRuntimeTimers: (room) => clearTenantRuntimeTimers(room as unknown as LiveRoom),
  pauseOnShutdown: (at) =>
    pauseTenantRoomsOnShutdown(goTenant, goRooms.values(), goWs.lifecycleCtx, at),
  clearRooms: () => goRooms.clear(),
  http: {
    matchesCreateRequest: route.matchesCreateRequest,
    // The rooms dispatcher resolves the account only for a rated request, so the
    // admin gate reads the session itself, as Three Kingdoms banqi does.
    handleCreate: async (ctx, request, response, body, accountUser) =>
      handleGoCreate(
        { ...ctx, createGoRoom },
        response,
        body,
        accountUser ?? (await currentAccountUser(request)),
      ),
  },
  // Find opponent and named live challenges, casual or rated, at the full
  // real-time pace list, random first seat. registration.enabled() (the flag
  // alone) gates the lobby, so an admin playtest gets no seek while it is off.
  // A rematch between two people opens its room here too.
  lobby: {
    supportsRated: true,
    allowsTimeControl: isAllowedFullTimeControl,
    createRoom: async (timeControl, rated) => {
      const created = await createGoRoom(timeControl, 'random', undefined, rated);
      if (!created.ok) throw new Error(`go_room_create_failed:${created.error}`);
      return { id: created.room.id, region: 'global' };
    },
  },
  // Correspondence (#1231), casual or rated: isCorrespondenceRatedSpec admits
  // the spec, so a rated seek writes the go pool.
  ...tenantCorrespondenceBinding(goTenant, {
    factoryContext: () => ({
      rooms: goRooms,
      isRoomIdTaken: (roomId) => variantTenantRoomIdTaken(roomId, goTenant.kind),
      appendRoomEvent: persistence.appendRoomEvent,
      isPersistenceEnabled: persistence.isInitialized,
      recordPersistenceError: (roomId, seq, eventType, err) =>
        recordTenantPersistenceError(goTenant, roomId, seq, eventType, err),
    }),
    getOrLoadRoom: (roomId) => getOrLoadTenantRoom(goTenant, goRooms, roomId),
    lifecycleCtx: goWs.lifecycleCtx,
  }),
});
