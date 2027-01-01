import { afterEach, describe, expect, it, vi } from 'vitest';
import { landingBotLadder } from './landing-bot-policy.js';
import { type BotResults, loadMatchedRung, matchedRung } from './matched-bot.js';

const result = (engineId: string, wins: number, losses: number): BotResults => ({
  engineId,
  wins,
  draws: 0,
  losses,
});
const match = (gameSpecId: string, results: BotResults[], engines: string[] = []) =>
  matchedRung(gameSpecId, landingBotLadder(gameSpecId, undefined, new Set(engines)), results)?.name;

afterEach(() => vi.unstubAllGlobals());

describe('the bot of the right level', () => {
  it('reads the engine ids a finished game stores', () => {
    expect(
      match('xiangqi', [
        result('fairy-stockfish-xiangqi-level-5', 7, 3),
        result('fairy-stockfish-xiangqi-level-6', 4, 6),
        result('pikafish-xiangqi-level-8', 0, 10),
      ]),
    ).toBe('Fairy-Stockfish Level 6');
    expect(
      match('jieqi', [
        result('pikafish-jieqi-level-2', 6, 4),
        result('pikafish-jieqi-strongest', 0, 4),
        result('ab-jchess-jieqi', 0, 10),
      ]),
    ).toBe('Pikafish Level 3');
  });

  it('works for a game whose levels share one bot, and for ids with the game in them', () => {
    expect(match('banqi', [result('misty-banqi-level-4', 6, 4)])).toBe('Misty Level 5');
    // Banqi Level 7 is the engine without a number.
    expect(match('banqi', [result('misty-banqi', 5, 5)])).toBe('Misty Level 7');
    expect(match('duck-xiangqi', [result('fairy-stockfish-duck-xiangqi-level-7', 3, 7)])).toBe(
      'Fairy-Stockfish Level 7',
    );
  });

  it('General Blunder says nothing about a level, and is never the match', () => {
    expect(match('xiangqi', [result('fairy-stockfish-xiangqi-worst', 10, 0)])).toBeUndefined();
    expect(match('xiangqi', [result('fairy-stockfish-xiangqi-level-1', 0, 10)])).toBe(
      'Fairy-Stockfish Level 1',
    );
  });

  it('an engine no longer on the ladder is ignored', () => {
    expect(match('xiangqi', [result('some-old-engine', 0, 10)])).toBeUndefined();
  });

  it('no answer, or a refusal, is no match', async () => {
    const ladder = landingBotLadder('xiangqi');
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('offline')));
    expect(await loadMatchedRung('xiangqi', ladder)).toBeNull();
    vi.stubGlobal('fetch', () => Promise.resolve(new Response('{}', { status: 503 })));
    expect(await loadMatchedRung('xiangqi', ladder)).toBeNull();
    vi.stubGlobal('fetch', () => Promise.resolve(new Response('{}')));
    expect(await loadMatchedRung('xiangqi', ladder)).toBeNull();
  });
});
