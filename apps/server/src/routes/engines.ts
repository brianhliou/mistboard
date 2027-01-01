import type { IncomingMessage, ServerResponse } from 'node:http';
import { currentAccountUser } from '../account-session.js';
import { BANQI_PLAYABLE_ENGINES, banqiEngineAvailable } from '../banqi-engine.js';
import {
  MISTY_DUCK_PLAYABLE_ENGINES,
  mistyDuckEngineAvailable,
} from '../duck-xiangqi-misty-engine.js';
import { playableLiveEngines } from './../engine-registry.js';
import { ffqBanqiAdmits } from '../ffq-banqi-access.js';
import {
  FFQ_BANQI_PLAYABLE_ENGINES,
  ffqBanqiEngineAvailable,
  ffqBanqiEngineDisplayName,
  isFFQBanqiEngineClientId,
} from '../ffq-banqi-engine.js';
import { prewakeFogEngine } from '../internal-engine-client.js';
import {
  isJungleFlipEngineClientId,
  JUNGLE_FLIP_PLAYABLE_ENGINES,
  jungleFlipEngineAvailable,
} from '../jungle-flip-engine.js';
import {
  isJunglePlayableEngineClientId,
  JUNGLE_PLAYABLE_ENGINE_IDS,
  jungleEngineDisplayName,
} from '../server-jungle-engine.js';
import { threeKingdomsBanqiAdmits } from '../three-kingdoms-banqi-access.js';
import {
  isThreeKingdomsBanqiEngineClientId,
  THREE_KINGDOMS_BANQI_PLAYABLE_ENGINES,
  threeKingdomsBanqiEngineAvailable,
  threeKingdomsBanqiEngineDisplayName,
} from '../three-kingdoms-banqi-engine.js';
import { requireMethod, writeJson } from './lib.js';

/** Fog bot setup opened: start waking the fog engine service (internal-engine-client.ts). */
export const FOG_ENGINE_PREWAKE_PATH = '/api/engines/fog/prewake';

export async function tryHandle(
  _ctx: unknown,
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
): Promise<boolean> {
  if (pathname === FOG_ENGINE_PREWAKE_PATH) {
    if (!requireMethod(request, response, 'POST')) return true;
    // Answers at once and carries no data: the wake runs on its own, at most
    // one per idle service however many browsers call this.
    prewakeFogEngine('setup');
    writeJson(response, 202, { ok: true });
    return true;
  }
  if (pathname !== '/api/engines/playable') return false;
  if (!requireMethod(request, response, 'GET')) return true;
  const account = await currentAccountUser(request);
  const admitsTk = threeKingdomsBanqiAdmits(account);
  const ffqBanqiEngines = ffqBanqiAdmits(account)
    ? FFQ_BANQI_PLAYABLE_ENGINES.filter((tier) => ffqBanqiEngineAvailable(tier.id)).map((tier) => ({
        id: tier.id,
        name: ffqBanqiEngineDisplayName(tier.id),
        familyName: 'Misty',
        kind: tier.evaluation === 'random' ? 'builtin' : 'container',
      }))
    : undefined;
  // The ordinary roster is public. Keep TK in its own gated field, including
  // when a local operator adds a TK id to EXTRA_PLAYABLE_ENGINES.
  const engines = playableLiveEngines()
    .filter(
      (engine) =>
        !isThreeKingdomsBanqiEngineClientId(engine.id) && !isFFQBanqiEngineClientId(engine.id),
    )
    .filter(
      (engine) => !isJungleFlipEngineClientId(engine.id) || jungleFlipEngineAvailable(engine.id),
    )
    .map((engine) => ({
      id: engine.id,
      name: engine.name,
      familyName: engine.engineName,
      kind: engine.kind,
    }));
  const threeKingdomsBanqiEngines = admitsTk
    ? THREE_KINGDOMS_BANQI_PLAYABLE_ENGINES.filter((tier) =>
        threeKingdomsBanqiEngineAvailable(tier.id),
      )
        .sort((a, b) => (a.level ?? 0) - (b.level ?? 0))
        .map((tier) => ({
          id: tier.id,
          name: threeKingdomsBanqiEngineDisplayName(tier.id),
          familyName: 'Misty',
          kind: tier.evaluation === 'random' ? 'builtin' : 'container',
        }))
    : undefined;
  const jungleFlipEngines = [...JUNGLE_FLIP_PLAYABLE_ENGINES]
    .filter((tier) => jungleFlipEngineAvailable(tier.id))
    .reverse()
    .map((tier) => ({
      id: tier.id,
      name: `Misty Level ${tier.level}`,
      familyName: 'Misty',
      kind: 'container',
    }));
  const banqiEngines = [...BANQI_PLAYABLE_ENGINES]
    .filter((tier) => banqiEngineAvailable(tier.id))
    .reverse()
    .map((tier) => ({
      id: tier.id,
      name: `Misty Level ${tier.level}`,
      familyName: 'Misty',
      kind: 'container',
    }));
  // The levels a server may lack, not the whole picker: the Fairy-Stockfish
  // levels need no roster. Empty where Misty's binary or net is not installed.
  const duckXiangqiEngines = MISTY_DUCK_PLAYABLE_ENGINES.filter((tier) =>
    mistyDuckEngineAvailable(tier.id),
  ).map((tier) => ({ id: tier.id, name: tier.name, familyName: 'Misty', kind: 'container' }));
  writeJson(
    response,
    200,
    {
      engines,
      ...(ffqBanqiEngines ? { ffqBanqiEngines } : {}),
      banqiEngines,
      jungleFlipEngines,
      duckXiangqiEngines,
      jungleEngines: JUNGLE_PLAYABLE_ENGINE_IDS.filter(isJunglePlayableEngineClientId).map(
        (id) => ({
          id,
          name: jungleEngineDisplayName(id),
          familyName: id === 'katago-jungle' ? 'KataGo' : 'Misty',
          kind: 'container',
        }),
      ),
      ...(threeKingdomsBanqiEngines ? { threeKingdomsBanqiEngines } : {}),
    },
    { 'cache-control': 'private, no-store' },
  );
  return true;
}
