import {
  BANQI_SPEC_ID,
  DARK_XIANGQI_SPEC_ID,
  type GameSpecId,
  JIEQI_SPEC_ID,
} from '@mistboard/game/game-specs';
import { banqiEnabled, darkXiangqiEnabled, jieqiEnabled } from '../feature-flags.js';
import { webVariantTenantForSpecId } from '../variant-tenant/registry.js';

/** Three games are always on in the registry, so that their old rooms and
 *  replays keep an address, and check their own switch in the live client. */
const OWN_SWITCH: Partial<Record<GameSpecId, () => boolean>> = {
  [DARK_XIANGQI_SPEC_ID]: darkXiangqiEnabled,
  [JIEQI_SPEC_ID]: jieqiEnabled,
  [BANQI_SPEC_ID]: banqiEnabled,
};

/** Whether this build has the game switched on (feature-flags.ts). Off, it can
 *  start nowhere on the site, and its live client draws nothing. */
export function playPageIsOn(gameSpecId: GameSpecId): boolean {
  if (OWN_SWITCH[gameSpecId]?.() === false) return false;
  return webVariantTenantForSpecId(gameSpecId)?.enabled() ?? true;
}
