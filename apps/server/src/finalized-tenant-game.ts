// The one gate in front of any read that discloses a hidden-information
// tenant game's deal after it ends: the banqi "Reveal all pieces" view and the
// study a finished game is copied into (#1363). Both read the same stored
// summary and event log, and both disclose nothing unless the two agree that
// the game finished and was persisted.
import { terminationMatchesLog } from './engine-failure-abort.js';
import type { RecentEveGameRecord } from './persistence.js';
import {
  applyTenantEvent,
  isTenantEventLog,
  replayTenantEvents,
} from './variant-tenant/runtime.js';
import type {
  TenantGameStateLike,
  TenantRoomEvent,
  VariantTenant,
} from './variant-tenant/tenant.js';

export type FinalizedGameStore = {
  getGameSummary(roomId: string): Promise<RecentEveGameRecord | null>;
  loadRoomEvents(roomId: string): Promise<readonly unknown[] | null>;
};

export type FinalizedTenantGame<C extends string, M, State, Spec extends string> = {
  roomId: string;
  finalizedAt: string;
  game: RecentEveGameRecord;
  events: readonly TenantRoomEvent<C, M, Spec>[];
  state: State;
};

/** A completed summary AND its authoritative event history must agree. A
 * client-side clock, a finished in-memory projection awaiting persistence, or
 * a stale summary alone never authorizes disclosure. Private provider rooms
 * have no anonymous reveal policy and fail closed here. */
export async function finalizedTenantGame<
  Kind extends string,
  C extends string,
  M,
  State extends TenantGameStateLike<C>,
  View,
  Spec extends string,
>(
  tenant: VariantTenant<Kind, C, M, State, View, Spec>,
  variant: string,
  roomId: string,
  store: FinalizedGameStore,
): Promise<FinalizedTenantGame<C, M, State, Spec> | null> {
  const [game, events] = await Promise.all([
    store.getGameSummary(roomId),
    store.loadRoomEvents(roomId),
  ]);
  if (
    !game ||
    game.roomId !== roomId ||
    game.variant !== variant ||
    game.visibility !== 'public' ||
    !Number.isFinite(game.endedAt?.getTime()) ||
    !events ||
    !isTenantEventLog(tenant, events, roomId)
  )
    return null;
  const created = events[0];
  if (created?.type !== 'room-created' || created.gameSpecId !== variant) return null;

  // Summary endedAt is the event tail when the row was recorded, which can
  // follow the terminal move. Later seat/clock bookkeeping may follow that
  // anchor too, so neither the first finish nor today's log tail is sufficient.
  let finalizedAnchor = false;
  let projection: ReturnType<typeof replayTenantEvents<Kind, C, M, State, View, Spec>>;
  try {
    projection = replayTenantEvents(tenant, events.slice(0, 1));
    for (const event of events.slice(1)) {
      projection = applyTenantEvent(tenant, projection, event);
      const status = projection.state.status;
      if (
        event.at === game.endedAt.getTime() &&
        status.type === 'finished' &&
        game.result === tenant.persistence.resultForWinner(status.winner) &&
        terminationMatchesLog(game.termination, tenant.persistence.termination(status.reason))
      )
        finalizedAnchor = true;
    }
  } catch {
    // A log today's rules cannot replay (a corrupt or missing deal) is not a
    // finished game anyone may read: fail closed, not a 500.
    return null;
  }
  const status = projection.state.status;
  const moveCount = events.filter((event) => event.type === 'move-played').length;
  if (
    status.type !== 'finished' ||
    !finalizedAnchor ||
    game.plyCount !== moveCount ||
    game.result !== tenant.persistence.resultForWinner(status.winner) ||
    !terminationMatchesLog(game.termination, tenant.persistence.termination(status.reason))
  )
    return null;

  return {
    roomId,
    finalizedAt: game.endedAt.toISOString(),
    game,
    events,
    state: projection.state,
  };
}
