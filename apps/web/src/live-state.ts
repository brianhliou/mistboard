import type {
  Color,
  GameEvent,
  GameSpecId,
  Move,
  PieceRole,
  PlayerView,
  RoomPairing,
  Square,
  XiangqiColor,
} from '@mistboard/game';
import type { Api } from 'chessground/api';
import type { ProfileIdentity } from './profile-link.js';
import { isColor } from './web-utils.js';

// ── Types ─────────────────────────────────────────────────────────────────────

export type PlayableSeat = Color | XiangqiColor;
export type Seat = PlayableSeat | 'spectator';
// A seat a stored reconnect token may name: every playable seat plus the
// tenant-only seats ('blue' is the second Chinese checkers seat, #1232). The
// tenant client owns those seats' rendering; this store only has to keep them.
export type TokenSeat = PlayableSeat | 'blue';
export type RoomMode = 'pvp' | 'pve' | 'eve' | 'imported' | 'manual' | 'correspondence';

// Shared rematch state for chess (white/black), with room for red/black seats.
// `declined` is a transient, client-only cue (the server doesn't send it); see the
// rematch:state handling in live-socket.ts.
export type RematchClientState = {
  offers: { white?: boolean; black?: boolean; red?: boolean };
  finalizedRoomId: string | null;
  declined?: boolean;
};

// Set when the local player clicks "Cancel rematch", consumed by the next
// rematch:state frame so the socket can distinguish a self-cancel from an
// opponent decline (both clear the pending offer the same way on the wire).
let pendingRematchCancel = false;
export function noteRematchCancel(): void {
  pendingRematchCancel = true;
}
export function takeRematchCancel(): boolean {
  const was = pendingRematchCancel;
  pendingRematchCancel = false;
  return was;
}
export type PauseReason = 'shutdown' | 'admin' | 'engine-error';
export type ConnectionState =
  | 'connecting'
  | 'connected'
  | 'disconnected'
  | 'reconnecting'
  | 'displaced'
  | 'rejected';
// How prominently a mid-game reconnect is surfaced. A dropped socket reconnects
// on its own in well under a second most of the time, so we stage the UI rather
// than flashing the full notice on every blip: 'none' = stay silent during the
// grace window, 'dot' = the player's own presence dot goes grey/pulsing, 'banner'
// = the full notice + "Reconnect now" once retries have genuinely been failing.
// Driven by timers in live-socket; reset to 'none' on (re)connect.
export type ConnectionNoticeTier = 'none' | 'dot' | 'banner';
export type PlayAgainStatus = 'creating' | 'failed' | 'idle';
export type PromotionRole = Exclude<PieceRole, 'king' | 'pawn'>;
export type MovePlayedEvent = Extract<GameEvent, { type: 'move-played' }>;
export type MoveListEntry = {
  event: MovePlayedEvent;
  eventIndex: number;
  ply: number;
};
export type PendingPromotion = {
  color: Color;
  from: Square;
  moves: Move[];
  to: Square;
};
export type InfoTone = 'danger' | 'default' | 'pending' | 'success';
export type DevViews = {
  opponent: Color;
  opponentView: PlayerView;
  player: PlayerView;
  truth: PlayerView;
};
export type StoredSeatToken = {
  seat: TokenSeat;
  token: string;
};
export type ConnectedSeats = Partial<Record<PlayableSeat, boolean>>;

// Top-level clock for the xiangqi-family runtimes (Dark Xiangqi). Standard chess carries its clock inside the PlayerView; these
// runtimes deliver it alongside the view in the snapshot, so it lives here.
export type XiangqiFamilyClock = {
  activeColor: XiangqiColor | null;
  incrementMs: number;
  initialMs: number;
  remainingMs: Record<XiangqiColor, number>;
  runningSince: number | null;
};

export type LiveRefs = {
  board: HTMLDivElement;
  boardPaused: HTMLDivElement;
  boardStatus: HTMLDivElement;
  clockBottom: HTMLDivElement;
  clockNote: HTMLParagraphElement;
  clockTop: HTMLDivElement;
  actionStatus: HTMLDivElement;
  actionSection: HTMLElement;
  capturesBottom: HTMLDivElement;
  capturesTop: HTMLDivElement;
  devViews: HTMLDivElement;
  devViewsSection: HTMLElement;
  gameInfo: HTMLDivElement;
  hiddenPool: HTMLDivElement;
  moveList: HTMLOListElement;
  playerBottom: HTMLDivElement;
  playerTop: HTMLDivElement;
  promotion: HTMLDivElement;
  replayControls: NodeListOf<HTMLButtonElement>;
  replayMeta: HTMLParagraphElement;
  roomActions: HTMLDivElement;
  roomMeta: HTMLParagraphElement;
  gameControls: HTMLDivElement;
  gameControlsSection: HTMLElement;
};

