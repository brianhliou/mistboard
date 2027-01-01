import {
  BOT_GAME_IN_PROGRESS_ERROR,
  type GameInProgress,
  readBotGameInProgress,
  showBotGameInProgressIfRefused,
} from './game-in-progress.js';
import { type GameStartSource, rememberGameStartSource } from './game-start-source.js';
import { withdrawLobbySeeks } from './lobby-seek-registry.js';
import { rememberBotRoomRequest, rememberPveEngine } from './pve-memory.js';
import { postThroughRestart } from './room-create-retry.js';
import { noteInAppRoomEntry } from './room-entry.js';

// One-click PvE room creation against a public bot identity. The server
// resolves the per-variant engine from the bot profile (routes/rooms.ts
// resolveBotRoomRequest). Callers name the bot, variant, optional pace and
// optional tier within Misty's Banqi/Flip Jungle ladders. Engine-only tenants
// use the same request as their setup dialog, without a public bot profile.
// The tenant gates stay authoritative.

export type BotPlayTarget =
  | { botId: string; engineId?: string }
  | { botId?: never; engineId: string };

export type BotPlayRequest = BotPlayTarget & {
  gameSpecId: string;
  timeControl?: { initialMs: number; incrementMs: number };
  preferredColor?: 'random' | 'white' | 'black' | 'red' | 'blue';
};

export async function createBotGame(
  request: BotPlayRequest,
  /** `quiet`: the caller shows the unfinished game itself (inProgressBotGame),
   *  so no window opens over the page. */
  opts: { quiet?: boolean } = {},
): Promise<string> {
  // A seek still open on this page would pair the next joiner into a room
  // nobody enters once this tab leaves for the bot game.
  const withdrawing = withdrawLobbySeeks();
  if (withdrawing) await withdrawing;
  const body = {
    mode: 'pve',
    botId: request.botId,
    ...(request.engineId ? { engineId: request.engineId } : {}),
    gameSpecId: request.gameSpecId,
    ...(request.timeControl ? { timeControl: request.timeControl } : {}),
    // Omitted, not 'random': a one-click bot start names no side, and the
    // server reads an absent preferredColor as "the human opens". Sending an
    // explicit 'random' would re-arm the coin flip these buttons are meant to
    // avoid, since the setup dialog is not in the loop on this path.
    ...(request.preferredColor ? { preferredColor: request.preferredColor } : {}),
    rated: false,
  };
  const response = await postThroughRestart('/api/rooms', {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  // One bot game at a time (#1459): the ask links the game in progress.
  if (!response.ok && opts.quiet) {
    const game = await readBotGameInProgress(response);
    if (game) throw botGameInProgressError(game);
  } else if (!response.ok && (await showBotGameInProgressIfRefused(response)))
    throw botGameInProgressError();
  if (!response.ok) throw new Error(`bot_room_create_failed_${response.status}`);
  const data = (await response.json()) as { url?: string };
  if (!data.url) throw new Error('bot_room_create_missing_url');
  rememberBotRoomRequest(body);
  return data.url;
}

function botGameInProgressError(game?: GameInProgress): Error {
  const err: Error & { game?: GameInProgress } = new Error(BOT_GAME_IN_PROGRESS_ERROR);
  err.name = BOT_GAME_IN_PROGRESS_ERROR;
  err.game = game;
  return err;
}

/** The unfinished bot game a quiet createBotGame was refused for. */
export function inProgressBotGame(err: unknown): GameInProgress | null {
  return isBotGameInProgressError(err) ? ((err as { game?: GameInProgress }).game ?? null) : null;
}

/** True for the refusal createBotGame throws after showing its own ask. */
export function isBotGameInProgressError(err: unknown): boolean {
  return err instanceof Error && err.name === BOT_GAME_IN_PROGRESS_ERROR;
}

/** Wire a button (or row) to start a bot game on click: disables while the
 *  room is created, navigates on success, and restores with a brief error
 *  state on failure. `pendingLabel`/`errorLabel` swap the element's text when
 *  provided; elements with richer content can pass `onStateChange` instead. */
export function bindBotPlayControl(
  control: HTMLButtonElement | HTMLAnchorElement,
  request: () => BotPlayRequest,
  opts: {
    pendingLabel?: string;
    errorLabel?: string;
    onStateChange?: (state: 'idle' | 'pending' | 'error') => void;
    /** Labels the started game (game_started.entry_source). */
    source?: GameStartSource;
    /** Runs after the room exists, before navigating (e.g. remember the pick). */
    onCreated?: (request: BotPlayRequest) => void;
  } = {},
): void {
  let pending = false;
  const original = control.textContent;
  const setState = (state: 'idle' | 'pending' | 'error'): void => {
    control.classList.toggle('bot-play-pending', state === 'pending');
    control.classList.toggle('bot-play-error', state === 'error');
    if (control instanceof HTMLButtonElement) control.disabled = state === 'pending';
    if (opts.onStateChange) {
      opts.onStateChange(state);
      return;
    }
    if (state === 'pending' && opts.pendingLabel) control.textContent = opts.pendingLabel;
    else if (state === 'error' && opts.errorLabel) control.textContent = opts.errorLabel;
    else if (state === 'idle') control.textContent = original;
  };
  // Back from the game it started, the browser can restore this page from its
  // back/forward cache exactly as it was left: mid-start, disabled, reading
  // Starting. Reset it so the player can start again.
  const onPageShow = (event: PageTransitionEvent): void => {
    if (!control.isConnected) {
      window.removeEventListener('pageshow', onPageShow);
      return;
    }
    if (!event.persisted || !pending) return;
    pending = false;
    setState('idle');
  };
  window.addEventListener('pageshow', onPageShow);
  control.addEventListener('click', (event) => {
    event.preventDefault();
    if (pending) return;
    pending = true;
    setState('pending');
    const req = request();
    createBotGame(req).then(
      (url) => {
        // A one-click start skips the setup dialog, so it records the engine
        // itself; otherwise the device never "remembers" the game it just
        // played and the next visit hands out the first-game rung again (#365).
        const rememberedId = req.engineId ?? req.botId;
        if (rememberedId) rememberPveEngine(req.gameSpecId, rememberedId);
        if (opts.source) rememberGameStartSource(opts.source);
        opts.onCreated?.(req);
        noteInAppRoomEntry(url);
        window.location.href = url;
      },
      (err: unknown) => {
        pending = false;
        // The refusal already explains itself in its ask; no error flash.
        if (isBotGameInProgressError(err)) {
          setState('idle');
          return;
        }
        setState('error');
        window.setTimeout(() => {
          if (!pending) setState('idle');
        }, 2_000);
      },
    );
  });
}
