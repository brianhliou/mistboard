// Go admission for creation, socket connections and live payloads (#1231).
// Released to admins only: the spec is hidden and MISTBOARD_GO_ENABLED is off in
// prod, so only admins are admitted, and every other account and guest is
// refused the same way as a disabled variant. The flag opens Go to everyone (a
// dev pair, and prod at the public launch). Listings follow the spec's public
// surface, not the flag (watch-channels.ts).
import { GO_SPEC_ID } from '@mistboard/game';
import { goEnabled } from './feature-flags.js';
import type { UserAccount } from './persistence.js';

// Reserved even when no room exists, like FFQ's ffq_.
export const GO_ROOM_ID_PREFIX = 'go_';

export function goAdmits(accountUser: Pick<UserAccount, 'accountRole'> | null): boolean {
  return goEnabled() || accountUser?.accountRole === 'admin';
}

export function isGoGame(game: { roomId: string; variant?: string; gameSpecId?: string }): boolean {
  return (
    game.roomId.startsWith(GO_ROOM_ID_PREFIX) ||
    game.variant === GO_SPEC_ID ||
    game.gameSpecId === GO_SPEC_ID
  );
}