export type SoundController = {
  play(kind: SoundKind): void;
  // Play once the audio context is unlocked. If already unlocked, plays
  // immediately; otherwise queues it (one per kind, the latest few) until the
  // first user gesture. Used for the game-start notify and the engine's
  // opening move, which can arrive before the player has interacted with the
  // room page (so the context is still locked).
  playWhenUnlocked(kind: SoundKind): void;
};

export type SoundKind =
  // An atomic capture: the taker, the taken and the pieces beside them go.
  | 'blast'
  | 'cannon-capture'
  | 'capture'
  | 'castle'
  | 'draw'
  | 'drop'
  | 'flip'
  | 'game-start'
  | 'king-capture'
  | 'king-fall'
  // Learn and puzzle event sounds are synth-only: no sound set maps files for
  // them, so every set uses the same purpose-built tones.
  | 'learn-failure'
  | 'learn-take'
  | 'level-end'
  | 'level-start'
  | 'lose'
  | 'low-time'
  | 'move'
  | 'puzzle-solved'
  | 'stage-end'
  | 'stage-start'
  | 'win';

// ── Shared mutable state (accessed by both live-socket and live-render) ────────

export const liveState = {
  // Setup fields — set once by live.ts before first socket/render call
  room: '',
  socketUrl: '',
  // Every socket URL for this room, primary first (resolveWebSocketBaseUrls);
  // socketUrl mirrors the first one for the older single-URL readers.
  socketUrls: [] as string[],
  engineRequested: false,
  debugRequested: false,
  variantRequested: null as string | null,
  gameSpecId: null as GameSpecId | null,

  // Cross-module runtime state
  clientId: '',
  clientCount: 0,
  connectionState: 'connecting' as ConnectionState,
  // See ConnectionNoticeTier: staged visibility for an in-progress reconnect.
  connectionNoticeTier: 'none' as ConnectionNoticeTier,
  closeReason: '',
  lastServerAt: null as number | null,
  lastSnapshotAt: null as number | null,
  roomRegion: 'global' as string,
  roomMode: 'pvp' as RoomMode,
  rated: true,
  // How the room paired its two people (#1229), as the server sent it; null when
  // the room carries none. Analytics only.
  pairing: null as RoomPairing | null,
  paused: false,
  pauseReason: null as PauseReason | null,
  // Absolute ms deadline of the live pre-move abort window, or null. Drives the
  // "Aborting in 0:NN" countdown; an absolute timestamp so it survives reconnect.
  abortDeadline: null as number | null,
  // Absolute ms deadline of the post-move-1 leaver forfeit window, or null. Only
  // a present (winning) player ever receives this set — drives the "opponent
  // left, you win in 0:NN" banner.
  forfeitDeadline: null as number | null,
  pveEngineId: null as string | null,
  pveEngineName: null as string | null,
  // Keyed by PlayableSeat (not just chess Color): red/black tenants rode this
  // same shell.
  seatDisplayNames: {} as Partial<Record<PlayableSeat, string>>,
  // Where each seat name links, parallel to seatDisplayNames. A seat with no
  // public page (a guest, an engine with no bot fronting it) is simply absent.
  seatProfiles: {} as Partial<Record<PlayableSeat, ProfileIdentity>>,
  seat: 'spectator' as Seat,
  solo: false,
  devViews: null as DevViews | null,
  state: null as PlayerView | null,
  // Top-level clock + time control for the xiangqi-family runtimes (null for
  // chess, which embeds its clock in the PlayerView, and for untimed games).
  clock: null as XiangqiFamilyClock | null,
  // daysPerMove marks a correspondence clock; the shell switches to day-scale
  // clock rendering and drops live-only chrome (low-time sound) off it.
  timeControl: null as { initialMs: number; incrementMs: number; daysPerMove?: number } | null,
  events: [] as GameEvent[],
  reconnectAttempt: 0,
  // The offers map carries an optional `red` alongside chess's white/black for
  // red/black tenants on this shell. `declined`
  // is a transient client-only cue set when the opponent declines our offer.
  rematch: { offers: { white: false, black: false }, finalizedRoomId: null } as RematchClientState,
  connectedSeats: { white: false, black: false } as ConnectedSeats,

  // Chessground instance — owned by live-render, typed here for cross-module access
  ground: null as Api | null,
};

// ── Helpers ────────────────────────────────────────────────────────────────────

export function resolveWebSocketBaseUrl(): string {
  return resolveWebSocketBaseUrls()[0];
}

