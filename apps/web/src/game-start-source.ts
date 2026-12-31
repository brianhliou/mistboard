import { roomIdFromPath } from './room-url.js';

// Which door a game was started from, carried across the navigation into the
// room so `game_started` can say it. A click that creates a game writes the
// source just before it navigates; the room's lifecycle tracker reads it once
// on the first `playing` transition and clears it.
//
// Without this every start looked alike: the homepage panel's one-click rows
// emitted no event at all, so their share of first games could only be
// inferred from what a session did NOT do.

export type GameStartSource =
  | 'panel-bot'
  | 'panel-play-again'
  | 'panel-waiting'
  | 'panel-person'
  | 'panel-offer'
  | 'panel-invite'
  | 'lobby-bot'
  | 'lobby-seek'
  | 'quick-pair'
  | 'setup-dialog'
  | 'engine-offer'
  | 'bot-fill'
  | 'play-page'
  | 'play-page-friend'
  | 'play-host';

const KEY = 'mistboard.gameStartSource';
// Long enough for a slow room create and a matchmaking wait to land; short
// enough that a stale value cannot label a game started later from a link.
const MAX_AGE_MS = 10 * 60 * 1_000;

export function rememberGameStartSource(source: GameStartSource, now: number = Date.now()): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ source, at: now }));
  } catch {
    // Storage blocked (private mode, sandboxed preview): the start is unlabeled.
  }
}

/** Tie the pending source to the friend room it just made, and return it. The
 *  game there starts when the friend joins, up to a quarter of an hour later
 *  (JOIN_WINDOW_MS on the server), so the source then lasts as long as the tab
 *  stays with that room, and labels a game in no other. */
export function keepGameStartSourceForRoom(
  url: string,
  now: number = Date.now(),
): GameStartSource | 'none' {
  const source = takeGameStartSource(now);
  const room = roomIdFromPath(new URL(url, window.location.href).pathname);
  if (source === 'none' || !room) return source;
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ source, at: now, room }));
  } catch {
    // Storage blocked: the start is unlabeled.
  }
  return source;
}

/** Read and clear the pending source. `'none'` covers a room link, a reload, a
 *  rematch from inside the room, a stale value, or another room's source. */
export function takeGameStartSource(now: number = Date.now()): GameStartSource | 'none' {
  try {
    const raw = sessionStorage.getItem(KEY);
    sessionStorage.removeItem(KEY);
    if (!raw) return 'none';
    const parsed = JSON.parse(raw) as {
      source?: GameStartSource;
      at?: number;
      room?: string;
    };
    if (!parsed.source || typeof parsed.at !== 'number') return 'none';
    if (parsed.room !== undefined)
      return parsed.room === roomIdFromPath(window.location.pathname) ? parsed.source : 'none';
    return now - parsed.at <= MAX_AGE_MS ? parsed.source : 'none';
  } catch {
    return 'none';
  }
}

// ── Correspondence (2026-10-03) ──────────────────────────────────────────────
// A correspondence game starts for its seek's poster days after the click that
// posted it, usually from an email, so the ten-minute session slot above cannot
// carry the source. This one lives in localStorage for as long as a public seek
// can (14 days) and is keyed to the variant, so a seek posted from an entry point
// labels the first correspondence game of that variant that starts here.
const CORRESPONDENCE_KEY = 'mistboard.correspondenceStartSource';
const CORRESPONDENCE_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1_000;

export function rememberCorrespondenceStartSource(
  source: GameStartSource,
  gameSpecId: string,
  now: number = Date.now(),
): void {
  try {
    window.localStorage.setItem(
      CORRESPONDENCE_KEY,
      JSON.stringify({ source, gameSpecId, at: now }),
    );
  } catch {
    // Storage blocked: the start is unlabeled.
  }
}

/** Read and clear the long-lived source when it matches this game's variant. */
export function takeCorrespondenceStartSource(
  gameSpecId: string | null,
  now: number = Date.now(),
): GameStartSource | 'none' {
  try {
    const raw = window.localStorage.getItem(CORRESPONDENCE_KEY);
    if (!raw) return 'none';
    const parsed = JSON.parse(raw) as {
      source?: GameStartSource;
      gameSpecId?: string;
      at?: number;
    };
    if (typeof parsed.at !== 'number' || now - parsed.at > CORRESPONDENCE_MAX_AGE_MS) {
      window.localStorage.removeItem(CORRESPONDENCE_KEY);
      return 'none';
    }
    if (!parsed.source || parsed.gameSpecId !== gameSpecId) return 'none';
    window.localStorage.removeItem(CORRESPONDENCE_KEY);
    return parsed.source;
  } catch {
    return 'none';
  }
}

