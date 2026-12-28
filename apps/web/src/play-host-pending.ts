import { isGameSpecId } from '@mistboard/game/game-specs';
import type { SeekPreferredColor } from './correspondence-model.js';
import { markGameAwaitingFirstMove } from './game-start-source.js';
import type { FirstMove } from './play/first-move-board.js';
import {
  createTenantSocketClient,
  type TenantSocketFrame,
} from './variant-tenant/socket-client.js';

// A game with the host that has been asked for but not started: the game, the
// side and the first move a visitor already made in the Play Brian window
// (play-host-dialog.ts). It is kept for this tab only, so signing in, choosing
// a username or a reload on the way does not lose the move. It holds no email,
// name or account, and nothing the server has not already shown everyone.

const KEY = 'mistboard.playHost.v1';
/** Long enough to find a sign-in code in a slow inbox. */
export const PENDING_HOST_GAME_MAX_AGE_MS = 30 * 60 * 1_000;

export type PendingHostGame = {
  gameSpecId: string;
  side: SeekPreferredColor;
  move: FirstMove | null;
  /** Set once the server has made the game: what is left is the move. */
  game?: { roomId: string; url: string };
  at: number;
};

let inMemory: PendingHostGame | null = null;

const SIDES: readonly SeekPreferredColor[] = ['first', 'random', 'second'];

function parsePending(value: unknown): PendingHostGame | null {
  const record = value as Partial<PendingHostGame> | null;
  if (!record || typeof record !== 'object') return null;
  if (!isGameSpecId(record.gameSpecId) || typeof record.at !== 'number') return null;
  if (!SIDES.includes(record.side as SeekPreferredColor)) return null;
  const move = record.move ?? null;
  if (move !== null && (typeof move !== 'object' || move.type !== 'move')) return null;
  const game = record.game;
  const gameOk =
    typeof game?.roomId === 'string' && typeof game.url === 'string' && isSitePath(game.url);
  return {
    gameSpecId: record.gameSpecId,
    side: record.side as SeekPreferredColor,
    move,
    ...(gameOk ? { game: { roomId: game.roomId, url: game.url } } : {}),
    at: record.at,
  };
}

/** A path on this site: the only thing the page will navigate to from storage. */
function isSitePath(url: string): boolean {
  return url.startsWith('/') && !url.startsWith('//') && !url.includes('\\');
}

export function readPendingHostGame(now: number = Date.now()): PendingHostGame | null {
  let pending = inMemory;
  try {
    const raw = sessionStorage.getItem(KEY);
    if (raw) pending = parsePending(JSON.parse(raw));
  } catch {
    // Storage blocked or damaged: what this page remembers still counts.
  }
  if (!pending) return null;
  if (now - pending.at > PENDING_HOST_GAME_MAX_AGE_MS) {
    clearPendingHostGame();
    return null;
  }
  return pending;
}

export function savePendingHostGame(
  pending: Omit<PendingHostGame, 'at'>,
  now: number = Date.now(),
): void {
  inMemory = { ...pending, at: now };
  try {
    sessionStorage.setItem(KEY, JSON.stringify(inMemory));
  } catch {
    // Storage blocked: the page itself remembers it until a reload.
  }
}

export function clearPendingHostGame(): void {
  inMemory = null;
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // Nothing was stored.
  }
}

/** How long to wait for the room to take the move. Most games refuse one
 *  without a word, so silence is an answer too. */
export const FIRST_MOVE_TIMEOUT_MS = 8_000;

type RoomFrame = TenantSocketFrame & {
  state?: { id?: string; status?: { type?: string; turn?: string | null } };
  event?: { type?: string };
};

/**
 * Play the first move in the new game, the way the room page plays one: join
 * the room, wait for its position, send the move, wait for it to be taken.
 * 'played' also covers a game that already has the move (a page that reloaded
 * between sending it and opening the room). 'not-played' means the player will
 * find the board waiting for them, so the caller opens the room either way.
 */
export function playFirstMove(
  roomId: string,
  move: FirstMove,
  options: { timeoutMs?: number; gameSpecId?: string } = {},
): Promise<'played' | 'not-played'> {
  return new Promise((resolve) => {
    let seat: unknown = null;
    let sent = false;
    let settled = false;
    let started = false;
    const finish = (outcome: 'played' | 'not-played'): void => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      client.close();
      resolve(outcome);
    };
    const read = (raw: TenantSocketFrame): void => {
      const frame = raw as RoomFrame;
      if (frame.type === 'hello') {
        seat = frame.seat ?? null;
        // A reconnect: if it is still our turn, the move was lost on the way.
        sent = false;
      }
      const status = frame.state?.status;
      if (!seat || seat === 'spectator' || !status) return;
      if (status.type !== 'playing') return;
      if (status.turn === seat) {
        if (sent) return;
        sent = true;
        // The room page counts the first move only for a game this browser saw
        // before it (game_first_move, #1227); this is that page's stand-in.
        if (typeof frame.state?.id === 'string') markGameAwaitingFirstMove(frame.state.id);
        // Out of this frame's handler: the client counts itself connected once
        // the handler returns.
        queueMicrotask(() => {
          if (!settled) client.send(move);
        });
        return;
      }
      finish('played');
    };
    const client = createTenantSocketClient({
      room: roomId,
      skipMoveConfirm: true,
      gameSpecId: () => options.gameSpecId,
      applyHello: read,
      applySnapshot: read,
      applyEvent: read,
      onServerMessage: (message) => {
        if (message.type === 'move-rejected' || message.type === 'go-forbidden') {
          finish('not-played');
        }
      },
      render: () => {
        // A socket the server turned away answers nothing more.
        if (settled || !started) return;
        const state = client.connection();
        if (state === 'rejected' || state === 'displaced') finish('not-played');
      },
    });
    const timer = window.setTimeout(
      () => finish('not-played'),
      options.timeoutMs ?? FIRST_MOVE_TIMEOUT_MS,
    );
    client.connect();
    started = true;
  });
}
