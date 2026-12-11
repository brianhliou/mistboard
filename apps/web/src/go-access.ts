// Go 9x9 entry hint (#1231), the Three Kingdoms banqi shape: the build flag
// opens Go to everyone; with it off, as in prod until the public launch, only an admin is
// offered the table, the setup dialog and the deep link. Cosmetic: the server
// checks the account at create, socket and replay (apps/server/src/go-access.ts),
// so a forged admin hint buys a menu item and a refused room, never a seat.
import { goEnabled } from './feature-flags.js';
import { isLikelyAdmin } from './signed-in-state.js';

export function goOffered(): boolean {
  return goEnabled() || isLikelyAdmin();
}
