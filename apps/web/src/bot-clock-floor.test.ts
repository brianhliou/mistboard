// The web half of the bot clock floor (#1484): no bot surface may offer a clock
// the server refuses for that bot. The server's half, over its own registries
// (apps/server/src/bot-clock-floor.test.ts), plays the clocks out.
import { FFQ_BANQI_LADDER } from '@mistboard/game';
import { engineMoveCost } from '@mistboard/game/engine-move-cost';
import {
  CUSTOM_INCREMENT_STEPS_MS,
  CUSTOM_INITIAL_STEPS_MS,
  defaultEngineTimeControl,
  isAllowedEngineTimeControl,
  TIME_CONTROLS,
} from '@mistboard/game/time-controls';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetFFQBanqiRosterForTests, setFFQBanqiEngineOptions } from './ffq-banqi-access.js';
import { landingBotLadder, rungEngineId } from './landing-bot-policy.js';
import { botPaceFloor } from './landing-pace-sliders.js';
import { allowedTimePresetIds, type LandingGameSpecId } from './landing-play.js';
import { panelBotPaces } from './landing-play-panel.js';
import {
  resetThreeKingdomsBanqiRosterForTests,
  setThreeKingdomsBanqiEngineOptions,
} from './three-kingdoms-banqi-access.js';
import {
  jungleEngineOptions,
  setJungleEngineOptions,
  setJungleFlipEngineOptions,
  type WebTenantEngineOption,
  webVariantTenants,
} from './variant-tenant/registry.js';

type Bot = { gameSpecId: LandingGameSpecId; engineId: string };

const roster = (ids: readonly string[]): WebTenantEngineOption[] =>
  ids.map((id) => ({ id, name: id, familyName: 'Misty', kind: 'container' }));
const THREE_KINGDOMS_IDS = [1, 2, 3, 4, 5, 6, 7, 8].map(
  (level) => `misty-three-kingdoms-banqi-level-${level}`,
);

beforeEach(() => {
  for (const flag of ['JQE', 'FFQ_BANQI', 'THREE_KINGDOMS_BANQI']) {
    vi.stubEnv(`VITE_${flag}_ENABLED`, 'true');
  }
  // The full rosters, as a server with every engine reports them.
  setJungleEngineOptions(jungleEngineOptions(null));
  setJungleFlipEngineOptions(roster(['misty-jungle-flip-level-8']));
  setFFQBanqiEngineOptions(roster(FFQ_BANQI_LADDER.map((rung) => rung.id)));
  setThreeKingdomsBanqiEngineOptions(roster(THREE_KINGDOMS_IDS));
});

afterEach(() => {
  vi.unstubAllEnvs();
  setJungleFlipEngineOptions([]);
  resetFFQBanqiRosterForTests();
  resetThreeKingdomsBanqiRosterForTests();
});

/** Every bot the setup window lists: the tenants' own rosters, and Fog Chess. */
const setupBots = (): Bot[] => [
  { gameSpecId: 'dark-chess', engineId: 'python-v2-v1.6' },
  ...webVariantTenants().flatMap(({ gameSpecId, landing }) =>
    (landing?.engineOptions ?? []).map(({ id }) => ({
      gameSpecId: gameSpecId as LandingGameSpecId,
      engineId: id,
    })),
  ),
];

/** What the setup window gets wrong for these bots; empty when it is right. */
function pickerProblems(bots: readonly Bot[]): string[] {
  return bots.flatMap(({ gameSpecId, engineId }) => {
    if (!engineMoveCost(engineId)) return [`${engineId}: no measured move cost`];
    const allows = (tc: { initialMs: number; incrementMs: number }) =>
      isAllowedEngineTimeControl(gameSpecId, tc, engineId);
    const problems: string[] = [];
    const offered = allowedTimePresetIds(gameSpecId, false, 'pve', engineId);
    for (const tc of TIME_CONTROLS) {
      if (offered.has(tc.id) && !allows(tc)) problems.push(`${engineId}: offers ${tc.label}`);
    }
    if (!offered.has(defaultEngineTimeControl(gameSpecId).id)) {
      problems.push(`${engineId}: does not offer its default`);
    }
    // A Fog bot has no custom clock (landing-pace-sliders.test.ts).
    if (gameSpecId === 'dark-chess' || gameSpecId === 'dark-xiangqi') return problems;
    for (const initialMs of CUSTOM_INITIAL_STEPS_MS) {
      const floor = botPaceFloor({ gameSpecId, engineId, name: engineId }, initialMs, 'en');
      for (const incrementMs of CUSTOM_INCREMENT_STEPS_MS) {
        const shown = Math.max(incrementMs, floor?.incrementMs ?? 0);
        if (!allows({ initialMs, incrementMs: shown })) {
          problems.push(`${engineId}: shows ${initialMs / 60_000}+${shown / 1_000}`);
        }
        // Never higher than it has to be, either.
        if (shown !== incrementMs && allows({ initialMs, incrementMs })) {
          problems.push(`${engineId}: hides ${initialMs / 60_000}+${incrementMs / 1_000}`);
        }
      }
    }
    return problems;
  });
}

describe('the clocks bots are offered', () => {
  it('are ones each bot in the setup window can play out', () => {
    const bots = setupBots();
    // Every variant the window can start a bot game on lists its bots here.
    const listed = new Set(bots.map((bot) => bot.gameSpecId));
    const missing = webVariantTenants().filter(
      ({ gameSpecId, landing }) =>
        landing &&
        (landing.modes?.includes('pve') ?? true) &&
        !listed.has(gameSpecId as LandingGameSpecId),
    );
    expect(missing.map((tenant) => tenant.gameSpecId)).toEqual([]);
    expect(pickerProblems(bots)).toEqual([]);
  });

  it('are caught when a new bot has no measured cost', () => {
    expect(pickerProblems([{ gameSpecId: 'xiangqi', engineId: 'planted-slow-bot' }])).toEqual([
      'planted-slow-bot: no measured move cost',
    ]);
  });

  it('are ones each level on the home panel can play out', () => {
    const problems: string[] = [];
    let rungs = 0;
    const everyBot = new Set(['katago', 'ab-jchess', 'jqe', 'pikafish']);
    const everyEngine = new Set(setupBots().map((bot) => bot.engineId));
    for (const gameSpecId of new Set(setupBots().map((bot) => bot.gameSpecId))) {
      for (const rung of landingBotLadder(gameSpecId, everyBot, everyEngine)) {
        rungs += 1;
        const engineId = rungEngineId(gameSpecId, rung);
        const { ids, defaultId } = panelBotPaces(gameSpecId, rung);
        if (defaultId !== defaultEngineTimeControl(gameSpecId).id) {
          problems.push(`${engineId}: default ${defaultId}`);
        }
        // The bare Misty profile is the engine its variant has always had.
        if (engineId !== 'misty' && !engineMoveCost(engineId!)) {
          problems.push(`${engineId}: no measured move cost`);
        }
        for (const id of ids) {
          const tc = TIME_CONTROLS.find((spec) => spec.id === id)!;
          if (!isAllowedEngineTimeControl(gameSpecId, tc, engineId)) {
            problems.push(`${engineId}: offers ${id}`);
          }
        }
      }
    }
    expect(rungs).toBeGreaterThan(60);
    expect(problems).toEqual([]);
  });
});
