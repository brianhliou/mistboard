// Final-position thumbnails for the profile games list (#509), sent only when
// the client asks (`?boards=1` on the profile and games-pager routes).
//
// The list draws each board from this payload, so a page of twenty games costs
// one batched event load here instead of twenty event-log fetches and replays
// in the browser (what /games "Just finished" does per tile). Finished games
// never change, so each room's answer is kept per process.
//
// A board is a FinalBoard (packages/board-render/src/final-board.ts): the
// variant and a short placement string naming each piece, so the page draws it
// with the site's own pieces, in the reader's piece set and board theme.
//
// The position is the share card's (og-game-tenant.ts): the tenant card's PUBLIC
// FEN projected by resolvePositionOg, which has already dropped what a face-down
// piece is. A jieqi piece nobody turned over is "a red piece here"; a banqi or
// Flip Jungle tile still face-down has no side either. Fog games draw revealed,
// as a finished room is open to spectators (roomViewPolicy). Xiangqi Mahjong
// sends the last hands, which a finished match shows everyone
// (routes/xiangqi-mahjong-games.ts), never the wall.

import {
  boardToPieces,
  encodeFinalBoardRows,
  type FinalBoard,
  type FinalBoardCell,
  type FinalBoardPlacement,
  type FinalBoardPlacementVariant,
  isFinalBoardPlacementVariant,
} from '@mistboard/board-render';
import {
  applyGameEvent,
  type GameEvent,
  GO_ROOM_SIZE,
  GOMOKU_BOARD_SIZE,
  initialGameProjection,
} from '@mistboard/game';
import { chineseCheckersEnabled, gomokuEnabled } from './feature-flags.js';
import { resolvePositionOg } from './og-position.js';
import * as persistence from './persistence.js';
import { type VariantTenantCard, variantTenantForRoomId } from './variant-tenant/registry.js';

export type ProfileBoardDeps = {
  cardForRoomId: (roomId: string) => VariantTenantCard | null;
  loadRoomsEvents: (roomIds: readonly string[]) => Promise<ReadonlyMap<string, readonly unknown[]>>;
};

/** The binding a room's final position is read through, or null. */
export function profileCardForRoomId(roomId: string): VariantTenantCard | null {
  const registration = variantTenantForRoomId(roomId);
  return registration?.card ?? registration?.profileCard ?? null;
}

/** Who is asking, for the boards a hidden variant draws only for its insiders:
 *  Go (#1231) for the accounts go-access.ts admits. */
export type ProfileBoardAccess = { goAdmitted?: boolean };

const liveDeps: ProfileBoardDeps = {
  cardForRoomId: profileCardForRoomId,
  loadRoomsEvents: (roomIds) => persistence.loadRoomsEvents(roomIds),
};

// Chess-stack rooms (no tenant registration) that draw: Fog Chess under its
// current and legacy ids.
const CHESS_STACK_BOARD_VARIANTS: ReadonlySet<string> = new Set(['dark-chess', 'fog']);

const CACHE_ENTRIES = 2000;
const cache = new Map<string, FinalBoard | null>();

/** Forget cached boards (tests). */
export function resetProfileBoardCache(): void {
  cache.clear();
}

