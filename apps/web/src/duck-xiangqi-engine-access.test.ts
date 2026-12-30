// Misty's Duck Xiangqi level is the one ladder rung a server may lack, so a win
// over the Fairy-Stockfish Level 8 below it names her only once the server has
// said she is there.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  duckXiangqiEngineOptions,
  ladderEngineOffered,
  MISTY_DUCK_XIANGQI_ENGINE_ID as MISTY,
  resetDuckXiangqiRosterForTests,
  setDuckXiangqiEngineOptions,
} from './duck-xiangqi-engine-access.js';
import { loadAppI18nDomains } from './i18n/catalog.js';
import { nextLevelTarget } from './last-finished-game.js';
import { guestBotLadderRow } from './notification-nav.js';
import { resetRuntimeEngineRosterLoadForTests } from './playable-engines-fetch.js';
import { createPostGameBotLadderController } from './postgame-bot-ladder.js';
import { onRuntimeEngineRostersChanged } from './runtime-engine-rosters.js';
import { setResolvedSignedIn } from './signed-in-state.js';

const FSF_8 = 'fairy-stockfish-duck-xiangqi-level-8';
const WIN = {
  roomId: 'duck_1',
  gameSpecId: 'duck-xiangqi',
  mode: 'pve' as const,
  won: true,
  engineId: FSF_8,
};

beforeAll(async () => {
  await loadAppI18nDomains();
});
beforeEach(() => {
  resetDuckXiangqiRosterForTests();
  resetRuntimeEngineRosterLoadForTests();
  setResolvedSignedIn(false);
});
afterEach(() => {
  resetDuckXiangqiRosterForTests();
  setResolvedSignedIn(undefined);
  vi.unstubAllGlobals();
});

describe('the Duck Xiangqi roster', () => {
  it('is the Fairy-Stockfish ladder until the server lists Misty, and tells listeners once', () => {
    const changed = vi.fn();
    const stop = onRuntimeEngineRostersChanged(changed);
    expect(duckXiangqiEngineOptions().map(({ id }) => id)).not.toContain(MISTY);
    setDuckXiangqiEngineOptions([]);
    expect(changed).not.toHaveBeenCalled();
    setDuckXiangqiEngineOptions([{ id: MISTY }]);
    setDuckXiangqiEngineOptions([{ id: MISTY }]);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(duckXiangqiEngineOptions()).toHaveLength(9);
    stop();
  });

  it('never holds back any other engine', () => {
    expect(ladderEngineOffered(FSF_8)).toBe(true);
    expect(ladderEngineOffered('pikafish-xiangqi-level-8')).toBe(true);
    expect(ladderEngineOffered(MISTY)).toBe(false);
  });
});

describe('the next bot after Fairy-Stockfish Level 8', () => {
  it('is Misty on the homepage and in the guest bell only where she is installed', () => {
    const row = () =>
      guestBotLadderRow({ gameSpecId: 'duck-xiangqi', rungIndex: 7, seen: false, at: 1 });
    setDuckXiangqiEngineOptions([]);
    expect(nextLevelTarget(WIN)).toBeNull();
    expect(row()?.href).not.toContain('engineId=');
    expect(row()?.detail).toBeUndefined();
    setDuckXiangqiEngineOptions([{ id: MISTY }]);
    expect(nextLevelTarget(WIN)?.engineId).toBe(MISTY);
    expect(row()?.href).toContain(`engineId=${MISTY}`);
  });

  it.each([
    { installed: true, engines: [{ id: MISTY }] },
    { installed: false, engines: [] },
  ])(
    'after a game asks the server first (installed: $installed)',
    async ({ installed, engines }) => {
      const fetchSpy = vi.fn(async () => Response.json({ duckXiangqiEngines: engines }));
      vi.stubGlobal('fetch', fetchSpy);
      const controller = createPostGameBotLadderController();
      const onChange = vi.fn();
      const input = {
        roomId: 'duck_1',
        variant: 'duck-xiangqi',
        mode: 'pve',
        seated: true,
        playerWon: true,
        engineId: FSF_8,
        buildChallengeBody: (engineId: string) => ({ mode: 'pve', engineId }),
        postRoom: vi.fn(async () => Response.json({})),
        onChange,
      };
      expect(controller.build(input).nextBotButton).toBeNull();
      controller.build(input);
      await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(onChange).toHaveBeenCalledTimes(installed ? 1 : 0);
      expect(controller.build(input).nextBotButton?.textContent ?? null).toBe(
        installed ? 'Challenge Misty Level 8 →' : null,
      );
    },
  );
});