// Games whose game_started already fired in this browser, one list per kind.
// A page load is not a game start: a seated player who refreshes a live room,
// or comes back to it after a phone app switch, renders `playing` again on a
// fresh page with a fresh tracker, and until 2026-10-14 (#437) each of those
// counted as another start. The client cannot tell a reload's snapshot from the
// first one (a bot or quick-pair room is already `playing` when it first
// renders), so the server's game id is remembered here instead.
//
// Correspondence keeps its own key from 2026-10-02 so the games already marked
// there are not counted again. Kept short: an id that falls off the end belongs
// to a game long since started (and a finished room never re-fires a start).
const CORRESPONDENCE_STARTED_KEY = 'mistboard.correspondenceStarted';
const CORRESPONDENCE_STARTED_CAP = 50;
const LIVE_STARTED_KEY = 'mistboard.liveGameStarted';
const LIVE_STARTED_CAP = 100;
// Games whose game_first_move already fired in this browser (2026-10-25). Same
// reason as the starts above: the tracker is per page, the game is not.
const FIRST_MOVE_KEY = 'mistboard.gameFirstMove';
const FIRST_MOVE_CAP = 100;
// Games whose seat this browser saw with no move of its own yet (#1227). A
// page that reloads, or a tab the browser discards, after the first move was
// sent but before its echo rendered comes back to a board that already has the
// move; this marker is what lets that page count it.
const AWAITING_FIRST_MOVE_KEY = 'mistboard.gameAwaitingFirstMove';
const AWAITING_FIRST_MOVE_CAP = 100;
// A finished correspondence room can be revisited months later. Keep its
// marker per room rather than evicting it from a recent-games list, which would
// let an old finish count again. Like starts, this is scoped to this browser.
const FINISHED_KEY_PREFIX = 'mistboard.gameFinished:';

// Storage blocked: still dedupe within the page (a tracker reset re-renders the
// same room), though a reload may count the start again.
const trackedInMemory = new Set<string>();

function readStartedIds(key: string): string[] {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(key) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

function markStarted(key: string, cap: number, gameId: string): void {
  trackedInMemory.add(`${key}:${gameId}`);
  try {
    const ids = readStartedIds(key).filter((id) => id !== gameId);
    ids.push(gameId);
    window.localStorage.setItem(key, JSON.stringify(ids.slice(-cap)));
  } catch {
    // Storage blocked: the in-memory set above is all there is.
  }
}

function hasStarted(key: string, gameId: string): boolean {
  return trackedInMemory.has(`${key}:${gameId}`) || readStartedIds(key).includes(gameId);
}

export function hasTrackedCorrespondenceStart(gameId: string): boolean {
  return hasStarted(CORRESPONDENCE_STARTED_KEY, gameId);
}

export function markCorrespondenceStartTracked(gameId: string): void {
  markStarted(CORRESPONDENCE_STARTED_KEY, CORRESPONDENCE_STARTED_CAP, gameId);
}

export function hasTrackedLiveGameStart(gameId: string): boolean {
  return hasStarted(LIVE_STARTED_KEY, gameId);
}

export function markLiveGameStartTracked(gameId: string): void {
  markStarted(LIVE_STARTED_KEY, LIVE_STARTED_CAP, gameId);
}

export function hasTrackedGameFirstMove(gameId: string): boolean {
  return hasStarted(FIRST_MOVE_KEY, gameId);
}

export function markGameFirstMoveTracked(gameId: string): void {
  markStarted(FIRST_MOVE_KEY, FIRST_MOVE_CAP, gameId);
}

export function hasSeenGameAwaitingFirstMove(gameId: string): boolean {
  return hasStarted(AWAITING_FIRST_MOVE_KEY, gameId);
}

export function markGameAwaitingFirstMove(gameId: string): void {
  markStarted(AWAITING_FIRST_MOVE_KEY, AWAITING_FIRST_MOVE_CAP, gameId);
}

export function hasTrackedGameFinish(gameId: string): boolean {
  const key = `${FINISHED_KEY_PREFIX}${gameId}`;
  if (trackedInMemory.has(key)) return true;
  try {
    return window.localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

export function markGameFinishTracked(gameId: string): void {
  const key = `${FINISHED_KEY_PREFIX}${gameId}`;
  trackedInMemory.add(key);
  try {
    window.localStorage.setItem(key, '1');
  } catch {
    // Storage blocked/full: still dedupe across tracker resets in this page.
  }
}

// Tests only: forget the in-memory half so each case starts clean.
export function resetTrackedGameStartsForTests(): void {
  trackedInMemory.clear();
}
