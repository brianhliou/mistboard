// Sound policy for the Gomoku live room, on the shared live sound system
// (live-sound.ts: the player's volume, mute and sound set apply inside it).
//
// Perfect information and nothing is ever captured, so every stone is the
// plain 'move' sound, for both seats, as it arrives: the room draws the
// player's own stone when the server answers, so it sounds then too. Only a
// frame that adds exactly one stone sounds, so a reconnect, a jump and a
// finished game's first load stay silent. The game-start sound is the tenant
// client's; the game end is the shared terminal plan, for a seated player.

import type { GomokuColor, GomokuPlayerView } from '@mistboard/game';
import { playSound, playTerminalPlan } from './live-sound.js';
import type { SoundKind } from './live-state.js';

type Seat = GomokuColor | 'spectator' | null;

export type GomokuSoundDeps = {
  play(kind: SoundKind): void;
  playPlan: typeof playTerminalPlan;
};

const defaultDeps: GomokuSoundDeps = {
  play: (kind) => playSound(kind),
  playPlan: playTerminalPlan,
};

let lastView: GomokuPlayerView | null = null;
let lastTerminalKey: string | null = null;

export function resetGomokuSoundState(): void {
  lastView = null;
  lastTerminalKey = null;
}

/** The seated player's result, keyed by ply so one game end sounds once. Pure. */
export function gomokuTerminalSoundKey(view: GomokuPlayerView | null, seat: Seat): string | null {
  if (view?.status.type !== 'finished') return null;
  if (seat !== 'black' && seat !== 'white') return null;
  if (view.status.winner === null) return `draw:${view.ply}`;
  return view.status.winner === seat ? `win:${view.ply}` : `lose:${view.ply}`;
}

/** A hello (load, remount, reconnect): record where the room stands, silently. */
export function primeGomokuSoundState(view: GomokuPlayerView | null, seat: Seat): void {
  lastView = view;
  lastTerminalKey = gomokuTerminalSoundKey(view, seat);
}

/**
 * After each applied frame: the game end for a seated player, else a 'move'
 * for the one stone the frame added. With nothing recorded yet (no hello seen)
 * a frame only records where the room stands.
 */
export function maybePlayGomokuSnapshotSound(
  view: GomokuPlayerView | null,
  seat: Seat,
  deps: GomokuSoundDeps = defaultDeps,
): void {
  const terminal = gomokuTerminalSoundKey(view, seat);
  if (lastView === null) {
    lastView = view;
    lastTerminalKey = terminal;
    return;
  }
  const prev = lastView;
  lastView = view;
  if (terminal && terminal !== lastTerminalKey) {
    lastTerminalKey = terminal;
    // The five in a row is the win; no capture sting.
    deps.playPlan(
      terminal.startsWith('win') ? 'win' : terminal.startsWith('draw') ? 'draw' : 'lose',
      null,
    );
    return;
  }
  if (seat !== 'black' && seat !== 'white') return;
  if (!view || prev.id !== view.id || view.ply !== prev.ply + 1) return;
  deps.play('move');
}
