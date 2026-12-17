import { beforeEach, describe, expect, it } from 'vitest';
import {
  type LastFinishedGame,
  lastFinishedGame,
  nextLevelTarget,
  rememberFinishedGame,
} from './last-finished-game.js';

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key: string) => values.get(key) ?? null,
    key: (index: number) => [...values.keys()][index] ?? null,
    removeItem: (key: string) => {
      values.delete(key);
    },
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
}

const JIEQI_WIN: LastFinishedGame = {
  roomId: 'jq_1',
  gameSpecId: 'jieqi',
  mode: 'pve',
  won: true,
  engineId: 'pikafish-jieqi-level-2',
  timeControl: { initialMs: 300_000, incrementMs: 5_000 },
};

beforeEach(() => {
  Object.defineProperty(window, 'localStorage', { configurable: true, value: memoryStorage() });
});

describe('nextLevelTarget (#1450)', () => {
  it('after a win with a higher level: the same game and pace against the next rung', () => {
    expect(nextLevelTarget(JIEQI_WIN)).toEqual({
      gameSpecId: 'jieqi',
      engineId: 'pikafish-jieqi-level-3',
      botName: 'Pikafish Level 3',
      beatenBotName: 'Pikafish Level 2',
      timeControl: { initialMs: 300_000, incrementMs: 5_000 },
    });
  });

  it('climbs every ladder by one rung, keeping the pace', () => {
    const cases: Array<[string, string, string, string]> = [
      [
        'xiangqi',
        'fairy-stockfish-xiangqi-level-4',
        'fairy-stockfish-xiangqi-level-5',
        'Fairy-Stockfish Level 5',
      ],
      ['xiangqi', 'fairy-stockfish-xiangqi-level-8', 'pikafish-xiangqi-level-8', 'Pikafish'],
      ['banqi', 'misty-banqi-level-6', 'misty-banqi', 'Misty Level 7'],
      ['gomoku', 'rapfi-level-1', 'rapfi-level-2', 'Rapfi Level 2'],
    ];
    for (const [gameSpecId, engineId, nextEngineId, botName] of cases) {
      const target = nextLevelTarget({ ...JIEQI_WIN, gameSpecId, engineId });
      expect(target, `${gameSpecId} ${engineId}`).toMatchObject({
        gameSpecId,
        engineId: nextEngineId,
        botName,
        timeControl: JIEQI_WIN.timeControl,
      });
    }
  });

  it('resolves a legacy variant alias to its ladder game', () => {
    // Fog chess has one rung, so it never shows; the alias still resolves.
    expect(
      nextLevelTarget({ ...JIEQI_WIN, gameSpecId: 'fog', engineId: 'python-v2-v1.6' }),
    ).toBeNull();
  });

  it('starts without a pace when the room carried none (the server default)', () => {
    const { timeControl: _omit, ...noPace } = JIEQI_WIN;
    const target = nextLevelTarget(noPace);
    expect(target?.engineId).toBe('pikafish-jieqi-level-3');
    expect(target && 'timeControl' in target).toBe(false);
  });

  it.each([
    ['no finished game', null],
    ['a loss or a draw', { ...JIEQI_WIN, won: false }],
    ['a game against a person', { ...JIEQI_WIN, mode: 'pvp', engineId: null }],
    ['a person game even if marked won', { ...JIEQI_WIN, mode: 'pvp' }],
    ['a bot game with no engine', { ...JIEQI_WIN, engineId: null }],
    [
      'an off-ladder bot',
      { ...JIEQI_WIN, gameSpecId: 'xiangqi', engineId: 'fairy-stockfish-xiangqi-worst' },
    ],
    [
      'a variant with no ladder',
      { ...JIEQI_WIN, gameSpecId: 'atomic-xiangqi', engineId: 'fairy-stockfish-atomic-level-1' },
    ],
    ['the top rung', { ...JIEQI_WIN, engineId: 'ab-jchess-jieqi' }],
    [
      'the top rung (Pikafish xiangqi)',
      { ...JIEQI_WIN, gameSpecId: 'xiangqi', engineId: 'pikafish-xiangqi-level-8' },
    ],
    [
      'a single-rung ladder',
      { ...JIEQI_WIN, gameSpecId: 'xiangqi-mahjong', engineId: 'misty-xiangqi-mahjong' },
    ],
  ] as Array<[string, LastFinishedGame | null]>)('hides after %s', (_label, game) => {
    expect(nextLevelTarget(game)).toBeNull();
  });
});

describe('last finished game record', () => {
  it('keeps the latest finished game', () => {
    expect(lastFinishedGame()).toBeNull();
    rememberFinishedGame(JIEQI_WIN);
    expect(lastFinishedGame()).toEqual(JIEQI_WIN);
    const loss = { ...JIEQI_WIN, roomId: 'jq_2', won: false };
    rememberFinishedGame(loss);
    expect(lastFinishedGame()).toEqual(loss);
  });

  it('a person game after a bot win replaces it, so the button hides', () => {
    rememberFinishedGame(JIEQI_WIN);
    rememberFinishedGame({
      roomId: 'xq_pvp',
      gameSpecId: 'xiangqi',
      mode: 'pvp',
      won: true,
      engineId: null,
    });
    expect(nextLevelTarget(lastFinishedGame())).toBeNull();
  });

  it('reopening an older finished room does not make it the latest', () => {
    rememberFinishedGame({ ...JIEQI_WIN, roomId: 'old', won: false });
    rememberFinishedGame(JIEQI_WIN);
    // Back to the old room, then a reload of the new one: both rerender.
    rememberFinishedGame({ ...JIEQI_WIN, roomId: 'old', won: false });
    rememberFinishedGame(JIEQI_WIN);
    expect(lastFinishedGame()?.roomId).toBe('jq_1');
    expect(nextLevelTarget(lastFinishedGame())?.engineId).toBe('pikafish-jieqi-level-3');
  });

  it('reads a damaged record as none', () => {
    window.localStorage.setItem('mistboard:last-finished-game', '{"last":{"roomId":7}}');
    expect(lastFinishedGame()).toBeNull();
    window.localStorage.setItem('mistboard:last-finished-game', 'not json');
    expect(lastFinishedGame()).toBeNull();
  });
});
