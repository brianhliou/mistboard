import {
  type TenantGameStateLike,
  type TenantRoomEvent,
  type TenantRuntimeRoom,
  tenantSeatMayAct,
  type VariantTenant,
} from './tenant.js';

// Undo (悔棋) against a bot. A player on move takes back their last move and
// everything after it, so it is their turn again on the same position. Never
// against a person, never rated, never once the game is over.
//
// The moves taken back stay in the log under another type, in place, so no
// reader of a game's moves has to know undo exists and no seq ever moves; what
// is appended is one position-restored event carrying the clock.

export type TenantUndo<C extends string, M, Spec extends string> = {
  /** The seqs of the moves taken back, first to last. */
  seqs: number[];
  /** Plies left on the board. */
  keeps: number;
  color: C;
  /** The log as it reads with those moves taken back. */
  events: TenantRoomEvent<C, M, Spec>[];
};

/** What `seat` would take back now, or null when it may not. */
export function tenantUndoFor<
  Kind extends string,
  C extends string,
  M,
  State extends TenantGameStateLike<C>,
  View,
  Spec extends string,
>(
  tenant: VariantTenant<Kind, C, M, State, View, Spec>,
  room: TenantRuntimeRoom<Kind, C, M, State, Spec>,
  seat: C,
): TenantUndo<C, M, Spec> | null {
  if (tenant.rules.undoAgainstBot !== true || room.rated) return null;
  const { state, paused, seats } = room.projection;
  if (state.status.type !== 'playing' || paused || !tenantSeatMayAct(tenant, state, seat)) {
    return null;
  }
  const people = tenant.colors.filter((color) => !tenant.engine?.isEngineClientId(seats[color]));
  if (people.length !== 1 || people[0] !== seat) return null;
  const played = room.events.flatMap((event, seq) => (event.type === 'move-played' ? [seq] : []));
  let own = played.length - 1;
  while (own >= 0 && (room.events[played[own]!] as { color: C }).color !== seat) own -= 1;
  if (own < 0) return null;
  const seqs = played.slice(own);
  const taken = new Set(seqs);
  return {
    seqs,
    keeps: own,
    color: seat,
    events: room.events.map((event, seq) =>
      event.type === 'move-played' && taken.has(seq) ? { ...event, type: 'move-undone' } : event,
    ),
  };
}
