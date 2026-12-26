/**
 * A game's log as the game finally stood.
 *
 * Undo against a bot (variant-tenant/undo.ts) leaves the moves taken back in the
 * stored log under `move-undone`, followed by one `position-restored`. A room
 * that is being played needs that log whole: its length is the next seq. A page
 * about the game wants the game: no trace of a move nobody can see any more, and
 * times that run on as if it had never been played, because clocks are rebuilt
 * from the gaps between moves (web: review/move-clocks.ts).
 *
 * A log without an undo is returned as it came.
 */
export function standingGame<E extends { type: string }>(events: readonly E[]): E[] {
  if (!events.some(({ type }) => type === 'position-restored')) return events as E[];
  const standing: E[] = [];
  // How long the moves taken back so far had lasted.
  let gone = 0;
  let takenBack = false;
  for (const event of events) {
    if (event.type === 'move-undone') {
      takenBack = true;
      continue;
    }
    const at = (event as { at?: number }).at;
    if (event.type === 'position-restored') {
      const last = (standing.at(-1) as { at?: number } | undefined)?.at;
      if (at !== undefined && last !== undefined) gone = Math.max(0, at - last);
      takenBack = false;
      continue;
    }
    // A restart in the middle of what was taken back went with it.
    if (takenBack && (event.type === 'clock-paused' || event.type === 'clock-resumed')) continue;
    standing.push(gone > 0 && at !== undefined ? { ...event, at: at - gone } : event);
  }
  return standing;
}
