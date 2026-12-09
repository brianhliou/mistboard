// Shared, variant-agnostic HTTP surfaces attached to every playable room/game.
//
// None of these endpoints touch board state, hidden setups, deals, or raw
// event logs:
// - chat rooms live in chat_lines and enforce their own seat/auth/moderation
//   gates in routes/chat.ts;
// - favorites store only (user_id, room_id) and check visibility in
//   persistence-games.ts;
// - crosstable aggregates game_participants win/loss/draw tallies.
//
// Any variant with a fail-closed pre-dispatch HTTP guard (such as
// ffq-banqi-http.ts) should admit these surfaces whenever the viewer is
// admitted to the variant and the game is not private, rather than
// hand-maintaining a partial allowlist. variant-parity.test.ts checks every
// live public variant against SHARED_ROOM_HTTP_SURFACES so a new variant
// cannot launch publicly with broken chat, favorites, or crosstables.

export type SharedRoomSurface = {
  readonly label: string;
  readonly methods: readonly ('GET' | 'POST' | 'PUT' | 'DELETE')[];
  readonly pathForRoom: (roomId: string) => string;
};

export const SHARED_ROOM_HTTP_SURFACES: readonly SharedRoomSurface[] = [
  {
    label: 'player chat',
    methods: ['GET', 'POST'],
    pathForRoom: (roomId) => `/api/chat/player/${encodeURIComponent(roomId)}`,
  },
  {
    label: 'player chat report',
    methods: ['POST'],
    pathForRoom: (roomId) => `/api/chat/player/${encodeURIComponent(roomId)}/report`,
  },
  {
    label: 'spectator chat',
    methods: ['GET', 'POST'],
    pathForRoom: (roomId) => `/api/chat/game/${encodeURIComponent(roomId)}`,
  },
  {
    label: 'spectator chat report',
    methods: ['POST'],
    pathForRoom: (roomId) => `/api/chat/game/${encodeURIComponent(roomId)}/report`,
  },
  {
    label: 'game favorite',
    methods: ['GET', 'PUT', 'DELETE'],
    pathForRoom: (roomId) => `/api/games/${encodeURIComponent(roomId)}/favorite`,
  },
  {
    label: 'game crosstable',
    methods: ['GET'],
    pathForRoom: (roomId) => `/api/games/${encodeURIComponent(roomId)}/crosstable`,
  },
];

const CHAT_ROOM_RE = /^\/api\/chat\/(?:game|player)\/[^/]+$/;
const CHAT_ACTION_RE = /^\/api\/chat\/(?:game|player)\/[^/]+\/(?:report|timeout|hide)$/;
const FAVORITE_RE = /^\/api\/games\/[^/]+\/favorite$/;
const CROSSTABLE_RE = /^\/api\/games\/[^/]+\/crosstable$/;

/** True when (method, pathname) targets a shared non-board-state room/game
 *  surface that every admitted variant room should expose once its own access
 *  and private-game checks pass. */
export function isSharedRoomSurfaceRequest(method: string | undefined, pathname: string): boolean {
  const m = method ?? 'GET';
  if (CHAT_ROOM_RE.test(pathname)) return m === 'GET' || m === 'POST';
  if (CHAT_ACTION_RE.test(pathname)) return m === 'POST';
  if (FAVORITE_RE.test(pathname)) return m === 'GET' || m === 'PUT' || m === 'DELETE';
  if (CROSSTABLE_RE.test(pathname)) return m === 'GET';
  return false;
}
