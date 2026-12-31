/**
 * The puzzles HTTP surface (list/detail/attempt/reveal/rating) plus the
 * rating-preference singletons. One puzzle page is mounted at a time, so the
 * rated preference and the "an attempt just changed my rating" callback live
 * as module singletons the free-function attempt path can reach without
 * threading them through every call.
 */

import { browserTimeZone } from '../browser-time-zone.js';
import { deviceIdForBrowser } from '../live-state.js';
import type { PuzzleDetail, PuzzleMove, PuzzleState, PuzzleSummary } from './adapter.js';
import type { PuzzleThemeCount, PuzzleThemeOptions } from './themes.js';

export type PuzzleAttempt =
  | {
      ok: true;
      playedMoves: PuzzleMove[];
      solverMoves: PuzzleMove[];
      complete: boolean;
      ply: number;
      state: PuzzleState;
      lastMove?: PuzzleMove;
      // A checkmate puzzle solved by a mate in one off the stored line.
      alternativeMate?: boolean;
    }
  | {
      ok: false;
      code: 'incorrect-move' | 'illegal-move' | 'line-too-long' | 'wrong-move-shape';
      ply: number;
      state: PuzzleState;
      move: PuzzleMove;
    };

// The signed-in user's puzzle rating for the current variant (from
// /api/puzzles/rating), and the rating change returned by a rated attempt.
export type UserPuzzleRating = {
  rating: number;
  provisional: boolean;
  solved: number;
  attempts: number;
};

export type PuzzleAttemptRating = {
  userRating: number;
  delta: number;
  provisional: boolean;
  ratingChanged: boolean;
  firstAttempt: boolean;
};

let puzzleRatedPref = true;
let onAttemptRating: ((rating: PuzzleAttemptRating) => void) | null = null;

export function setPuzzleRatedPref(enabled: boolean): void {
  puzzleRatedPref = enabled;
}

export function getPuzzleRatedPref(): boolean {
  return puzzleRatedPref;
}

export function setOnAttemptRating(callback: ((rating: PuzzleAttemptRating) => void) | null): void {
  onAttemptRating = callback;
}

export function reportAttemptRating(rating: PuzzleAttemptRating): void {
  onAttemptRating?.(rating);
}

export async function fetchPuzzleList(): Promise<PuzzleSummary[]> {
  return (await fetchPuzzleListWithAttempts()).puzzles;
}

// `attemptedIds` is what the SERVER knows this account has already finished.
// The localStorage seen-set does not survive a cleared browser, a second
// device, or a reinstall, so without this a signed-in visitor restarts the
// rotation from the top of the pool. Empty for anonymous visitors.
export async function fetchPuzzleListWithAttempts(player: string | null = null): Promise<{
  puzzles: PuzzleSummary[];
  attemptedIds: string[];
  themes: PuzzleThemeCount[];
  tagCounts: PuzzleThemeOptions['tagCounts'];
}> {
  const response = await fetch(
    `/api/puzzles${player ? `?player=${encodeURIComponent(player)}` : ''}`,
  );
  if (!response.ok) throw new Error(`Puzzle list failed: ${response.status}`);
  const body = (await response.json()) as {
    puzzles?: PuzzleSummary[];
    attemptedIds?: unknown;
    themes?: PuzzleThemeCount[];
    tagCounts?: unknown;
  };
  return {
    puzzles: Array.isArray(body.puzzles)
      ? body.puzzles.filter((puzzle) => !player || puzzle.tags?.includes(`player:${player}`))
      : [],
    themes: Array.isArray(body.themes) ? body.themes : [],
    // Absent from a server older than the tag filter; the themes then fall
    // back to the motif counts alone.
    tagCounts:
      body.tagCounts && typeof body.tagCounts === 'object' && !Array.isArray(body.tagCounts)
        ? (body.tagCounts as PuzzleThemeOptions['tagCounts'])
        : {},
    attemptedIds: Array.isArray(body.attemptedIds)
      ? body.attemptedIds.filter((id): id is string => typeof id === 'string')
      : [],
  };
}

