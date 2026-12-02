// Sound policy for Chinese checkers (#1232), on the shared live sound system
// (live-sound.ts: the player's volume, mute and sound set apply inside it).
//
// Perfect information and nothing is ever captured, so every move is the plain
// 'move' sound; the capture cue is never used. A move sounds as the marble
// touches down, for both seats alike (the player's own move animates when the
// server echoes it, not at the tap, so it sounds then too): a step clicks once
// as it lands, a hop chain clicks on every hole it lands on, on the schedule
// of its animation. With no motion (reduced motion, piece speed 'none') a move
// clicks once, at once. Only a live move the room just received sounds: the
// room calls this from its animation hook, which stepping through the move
// list, a reconnect and a finished game's first load never reach with a live
// move. The game-start sound is the tenant client's, for every variant; the
// game end is the shared terminal plan, after the last marble settles.

import type { ChineseCheckersPlayerView, ChineseCheckersSide } from '@mistboard/game';
import { chineseCheckersLandingTimesMs } from './chinese-checkers-anim.js';
import { playSound, playTerminalPlan } from './live-sound.js';
import type { SoundKind } from './live-state.js';

type Seat = ChineseCheckersSide | 'spectator' | null;

export type ChineseCheckersSoundDeps = {
  play(kind: SoundKind): void;
  schedule(run: () => void, ms: number): ReturnType<typeof setTimeout>;
  cancel(handle: ReturnType<typeof setTimeout>): void;
};

const defaultDeps: ChineseCheckersSoundDeps = {
  play: (kind) => playSound(kind),
  schedule: (run, ms) => setTimeout(run, ms),
  cancel: (handle) => clearTimeout(handle),
};

let pendingClicks: ReturnType<typeof setTimeout>[] = [];
let pendingDeps: ChineseCheckersSoundDeps = defaultDeps;
let lastView: ChineseCheckersPlayerView | null = null;
let lastTerminalKey: string | null = null;

/**
 * When a move's clicks sound, in ms from the start of its motion: one per
 * landing along `path` when the move animates for `totalMs`, else one at once
 * (no motion, or no path to time it by). Pure.
 */
export function chineseCheckersMoveSoundTimesMs(
  path: readonly number[] | null,
  totalMs: number,
): number[] {
  const landings = path ? chineseCheckersLandingTimesMs(path, totalMs) : [];
  return landings.length > 0 ? landings : [0];
}

/** Drop the clicks of a move still in flight. */
export function cancelChineseCheckersMoveSounds(): void {
  for (const handle of pendingClicks) pendingDeps.cancel(handle);
  pendingClicks = [];
}

/**
 * Sound a move: a 'move' click at each of `timesMs` (0 is at once). A new move
 * drops the clicks of the one before. The landings before the last sound only
 * while `stillMoving()` holds (the board was not redrawn under the marble); the
 * last one, the move arriving, always sounds.
 */
export function playChineseCheckersMoveSounds(
  timesMs: readonly number[],
  stillMoving: () => boolean,
  deps: ChineseCheckersSoundDeps = defaultDeps,
): void {
  cancelChineseCheckersMoveSounds();
  pendingDeps = deps;
  timesMs.forEach((ms, index) => {
    const last = index === timesMs.length - 1;
    const click = () => {
      if (last || stillMoving()) deps.play('move');
    };
    if (ms <= 0) {
      click();
      return;
    }
    pendingClicks.push(deps.schedule(click, ms));
  });
}

export function resetChineseCheckersSoundState(): void {
  cancelChineseCheckersMoveSounds();
  lastView = null;
  lastTerminalKey = null;
}

/** The seated player's result, keyed by move so one game end sounds once. Pure. */
export function chineseCheckersTerminalSoundKey(
  view: ChineseCheckersPlayerView | null,
  seat: Seat,
): string | null {
  if (view?.status.type !== 'finished') return null;
  if (seat !== 'red' && seat !== 'blue') return null;
  if (view.status.winner === null) return `draw:${view.moveNumber}`;
  return view.status.winner === seat ? `win:${view.moveNumber}` : `lose:${view.moveNumber}`;
}

/**
 * After each applied frame: the win, loss or draw sound when the game has just
 * ended for a seated player. The first frame (a load or a remount, finished
 * games included) only records where the room stands.
 */
export function maybePlayChineseCheckersTerminalSound(
  view: ChineseCheckersPlayerView | null,
  seat: Seat,
  playPlan: typeof playTerminalPlan = playTerminalPlan,
): void {
  const terminal = chineseCheckersTerminalSoundKey(view, seat);
  if (lastView === null) {
    lastView = view;
    lastTerminalKey = terminal;
    return;
  }
  lastView = view;
  if (!terminal || terminal === lastTerminalKey) return;
  lastTerminalKey = terminal;
  // Nothing is captured, so no king-fall sting: the plain result sound.
  playPlan(
    terminal.startsWith('win') ? 'win' : terminal.startsWith('draw') ? 'draw' : 'lose',
    null,
  );
}
