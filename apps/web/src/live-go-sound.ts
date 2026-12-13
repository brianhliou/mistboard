// Sound policy for the Go live room, on the shared live sound system
// (live-sound.ts: the player's volume, mute and sound set apply inside it).
//
// Perfect information, so every stone sounds for both seats: a stone that takes
// stones off the board is the 'capture' sound, any other stone (and a pass) the
// plain 'move', as Go TV plays them (watch-go-replay.ts moveSoundAtPly). The
// player's own stone sounds the moment it is shown played (live-go.ts
// playOwnMove), so the server's echo of it stays silent; the opponent's or the
// bot's sounds as it arrives. Only a frame that adds exactly one move to the log
// sounds, so a reconnect, a jump and a finished game's first load stay silent.
// Scoring (marking dead groups, accepting) is not a move and makes no sound.
// The game-start sound is the tenant client's; the game end is the shared
// terminal plan, for a seated player.

import type { GoColor, GoPlayerView } from '@mistboard/game';
import { playSound, playTerminalPlan } from './live-sound.js';
import type { SoundKind } from './live-state.js';

type Seat = GoColor | 'spectator' | null;

export type GoSoundDeps = {
  play(kind: SoundKind): void;
  playPlan: typeof playTerminalPlan;
};

const defaultDeps: GoSoundDeps = {
  play: (kind) => playSound(kind),
  playPlan: playTerminalPlan,
};

let lastView: GoPlayerView | null = null;
let lastTerminalKey: string | null = null;
/** The move count after the player's own stone, already sounded at its placing. */
let ownSoundedAt: { id: string; moves: number } | null = null;

export function resetGoSoundState(): void {
  lastView = null;
  lastTerminalKey = null;
  ownSoundedAt = null;
}

function prisonerCount(view: GoPlayerView): number {
  return view.game.prisoners.black + view.game.prisoners.white;
}

/**
 * The sound of the one move that takes `prev` to `next`: 'capture' when stones
 * came off the board, else 'move'; null unless the log grew by exactly one move
 * in the same game. Pure.
 */
export function goMoveSound(
  prev: GoPlayerView | null,
  next: GoPlayerView | null,
): SoundKind | null {
  if (!prev || !next || prev.id !== next.id) return null;
  if (next.game.moves.length !== prev.game.moves.length + 1) return null;
  return prisonerCount(next) > prisonerCount(prev) ? 'capture' : 'move';
}

/** The seated player's result, keyed by move so one game end sounds once. Pure. */
export function goTerminalSoundKey(view: GoPlayerView | null, seat: Seat): string | null {
  if (view?.status.type !== 'finished') return null;
  if (seat !== 'black' && seat !== 'white') return null;
  const at = view.game.moves.length;
  if (view.status.winner === null) return `draw:${at}`;
  return view.status.winner === seat ? `win:${at}` : `lose:${at}`;
}

/** The player's own stone, shown played before the server answers: sound it now. */
export function playOwnGoMoveSound(
  before: GoPlayerView,
  after: GoPlayerView,
  deps: GoSoundDeps = defaultDeps,
): void {
  const kind = goMoveSound(before, after);
  if (!kind) return;
  deps.play(kind);
  ownSoundedAt = { id: after.id, moves: after.game.moves.length };
}

/** A hello (load, remount, reconnect): record where the room stands, silently. */
export function primeGoSoundState(view: GoPlayerView | null, seat: Seat): void {
  lastView = view;
  lastTerminalKey = goTerminalSoundKey(view, seat);
}

/**
 * After each applied frame: the game end for a seated player, else the sound
 * of the one move the frame added, unless it is the echo of the player's own
 * stone. With nothing recorded yet (no hello seen) a frame only records where
 * the room stands.
 */
export function maybePlayGoSnapshotSound(
  view: GoPlayerView | null,
  seat: Seat,
  deps: GoSoundDeps = defaultDeps,
): void {
  const terminal = goTerminalSoundKey(view, seat);
  if (lastView === null) {
    lastView = view;
    lastTerminalKey = terminal;
    return;
  }
  const prev = lastView;
  lastView = view;
  if (terminal && terminal !== lastTerminalKey) {
    lastTerminalKey = terminal;
    deps.playPlan(
      terminal.startsWith('win') ? 'win' : terminal.startsWith('draw') ? 'draw' : 'lose',
      null,
    );
    return;
  }
  if (seat !== 'black' && seat !== 'white') return;
  const kind = goMoveSound(prev, view);
  if (!kind || !view) return;
  const echo =
    ownSoundedAt?.id === view.id &&
    ownSoundedAt.moves === view.game.moves.length &&
    view.game.moves.at(-1)?.color === seat;
  if (echo) return;
  deps.play(kind);
}