function remember(roomId: string, board: FinalBoard | null): void {
  cache.delete(roomId);
  cache.set(roomId, board);
  if (cache.size > CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
}

/** Every row, in order, with `finalBoard` set: the board, or null for a game with no
 *  drawable position (a variant without a card, a log that does not end
 *  finished, will not replay or did not load). */
export async function attachProfileBoards<T extends { roomId: string; variant: string }>(
  rows: readonly T[],
  deps: ProfileBoardDeps = liveDeps,
  access: ProfileBoardAccess = {},
): Promise<Array<T & { finalBoard: FinalBoard | null }>> {
  // A disabled playtest neither loads its event log nor serves a warmed
  // thumbnail. Do not cache a flag denial as a missing final position. A Go
  // board is drawn only for a caller the Go gate admits: everyone while its
  // flag is on, admins alone while it is off (go-access.ts).
  const canDraw = (roomId: string) => {
    const layout = deps.cardForRoomId(roomId)?.layout;
    if (layout === 'gomoku') return gomokuEnabled();
    if (layout === 'chinese-checkers') return chineseCheckersEnabled();
    if (layout === 'go') return access.goAdmitted === true;
    return true;
  };
  const wanted = rows.filter(
    (row) =>
      canDraw(row.roomId) &&
      !cache.has(row.roomId) &&
      (deps.cardForRoomId(row.roomId) !== null || CHESS_STACK_BOARD_VARIANTS.has(row.variant)),
  );
  if (wanted.length > 0) {
    let eventsByRoom: ReadonlyMap<string, readonly unknown[]> | null = null;
    try {
      eventsByRoom = await deps.loadRoomsEvents(wanted.map((row) => row.roomId));
    } catch {
      // A failed load says nothing about the games: draw none, cache nothing,
      // and the next request tries again.
    }
    if (eventsByRoom) {
      for (const row of wanted) {
        const events = eventsByRoom.get(row.roomId);
        remember(row.roomId, events ? finalBoardOf(row.roomId, events, deps) : null);
      }
    }
  }
  return rows.map((row) => ({
    ...row,
    finalBoard: canDraw(row.roomId) ? (cache.get(row.roomId) ?? null) : null,
  }));
}

function finalBoardOf(
  roomId: string,
  events: readonly unknown[],
  deps: ProfileBoardDeps,
): FinalBoard | null {
  try {
    const card = deps.cardForRoomId(roomId);
    if (!card) return chessFinalBoard(roomId, events);
    if (card.layout === 'match') return card.finalHands(events, roomId);
    // Gomoku and Chinese checkers replay to their own boards; there is no FEN.
    if (card.layout === 'gomoku') {
      const position = card.finalPosition(events, roomId);
      if (!position) return null;
      return placement(
        'gomoku',
        position.board.flatMap((ink, index): FinalBoardCell[] =>
          ink
            ? [
                {
                  file: index % GOMOKU_BOARD_SIZE,
                  rank: Math.floor(index / GOMOKU_BOARD_SIZE) + 1,
                  kind: 'piece',
                  color: ink,
                  role: 'stone',
                },
              ]
            : [],
        ),
      );
    }
    if (card.layout === 'chinese-checkers') {
      const position = card.finalPosition(events, roomId);
      if (!position) return null;
      return {
        ...placement(
          'chinese-checkers',
          position.board.flatMap((color, hole): FinalBoardCell[] =>
            color ? [{ file: hole, rank: 1, kind: 'piece', color, role: 'marble' }] : [],
          ),
        ),
        piecesPerSide: position.piecesPerSide,
      };
    }
    // Go draws its final stones the same way, ink only, on the 9x9 lines.
    // Stones marked dead at the count stay on, as they stood when play ended;
    // the territory is the share card's to draw, not a thumbnail's.
    if (card.layout === 'go') {
      const position = card.finalPosition(events, roomId);
      if (!position || position.size !== GO_ROOM_SIZE) return null;
      return placement(
        'go',
        position.board.flatMap((ink, index): FinalBoardCell[] =>
          ink
            ? [
                {
                  file: index % GO_ROOM_SIZE,
                  rank: Math.floor(index / GO_ROOM_SIZE) + 1,
                  kind: 'piece',
                  color: ink,
                  role: 'stone',
                },
              ]
            : [],
        ),
      );
    }
    // No board for a variant outside FINAL_BOARD_SHAPES (Fortress, retired).
    const { variant } = card;
    if (!isFinalBoardPlacementVariant(variant)) return null;
    const plies = events.filter(
      (event) => (event as { type?: unknown } | null)?.type === 'move-played',
    ).length;
    // Prefer the final position. As on the share card, fall back one ply when
    // the parser refuses it (for example, after a general capture or explosion).
    // fenAtPly yields only for a log that ends finished, even at an earlier ply.
    for (const ply of [plies, plies - 1]) {
      if (ply < 0) continue;
      const fen = card.fenAtPly(events, roomId, ply);
      const resolved = fen ? resolvePositionOg(card.variant, fen, { allowFinished: true }) : null;
      if (resolved) return placement(variant, cellsOf(resolved.board));
    }
    return null;
  } catch {
    // A log the current rules refuse (replay-guard.ts): no board.
    return null;
  }
}

// The fog chess card's replay (og-image.ts reconstructFinalPieces), on a log the
// caller already loaded. A log that does not end finished draws nothing: the
// board is the whole position, which a live game never shows.
function chessFinalBoard(roomId: string, events: readonly unknown[]): FinalBoard | null {
  const log = events as GameEvent[];
  if (log.length === 0) return null;
  let projection = initialGameProjection(log[0]?.roomId ?? roomId);
  let plies = 0;
  for (const event of log) {
    projection = applyGameEvent(projection, event);
    if (event.type === 'move-played') plies += 1;
  }
  if (plies === 0 || projection.state.status.type !== 'finished') return null;
  return placement('dark-chess', chessCells(boardToPieces(projection.state.board)));
}

function placement(
  variant: FinalBoardPlacementVariant,
  cells: readonly FinalBoardCell[],
): FinalBoardPlacement {
  return { variant, rows: encodeFinalBoardRows(variant, cells) };
}

function chessCells(pieces: ReturnType<typeof boardToPieces>): FinalBoardCell[] {
  return pieces.map((p) => ({
    file: p.file,
    rank: p.rank + 1,
    kind: 'piece',
    color: p.color,
    role: p.role,
  }));
}

type OgBoard = NonNullable<ReturnType<typeof resolvePositionOg>>['board'];

/** The card's board as cells. Its face-down pieces have no role to copy. */
export function cellsOf(board: OgBoard): FinalBoardCell[] {
  switch (board.kind) {
    case 'intersection':
      return [
        ...board.pieces.map(
          (p): FinalBoardCell => ({
            file: p.file,
            rank: p.rank,
            kind: 'piece',
            color: p.color,
            role: p.role,
          }),
        ),
        ...board.extras.map((extra): FinalBoardCell => {
          const at = { file: extra.file, rank: extra.rank };
          switch (extra.kind) {
            case 'hidden-tile':
              return { ...at, kind: 'hidden' };
            case 'duck':
              return { ...at, kind: 'duck' };
            case 'face-down':
              return { ...at, kind: 'face-down', color: extra.ink };
            case 'glyph':
              // Only the Fortress treasure, and Fortress has no board here.
              throw new Error('profile board: a glyph piece has no letter');
            default: {
              const unreachable: never = extra;
              throw new Error(`profile board: unhandled ${String(unreachable)}`);
            }
          }
        }),
      ];
    case 'grid':
      return board.tiles.map((tile) =>
        tile.hidden
          ? { file: tile.file, rank: tile.rank, kind: 'hidden' }
          : { file: tile.file, rank: tile.rank, kind: 'piece', color: tile.ink, role: tile.role },
      );
    case 'jungle':
      return board.pieces.map((p) => ({
        file: p.file,
        rank: p.rank,
        kind: 'piece',
        color: p.ink,
        role: p.role,
      }));
    case 'chess':
      return chessCells(board.pieces);
    default: {
      const unreachable: never = board;
      throw new Error(`profile board: unhandled ${String(unreachable)}`);
    }
  }
}

/** The public board after `ply` plies of a finished game, for the rivalry
 *  page's moments (#1428). Only for variants the caller has checked hide
 *  nothing mid-game (xiangqi, chess): the card's FEN is public either way, but
 *  a mid-game board of a hidden variant would still show where every face-down
 *  piece stood at a moment its owner chose to keep. Null when the room has no
 *  board card or the log will not replay to that ply. */
export function boardAtPly(
  roomId: string,
  events: readonly unknown[],
  ply: number,
  deps: Pick<ProfileBoardDeps, 'cardForRoomId'> = liveDeps,
): FinalBoard | null {
  try {
    const card = deps.cardForRoomId(roomId);
    if (!card || !('fenAtPly' in card)) return null;
    const { variant } = card;
    if (!isFinalBoardPlacementVariant(variant)) return null;
    const fen = card.fenAtPly(events, roomId, ply);
    const resolved = fen ? resolvePositionOg(card.variant, fen) : null;
    return resolved ? placement(variant, cellsOf(resolved.board)) : null;
  } catch {
    return null;
  }
}
