// A finished game against a bot whose engine gave no usable move. The server
// saves it as the person's win with the termination 'engine-failure'
// (engine-failure-abort.ts there), and the finished-game page reads that. The
// live room only ever hears 'abandonment', so the room works it out: an engine
// seat is never charged with leaving, so a bot that lost by abandonment is a
// bot that failed to move. Nothing new is sent for this.
import type { ProfileIdentity } from './profile-link.js';

/** The termination the server saves for these games. */
export const BOT_FAILURE_TERMINATION = 'engine-failure';

export function botFailedToMove<C extends string>(room: {
  mode: string;
  status: { winner: C | null; reason: string };
  /** The viewer's own seat; anything that is not a seat for a spectator. */
  viewerSeat: unknown;
  seatProfiles: Partial<Record<C, ProfileIdentity>>;
}): boolean {
  const { winner, reason } = room.status;
  if (room.mode !== 'pve' || reason !== 'abandonment' || winner === null) return false;
  if (winner === room.viewerSeat) return true;
  // A spectator has no seat to go by: the bot is the seat with a bot profile.
  if (room.seatProfiles[winner]?.botId) return false;
  return Object.values<ProfileIdentity | undefined>(room.seatProfiles).some(
    (profile) => !!profile?.botId,
  );
}