export async function fetchPuzzleDetail(id: string): Promise<PuzzleDetail | null> {
  const response = await fetch(`/api/puzzles/${encodeURIComponent(id)}`);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Puzzle detail failed: ${response.status}`);
  const body = (await response.json()) as { puzzle?: PuzzleDetail };
  return body.puzzle ?? null;
}

// The per-account play lock: an account set up as an identity rather than a
// player is refused by every route that would book a puzzle attempt. Its own
// error type so the three solving actions share one message instead of each
// inventing a failure mode for a 403.
export class PuzzlePlayDisabledError extends Error {}

async function throwIfPlayDisabled(response: Response): Promise<void> {
  if (response.status !== 403) return;
  const body = (await response
    .clone()
    .json()
    .catch(() => ({}))) as { error?: string };
  if (body.error === 'play_disabled') throw new PuzzlePlayDisabledError('play disabled');
}

export async function submitPuzzleAttempt(
  id: string,
  moves: readonly PuzzleMove[],
  qualitySessionId?: string,
  // A practice attempt (a past session chip reopened) passes false.
  rated: boolean = puzzleRatedPref,
): Promise<{
  attempt: PuzzleAttempt;
  rating: PuzzleAttemptRating | null;
}> {
  const response = await fetch(`/api/puzzles/${encodeURIComponent(id)}/attempt`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      moves,
      rated,
      qualitySessionId,
      timeZone: browserTimeZone(),
    }),
  });
  await throwIfPlayDisabled(response);
  if (!response.ok) throw new Error(`Puzzle attempt failed: ${response.status}`);
  const body = (await response.json()) as {
    attempt?: PuzzleAttempt;
    rating?: PuzzleAttemptRating;
  };
  if (!body.attempt) throw new Error('Puzzle attempt response missing attempt.');
  return { attempt: body.attempt, rating: body.rating ?? null };
}

// Fetch the full solution line, booking the reveal: the detail payload carries
// the line too since #1401 (graded at the click), but taking it as help goes
// through here. POST because it books a failed rated attempt.
export async function fetchPuzzleSolution(
  id: string,
  qualitySessionId?: string,
  rated: boolean = puzzleRatedPref,
): Promise<{ solution: PuzzleMove[] | null; rating: PuzzleAttemptRating | null }> {
  const response = await fetch(`/api/puzzles/${encodeURIComponent(id)}/reveal`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ mode: 'solution', rated, qualitySessionId }),
  });
  await throwIfPlayDisabled(response);
  if (!response.ok) throw new Error(`Puzzle reveal failed: ${response.status}`);
  const body = (await response.json()) as {
    solution?: PuzzleMove[];
    rating?: PuzzleAttemptRating;
  };
  return { solution: body.solution ?? null, rating: body.rating ?? null };
}

// Fetch just the next correct move for the current ply (server computes it via
// the per-variant *PuzzleNextMove helpers), so the hint is booked as help taken
// and works on boards whose payload has no line. POST because it books a failed
// rated attempt.
export async function fetchPuzzleHint(
  id: string,
  playedPlyCount: number,
  qualitySessionId?: string,
  rated: boolean = puzzleRatedPref,
): Promise<{ move: PuzzleMove | null; rating: PuzzleAttemptRating | null }> {
  const response = await fetch(`/api/puzzles/${encodeURIComponent(id)}/reveal`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      mode: 'hint',
      playedPlyCount,
      rated,
      qualitySessionId,
    }),
  });
  await throwIfPlayDisabled(response);
  if (!response.ok) throw new Error(`Puzzle hint failed: ${response.status}`);
  const body = (await response.json()) as {
    move?: PuzzleMove | null;
    rating?: PuzzleAttemptRating;
  };
  return { move: body.move ?? null, rating: body.rating ?? null };
}

export async function fetchUserPuzzleRating(variant: string): Promise<UserPuzzleRating | null> {
  try {
    const response = await fetch(`/api/puzzles/rating?variant=${encodeURIComponent(variant)}`);
    if (!response.ok) return null;
    const body = (await response.json()) as { rating?: UserPuzzleRating | null };
    return body.rating ?? null;
  } catch {
    return null;
  }
}

export type PuzzleQualityVote = 'up' | 'down' | null;

export async function sendPuzzleQualityEvent(
  id: string,
  sessionId: string,
  event: 'view' | 'start' | 'abandon' | 'vote',
  vote?: PuzzleQualityVote,
): Promise<void> {
  // The browser's device id, the one live rooms already send (migration 137),
  // so /metrics can count puzzle players, not puzzles (server migration 177).
  // Null when storage is blocked; the row then counts as no one.
  const deviceId = deviceIdForBrowser();
  const response = await fetch(`/api/puzzles/${encodeURIComponent(id)}/quality`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      sessionId,
      event,
      ...(event === 'vote' ? { vote } : {}),
      ...(deviceId ? { deviceId } : {}),
    }),
    keepalive: true,
  });
  if (!response.ok) throw new Error(`Puzzle quality event failed: ${response.status}`);
}

// Count this browser's signed-out puzzles from the last day toward the account
// that is now signed in. The server picks them from its own log; the device id
// only says which browser is asking. Null when it could not be done.
export async function importGuestPuzzles(): Promise<{ solved: number; missed: number } | null> {
  const deviceId = deviceIdForBrowser();
  if (!deviceId) return null;
  try {
    const response = await fetch('/api/puzzles/guest-import', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deviceId }),
    });
    if (!response.ok) return null;
    const body = (await response.json()) as { solved?: unknown; missed?: unknown };
    if (typeof body.solved !== 'number' || typeof body.missed !== 'number') return null;
    return { solved: body.solved, missed: body.missed };
  } catch {
    return null;
  }
}
