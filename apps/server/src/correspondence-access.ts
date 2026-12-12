import { ffqBanqiAdmits } from './ffq-banqi-access.js';
import { goAdmits } from './go-access.js';
import type { UserAccount } from './persistence.js';
import * as persistence from './persistence.js';
import { getPool } from './persistence-db.js';
import { threeKingdomsBanqiAdmits } from './three-kingdoms-banqi-access.js';
import { correspondenceTenantForSpecId } from './variant-tenant/registry.js';

// Decided 2026-11-15 (#994): signed-in FFQ live players may also play
// correspondence, rated in its own pool since 2026-12-12. Insider read privileges remain separate; TK admins may test
// while its public flag is off. Go 9x9 (#1231) has the same gate.
export async function mayPlayCorrespondence(
  user: UserAccount | null,
  specId: string,
): Promise<boolean> {
  if (!user || !correspondenceTenantForSpecId(specId)) return false;
  switch (specId) {
    case 'ffq-banqi':
      return ffqBanqiAdmits(user);
    case 'three-kingdoms-banqi':
      return threeKingdomsBanqiAdmits(user);
    case 'go':
      return goAdmits(user);
    default: {
      const tenant = correspondenceTenantForSpecId(specId);
      return !!tenant?.enabled() && (await persistence.mayPlayVariant(user, specId));
    }
  }
}

export async function mayPlayCorrespondenceByUserId(
  userId: string,
  specId: string,
): Promise<boolean> {
  if (!correspondenceTenantForSpecId(specId)) return false;
  const roleGate = ROLE_GATED_ADMITS.get(specId);
  if (!roleGate) return persistence.mayPlayVariantByUserId(userId, specId);
  const result = await getPool().query<Pick<UserAccount, 'accountRole'>>(
    `SELECT account_role AS "accountRole" FROM users WHERE id = $1 AND closed_at IS NULL`,
    [userId],
  );
  const account = result.rows[0];
  if (!account) return false;
  return roleGate(account);
}

// The specs whose correspondence gate reads the account role, not a variant grant.
const ROLE_GATED_ADMITS: ReadonlyMap<
  string,
  (account: Pick<UserAccount, 'accountRole'>) => boolean
> = new Map([
  ['ffq-banqi', ffqBanqiAdmits],
  ['three-kingdoms-banqi', threeKingdomsBanqiAdmits],
  ['go', goAdmits],
]);
