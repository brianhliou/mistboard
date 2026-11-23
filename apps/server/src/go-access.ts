// Go admission for creation, socket connections and live payloads (#1231).
// Unlaunched: the runtime flag is the only door, with no admin bypass, so
// the server serves no Go room anywhere the flag is unset.
import { goEnabled } from './feature-flags.js';
import type { UserAccount } from './persistence.js';

export function goAdmits(_accountUser: Pick<UserAccount, 'accountRole'> | null): boolean {
  return goEnabled();
}