// Socket hosts in the order a client tries them. The configured host
// (VITE_MISTBOARD_WS_URL; in prod socket.mistboard.com, a DNS-only Railway
// hostname kept off the Cloudflare path on purpose so latency can be split
// between the two) comes first. The page's own origin is the fallback: it is
// the one host this browser has just proven it can reach. The two paths do
// not fail together. Measured 2026-09-12 in PostHog: of Chinese visitors who
// loaded a /room/ page in the prior 30 days, 4 of 11 never got a game state
// (a signed-in acceptor reloaded a correspondence board twice and left),
// against 30 of 27 elsewhere. Dev has no fallback: the Vite origin does not
// proxy the socket. Same-origin is deduped when it is already primary.
export function resolveWebSocketBaseUrls(): string[] {
  const configured = import.meta.env.VITE_MISTBOARD_WS_URL;
  if (import.meta.env.DEV)
    return [
      alignLoopbackHost(
        configured ? stripQuery(configured as string) : 'ws://localhost:3001',
        window.location.hostname,
      ),
    ];
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const sameOrigin = `${protocol}//${window.location.host}`;
  if (!configured) return [sameOrigin];
  const primary = stripQuery(configured as string);
  return primary === sameOrigin ? [primary] : [primary, sameOrigin];
}

// Once a tab's socket has moved to the fallback host it stays there for the
// tab's life, including across a rematch redirect, so the next room does not
// spend another two failed opens rediscovering the same dead path. The value
// is 'fallback' while it holds (socket-client.ts writes it; the connection
// footer's ping reads it to time the same host).
export const SOCKET_HOST_SESSION_KEY = 'mistboard.socket.host';

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Dev only: point a loopback socket URL at the page's own hostname. A
 * dev pair's socket URL may say `localhost`, and a page opened on 127.0.0.1 (the
 * e2e suite's default) holds its session cookie for 127.0.0.1 only, so the
 * socket arrived signed out and a signed-in player was seated as a guest: no
 * account on the seat, and the seat-gated player chat refused them. A phone
 * visiting a LAN-enabled pair needs the Mac's hostname here too, since the
 * phone's loopback points at itself.
 */
export function alignLoopbackHost(socketUrl: string, pageHostname: string): string {
  try {
    const url = new URL(socketUrl);
    if (!LOOPBACK_HOSTS.has(url.hostname) || url.hostname === pageHostname) return socketUrl;
    url.hostname = pageHostname;
    return url.toString().replace(/\/$/, '');
  } catch {
    return socketUrl;
  }
}

function stripQuery(url: string): string {
  return url.replace(/\?$/, '');
}

// The browser's durable id, one per localStorage, sent on every live connect
// so a guest seat can be attributed to this browser at game end (server
// migration 137). Random, first-party, never a cookie, never shown to another
// visitor. Regenerated only if storage is cleared. Returns null when storage
// is unavailable (private mode that throws), in which case the seat simply
// has no device and the game counts as an anonymous guest game.
export function deviceIdForBrowser(): string | null {
  const key = 'mistboard.device';
  const existing = readLocalStorage(key);
  if (existing && /^[a-zA-Z0-9:_-]{8,80}$/.test(existing)) return existing;
  const next =
    window.crypto?.randomUUID?.() ??
    `${Date.now().toString(36)}-${Math.random().toString(16).slice(2)}`;
  writeLocalStorage(key, next);
  return readLocalStorage(key) === next ? next : null;
}

export function clientIdForRoom(roomId: string): string {
  const key = `mistboard.client.${roomId}`;
  const existing = readLocalStorage(key);
  if (existing && /^[a-zA-Z0-9:_-]{8,80}$/.test(existing)) return existing;
  const next =
    window.crypto?.randomUUID?.() ??
    `${Date.now().toString(36)}-${Math.random().toString(16).slice(2)}`;
  writeLocalStorage(key, next);
  return next;
}

export function seatTokenForRoom(roomId: string): string | null {
  const stored = readSeatTokenForRoom(roomId);
  return stored?.token ?? null;
}

export function readSeatTokenForRoom(roomId: string): StoredSeatToken | null {
  const raw = readLocalStorage(`mistboard.seatToken.${roomId}`);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<StoredSeatToken>;
    if (!isTokenSeat(parsed.seat)) return null;
    if (typeof parsed.token !== 'string' || !/^[a-zA-Z0-9_-]{32,128}$/.test(parsed.token))
      return null;
    return { seat: parsed.seat, token: parsed.token };
  } catch {
    return null;
  }
}

export function isPlayableSeat(value: unknown): value is PlayableSeat {
  return isColor(value) || value === 'red';
}

export function isTokenSeat(value: unknown): value is TokenSeat {
  return isPlayableSeat(value) || value === 'blue';
}

// `at` stamps when the seat was last confirmed, so the "Game in progress" card
// (game-in-progress.ts) can ask about the newest seats first. The reader above
// ignores it.
export function writeSeatTokenForRoom(roomId: string, token: StoredSeatToken): void {
  writeLocalStorage(`mistboard.seatToken.${roomId}`, JSON.stringify({ ...token, at: Date.now() }));
}

export function clearSeatTokenForRoom(roomId: string): void {
  try {
    window.localStorage.removeItem(`mistboard.seatToken.${roomId}`);
  } catch {
    // Storage may be unavailable; reset still proceeds server-side.
  }
}

export function readLocalStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeLocalStorage(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // The room still works without seat recovery if storage is unavailable.
  }
}
