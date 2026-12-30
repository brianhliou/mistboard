import { FFQ_BANQI_DEFAULT_ENGINE_ID, FFQ_BANQI_LADDER } from '@mistboard/game/ffq-banqi-levels';
import {
  BANQI_SPEC_ID,
  DUCK_XIANGQI_SPEC_ID,
  FFQ_BANQI_SPEC_ID,
  type GameSpecId,
  JUNGLE_FLIP_SPEC_ID,
  JUNGLE_SPEC_ID,
  THREE_KINGDOMS_BANQI_SPEC_ID,
} from '@mistboard/game/game-specs';
import { JUNGLE_CLASSICAL_POLICIES } from '@mistboard/game/jungle-classical-levels';
import type { BotPlayTarget } from '../bot-play.js';
import {
  type LandingBotRosterPlayOptions,
  type LandingBotRung,
  landingBotLadder,
  landingBotLadderIndex,
  landingBotOffer,
  playableBotIdsBySpec,
  pveEngineIdForRememberedPick,
} from '../landing-bot-policy.js';
import { rememberedPveEngine } from '../pve-memory.js';
import { webVariantTenantForSpecId } from '../variant-tenant/registry.js';

// The computer opponents of a play page: the homepage's ladder and its
// starting level, so one game never offers two different line-ups.

/** Games whose levels the server lists by engine id. */
const ENGINE_ROSTER_SPECS: ReadonlySet<string> = new Set([
  BANQI_SPEC_ID,
  JUNGLE_SPEC_ID,
  JUNGLE_FLIP_SPEC_ID,
  THREE_KINGDOMS_BANQI_SPEC_ID,
  FFQ_BANQI_SPEC_ID,
  DUCK_XIANGQI_SPEC_ID,
]);

/** The levels to show before the server has said which it can seat. */
export function firstLadder(gameSpecId: GameSpecId): readonly LandingBotRung[] {
  if (gameSpecId === THREE_KINGDOMS_BANQI_SPEC_ID) {
    // Levels 1-7 need no net file; level 8 waits for the server's list.
    return landingBotLadder(
      gameSpecId,
      undefined,
      new Set(Array.from({ length: 7 }, (_, i) => `misty-three-kingdoms-banqi-level-${i + 1}`)),
    );
  }
  if (gameSpecId === JUNGLE_SPEC_ID) {
    return landingBotLadder(
      gameSpecId,
      undefined,
      new Set([...JUNGLE_CLASSICAL_POLICIES.map(({ id }) => id), 'katago-jungle']),
    );
  }
  if (gameSpecId === FFQ_BANQI_SPEC_ID) {
    return landingBotLadder(
      gameSpecId,
      undefined,
      new Set(FFQ_BANQI_LADDER.map((rung) => rung.id)),
    );
  }
  return landingBotLadder(gameSpecId);
}

/** The levels this server can seat now, or null when it did not answer. */
export async function servedLadder(
  gameSpecId: GameSpecId,
): Promise<readonly LandingBotRung[] | null> {
  const headers = { accept: 'application/json' };
  const [bots, engines] = await Promise.all([
    fetch('/api/bots', { headers })
      .then((r) => (r.ok ? (r.json() as Promise<{ bots?: LandingBotRosterPlayOptions[] }>) : null))
      .catch(() => null),
    ENGINE_ROSTER_SPECS.has(gameSpecId)
      ? fetch('/api/engines/playable', { headers })
          .then((r) => (r.ok ? (r.json() as Promise<Record<string, unknown>>) : null))
          .catch(() => null)
      : null,
  ]);
  if (!bots?.bots || (ENGINE_ROSTER_SPECS.has(gameSpecId) && !engines)) return null;
  // Every roster in the answer; ids are unique across games.
  const engineIds = Object.values(engines ?? {}).flatMap((roster) =>
    Array.isArray(roster)
      ? roster.flatMap((engine: { id?: unknown }) =>
          typeof engine?.id === 'string' ? [engine.id] : [],
        )
      : [],
  );
  const ladder = landingBotLadder(
    gameSpecId,
    playableBotIdsBySpec(bots.bots).get(gameSpecId),
    new Set(engineIds),
  );
  return ladder.length > 0 ? ladder : null;
}

/** Where a level sits, by its bot account or by the engine id the setup dialog
 *  and the site's links use for it. -1 when the ladder has no such level. */
export function rungIndex(
  gameSpecId: GameSpecId,
  ladder: readonly LandingBotRung[],
  id: string | null | undefined,
): number {
  if (!id) return -1;
  const at = landingBotLadderIndex(ladder, id);
  if (at >= 0) return at;
  return ladder.findIndex(
    ({ botId }) => botId && pveEngineIdForRememberedPick(gameSpecId, botId) === id,
  );
}

/** The level a page opens on: the one its link asked for, else the one this
 *  browser last chose for the game, else the game's own starting level. */
export function startingRung(
  gameSpecId: GameSpecId,
  ladder: readonly LandingBotRung[],
  asked: string | null = null,
): number {
  const remembered = rememberedPveEngine(gameSpecId);
  const picks = [
    asked,
    remembered,
    webVariantTenantForSpecId(gameSpecId)?.landing?.defaultEngineId,
    // These two offer their default only once the server has listed the levels.
    gameSpecId === THREE_KINGDOMS_BANQI_SPEC_ID ? 'misty-three-kingdoms-banqi-level-4' : null,
    gameSpecId === FFQ_BANQI_SPEC_ID ? FFQ_BANQI_DEFAULT_ENGINE_ID : null,
    landingBotOffer(gameSpecId, {
      rememberedXiangqiBotId: remembered,
      rememberedJieqiBotId: remembered,
    })?.botId,
  ];
  for (const pick of picks) {
    const at = rungIndex(gameSpecId, ladder, pick);
    if (at >= 0) return at;
  }
  return 0;
}

/** What a new game asks the server for. Several levels can share one bot
 *  account (every Misty level of banqi does), so the engine goes with it: the
 *  account alone would seat its strongest level. */
export function rungTarget(rung: LandingBotRung): BotPlayTarget {
  if (rung.botId) {
    return rung.engineId ? { botId: rung.botId, engineId: rung.engineId } : { botId: rung.botId };
  }
  if (rung.engineId) return { engineId: rung.engineId };
  throw new Error(`Level ${rung.name} names no bot`);
}
