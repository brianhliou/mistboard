export type ClientMessage = {
  type: string;
  startId?: number;
  color?: string;
  drop?: string;
  from?: string;
  to?: string;
  /** Opt-in browser engine submission; still bound to the connected human's room. */
  browserBot?: boolean;
  roomId?: string;
  expectedPly?: number;
  /** Duck Xiangqi: where the shared duck lands, second half of one turn. */
  duckTo?: string;
  promotion?: string;
  // Tile-game moves have no squares. `action` names what is being done
  // ('discard', 'pung', 'chow', 'kong', 'win', 'pass') and `tiles` carries the
  // tiles it is done with, in the package's standard notation ('5p', '1z').
  // Added for mahjong; from/to/drop describe a board and there is not one.
  //
  // Nothing here is validated on parse - parseClientMessage casts, as it always
  // has. A tenant's moveFromMessage is the validator and must return null for
  // anything it does not recognise.
  action?: string;
  tiles?: string[];
  setup?: unknown;
  token?: string;
  at?: number;
  rttMs?: number;
  /** On a move: the client's smoothed round trip, for lag compensation (#1411).
   *  Unvalidated; lagCreditForMove treats anything unusable as no lag. */
  lagMs?: unknown;
};

// Known client->server message types. Anything outside this set increments
// ws_unknown_messages in index.ts and emits a `kind: 'ws_unknown_message'` log.
// The snapshot->delta migration introduced `snapshot:request`; future
// wire-format additions should land here too.
const knownClientMessageTypes = new Set([
  'ping',
  'latency-sample',
  'admin-debug-auth',
  'snapshot:request',
  'move',
  'resign',
  'abort',
  'rematch:offer',
  'rematch:cancel',
  'rematch:decline',
  'draw:offer',
  'draw:accept',
  'draw:decline',
  'undo',
]);

export function isKnownClientMessageType(type: string): boolean {
  return knownClientMessageTypes.has(type);
}

export function parseClientMessage(raw: string): ClientMessage | null {
  try {
    const value = JSON.parse(raw) as unknown;
    if (typeof value === 'object' && value !== null && 'type' in value) {
      return value as ClientMessage;
    }
    return null;
  } catch {
    return null;
  }
}

// ws readyState CLOSING (2) and CLOSED (3). A join awaits persistence and
// account reads before it registers its close handler, so a socket that closed
// in that window must not be added to the room: its close event has already
// fired and nothing would ever remove it.
export function socketClosedDuringJoin(socket: { readyState?: number }): boolean {
  return socket.readyState === 2 || socket.readyState === 3;
}
