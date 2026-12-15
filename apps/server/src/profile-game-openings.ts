// The opening line of a profile's xiangqi rows (#1383): the first three moves
// a side and the opening's name, sent with each page of the Games list.
//
// Xiangqi only, by an explicit test on the variant. Every other game on the
// list either hides something (a jieqi, banqi or fog log names pieces a player
// never saw) or has no opening names, so no other variant's log is read here.
// A finished game never changes, so each room's answer is kept per process.

import {
  applyXiangqiRecordMove,
  createInitialXiangqiState,
  isStandardXiangqiLegalMove,
  standardXiangqiPositionKey,
  XIANGQI_SPEC_ID,
  type XiangqiMove,
} from '@mistboard/game';
import * as persistence from './persistence.js';
import { canonicalPosition } from './xiangqi-opening-mirror.js';
import { openingSlugForCanonicalKey } from './xiangqi-opening-names.js';

export const PROFILE_OPENING_PLIES = 6;

/** Mirrored by apps/web/src/profile-games-panel.ts. `name` is the opening's
 *  slug (xiangqi-opening-names.ts); the page has its name in each language. */
export type ProfileGameOpening = {
  moves: Array<{ from: string; to: string }>;
  name: string | null;
};

export type ProfileOpeningDeps = {
  loadFirstMoves: (
    roomIds: readonly string[],
    plies: number,
  ) => Promise<ReadonlyMap<string, readonly unknown[]>>;
};

const liveDeps: ProfileOpeningDeps = {
  loadFirstMoves: (roomIds, plies) => persistence.loadRoomsFirstMoves(roomIds, plies),
};

const CACHE_ENTRIES = 2000;
const cache = new Map<string, ProfileGameOpening | null>();

/** Forget cached openings (tests). */
export function resetProfileOpeningCache(): void {
  cache.clear();
}

/** Every row, in order; a xiangqi row with a readable log gains `opening`. */
export async function attachProfileOpenings<T extends { roomId: string; variant: string }>(
  rows: readonly T[],
  deps: ProfileOpeningDeps = liveDeps,
): Promise<Array<T & { opening?: ProfileGameOpening }>> {
  const wanted = rows.filter((row) => row.variant === XIANGQI_SPEC_ID && !cache.has(row.roomId));
  if (wanted.length > 0) {
    let movesByRoom: ReadonlyMap<string, readonly unknown[]> | null = null;
    try {
      movesByRoom = await deps.loadFirstMoves(
        wanted.map((row) => row.roomId),
        PROFILE_OPENING_PLIES,
      );
    } catch {
      // A failed load says nothing about the games: name none, cache nothing.
    }
    if (movesByRoom) {
      for (const row of wanted) remember(row.roomId, openingOf(movesByRoom.get(row.roomId) ?? []));
    }
  }
  return rows.map((row) => {
    const opening = row.variant === XIANGQI_SPEC_ID ? cache.get(row.roomId) : null;
    return opening ? { ...row, opening } : { ...row };
  });
}

function remember(roomId: string, opening: ProfileGameOpening | null): void {
  cache.delete(roomId);
  cache.set(roomId, opening);
  if (cache.size > CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
}

// Replayed from the starting position, so a log that does not begin there (or
// an unreadable move) gives no opening rather than a wrong one. The name is the
// deepest named position in the line.
function openingOf(recorded: readonly unknown[]): ProfileGameOpening | null {
  try {
    let state = createInitialXiangqiState('profile-opening');
    const moves: ProfileGameOpening['moves'] = [];
    let name: string | null = null;
    for (const raw of recorded.slice(0, PROFILE_OPENING_PLIES)) {
      const { from, to } = (raw ?? {}) as { from?: unknown; to?: unknown };
      if (typeof from !== 'string' || typeof to !== 'string') return null;
      const move = { from, to } as XiangqiMove;
      if (!isStandardXiangqiLegalMove(state, move)) return null;
      state = applyXiangqiRecordMove(state, move);
      moves.push({ from, to });
      const key = canonicalPosition(standardXiangqiPositionKey(state)).key;
      name = openingSlugForCanonicalKey(key) ?? name;
    }
    return moves.length > 0 ? { moves, name } : null;
  } catch {
    return null;
  }
}
