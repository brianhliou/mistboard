/**
 * One rule for "this finished game is really an engine failure", shared by every
 * game-summary builder (the generic tenant builder, fog xiangqi's own builder,
 * and the legacy room-manager builder) so they cannot disagree about it.
 *
 * Why the rule can be this simple: an engine seat can never forfeit by
 * disconnect. `forfeitingSeat` (room-manager.ts) and `tenantForfeitingSeat`
 * (variant-tenant/lifecycle.ts) both treat the engine seat as always present,
 * so the only route to a forfeit charged to an engine is the explicit
 * forfeitEngineOnFailure / forfeitDarkXiangqiEngine call. Every abandonment
 * charged to an engine is therefore an engine failure by construction.
 *
 * What the row says depends on who was playing:
 *
 * - A person against a bot: the bot lost and the person won (decided
 *   2027-01-01, replacing the #296 rule that voided the game). The row is a
 *   completed game with the person's win, and its termination is
 *   'engine-failure' instead of 'abandonment', so the page can say what
 *   happened and every failure count can still find the game. It says nothing
 *   about strength, so queries that measure who is stronger leave it out with
 *   botFailedToMove (persistence-counted-games.ts).
 * - A bot against a bot: still an abort with no result. Those games feed
 *   ratings, and a failure is not a game one engine won.
 *
 * The kernel still finishes the room as an abandonment, which is what live
 * clients need in order to see the game end. This only changes the ROW.
 */
import type { GameMode, GameTermination } from './persistence-game-lifecycle.js';
import type { GameSummary } from './persistence-games.js';

/** games.aborted_reason on an engine failure that voids the game. */
export const ENGINE_FAILURE_ABORTED_REASON = 'pve engine failed to move';

const ENGINE_FAILURE_TERMINATION = 'engine-failure' satisfies GameTermination;

/**
 * The summary fields an engine failure overrides, to spread over the ordinary
 * ones; empty when the finish is a real result.
 *
 * Fails closed: with no engine seat, no winner (a draw), or any reason other
 * than abandonment, this is a genuine result and the caller records it as one.
 */
export function engineFailureOutcome(args: {
  mode: GameMode;
  /** Seat the engine occupies, or null for a human-vs-human room. */
  engineSeat: string | null;
  /** Seat that won, or null/undefined for a draw. */
  winner: string | null | undefined;
  /** Kernel end reason for the finish. */
  reason: string;
}): Partial<Pick<GameSummary, 'termination' | 'abortedAs'>> {
  if (args.reason !== 'abandonment') return {};
  if (args.engineSeat === null) return {};
  // A draw is not a forfeit, and a human who abandoned against a bot really did
  // abandon: only the engine LOSING by abandonment is an engine failure.
  if (!args.winner || args.winner === args.engineSeat) return {};
  if (args.mode === 'pve') return { termination: ENGINE_FAILURE_TERMINATION };
  return {
    abortedAs: {
      termination: ENGINE_FAILURE_TERMINATION,
      abortedReason: ENGINE_FAILURE_ABORTED_REASON,
    },
  };
}

/**
 * Whether a stored row's termination is the one its event log ends with. The
 * log of a game the bot failed in says 'abandonment' and its row says
 * 'engine-failure', so a reader that checks the row against the log allows
 * that one pair and no other.
 */
export function terminationMatchesLog(stored: string, fromLog: string): boolean {
  return stored === fromLog || (stored === ENGINE_FAILURE_TERMINATION && fromLog === 'abandonment');
}
