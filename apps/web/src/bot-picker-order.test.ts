import { FFQ_BANQI_LADDER } from '@mistboard/game';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  resetDuckXiangqiRosterForTests,
  setDuckXiangqiEngineOptions,
} from './duck-xiangqi-engine-access.js';
import { setFFQBanqiEngineOptions } from './ffq-banqi-access.js';
import { openLandingSetupDialog } from './landing-play.js';
import { setResolvedAdmin } from './signed-in-state.js';
import { setThreeKingdomsBanqiEngineOptions } from './three-kingdoms-banqi-access.js';
import {
  setJungleFlipEngineOptions,
  type WebTenantEngineOption,
  webVariantTenants,
} from './variant-tenant/registry.js';

// The rosters /api/engines/playable sends, in its order: weakest first.
const misty = (id: string, level: number): WebTenantEngineOption => ({
  id,
  name: `Misty Level ${level}`,
  familyName: 'Misty',
  kind: 'container',
});
const FFQ_ROSTER = FFQ_BANQI_LADDER.map((rung) => misty(rung.id, rung.level));
const THREE_KINGDOMS_ROSTER = [1, 2, 3, 4, 5, 6, 7, 8].map((level) =>
  misty(`misty-three-kingdoms-banqi-level-${level}`, level),
);

// The bot a first visit gets. Reordering a list must never move it.
const DEFAULT_BOT: Record<string, string> = {
  'atomic-xiangqi': 'fairy-stockfish-atomic-xiangqi-level-4',
  banqi: 'misty-banqi-level-4',
  'chinese-checkers': 'chinese-checkers-level-1',
  'crazyhouse-xiangqi': 'fairy-stockfish-crazyhouse-xiangqi-level-4',
  'duck-xiangqi': 'fairy-stockfish-duck-xiangqi-level-4',
  'ffq-banqi': 'misty-ffq-banqi-level-4',
  'fortress-xiangqi': 'fairy-stockfish-fortress-xiangqi-level-4',
  go: 'go-bot-level-1',
  gomoku: 'rapfi-level-1',
  jieqi: 'pikafish-jieqi-level-2',
  jungle: 'misty-jungle-classical-level-4',
  'jungle-flip': 'misty-jungle-flip-level-4',
  'three-kingdoms-banqi': 'misty-three-kingdoms-banqi-level-4',
  xiangqi: 'fairy-stockfish-xiangqi-level-2',
};
const ABOVE_THE_LEVELS = ['AB-JChess', 'jqe', 'KataGo', 'Pikafish'];
const BELOW_THE_LEVELS = ['General Blunder'];

function pickerFor(gameSpecId: string): HTMLSelectElement | null {
  openLandingSetupDialog({
    mode: 'pve',
    initialGameSpecId: gameSpecId as never,
    locale: 'en',
  });
  return document.querySelector<HTMLSelectElement>('.landing-engine-select');
}

describe('bot picker order', () => {
  beforeEach(() => {
    window.localStorage?.clear?.();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({})),
    );
    vi.stubEnv('VITE_FFQ_BANQI_ENABLED', 'true');
    setResolvedAdmin(true);
    setFFQBanqiEngineOptions(FFQ_ROSTER);
    setThreeKingdomsBanqiEngineOptions(THREE_KINGDOMS_ROSTER);
    setJungleFlipEngineOptions([misty('misty-jungle-flip-level-8', 8)]);
  });
  afterEach(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    document.body.replaceChildren();
    setFFQBanqiEngineOptions([]);
    setThreeKingdomsBanqiEngineOptions([]);
    setJungleFlipEngineOptions([]);
    resetDuckXiangqiRosterForTests();
    setResolvedAdmin(undefined);
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('adds Misty Level 8 above the Duck Xiangqi ladder when the server has it', () => {
    const names = () => {
      const select = pickerFor('duck-xiangqi')!;
      const shown = [...select.options].map((option) => option.textContent);
      const value = select.value;
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      document.body.replaceChildren();
      return { shown, value };
    };
    const ladder = [8, 7, 6, 5, 4, 3, 2, 1].map((level) => `Fairy-Stockfish Level ${level}`);
    const value = 'fairy-stockfish-duck-xiangqi-level-4';
    setDuckXiangqiEngineOptions([]);
    expect(names()).toEqual({ shown: ladder, value });
    setDuckXiangqiEngineOptions([{ id: 'misty-duck-xiangqi-level-8' }]);
    expect(names()).toEqual({ shown: ['Misty Level 8', ...ladder], value });
  });

  it('lists the strongest level first in every game, with the same default bot', () => {
    const games = webVariantTenants()
      .filter((tenant) => (tenant.landing?.engineOptions?.length ?? 0) > 1)
      .map((tenant) => tenant.gameSpecId as string);
    // A new game with a bot list has to be added above, with its default.
    expect([...games].sort()).toEqual(Object.keys(DEFAULT_BOT).sort());

    for (const game of games) {
      const select = pickerFor(game);
      expect(select, game).not.toBeNull();
      const names = [...select!.options].map((option) => option.textContent ?? '');
      const levels = names.map((name) => Number(/ Level (\d+)$/.exec(name)?.[1] ?? Number.NaN));
      const numbered = levels.filter((level) => !Number.isNaN(level));
      expect(numbered.length, `${game} has no numbered levels`).toBeGreaterThan(1);
      expect(numbered, game).toEqual([...numbered].sort((a, b) => b - a));

      const first = levels.findIndex((level) => !Number.isNaN(level));
      const above = names.slice(0, first);
      const below = names.slice(first + numbered.length);
      expect(
        above.every((name) => ABOVE_THE_LEVELS.includes(name)),
        `${game}: ${above}`,
      ).toBe(true);
      expect(
        below.every((name) => BELOW_THE_LEVELS.includes(name)),
        `${game}: ${below}`,
      ).toBe(true);
      expect(select!.value, game).toBe(DEFAULT_BOT[game]);

      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      document.body.replaceChildren();
    }
  });
});
