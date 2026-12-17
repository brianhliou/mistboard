import { describe, expect, it } from 'vitest';
import { ensureLocaleCatalog } from '../i18n/catalog.js';
import type { DecisionMoveInfo } from './analysis-marks.js';
import { choiceGapText, englishOrdinal } from './choice-gap.js';

type Info = Pick<DecisionMoveInfo, 'playedRank' | 'candidates'>;

function info(playedRank: number | null, wins: number[], playedIndex: number): Info {
  return {
    playedRank,
    candidates: wins.map((win, index) => ({
      label: `m${index}`,
      win,
      rank: index + 1,
      ...(index === playedIndex ? { played: true } : {}),
    })),
  };
}

describe('choiceGapText', () => {
  it('gives the rank and the gap to best, to one decimal', () => {
    expect(choiceGapText(info(2, [56.3, 53.6, 50.1], 1), 'en')).toBe(
      "Engine's 2nd choice. m0 was best, by 2.7.",
    );
  });

  it('ranks a played move outside the stored top three by the engine rank', () => {
    expect(choiceGapText(info(7, [60, 58, 57, 51.25], 3), 'en')).toBe(
      "Engine's 7th choice. m0 was best, by 8.7.",
    );
  });

  it('floors the gap so it never reads as the 5-point bar it did not reach', () => {
    expect(choiceGapText(info(2, [55, 50.04, 40], 1), 'en')).toBe(
      "Engine's 2nd choice. m0 was best, by 4.9.",
    );
  });

  it('is hidden when the played move was the engine top choice', () => {
    expect(choiceGapText(info(1, [54.2, 50.6, 40.1], 0), 'en')).toBeNull();
  });

  it('is hidden below 2 points, where the engine ranking is search noise', () => {
    expect(choiceGapText(info(2, [54.3, 53.7, 50.1], 1), 'en')).toBeNull();
    expect(choiceGapText(info(3, [54.3, 53.7, 52.31], 2), 'en')).toBeNull();
    // 2.0 exactly shows.
    expect(choiceGapText(info(2, [54.0, 52.0, 50.1], 1), 'en')).toBe(
      "Engine's 2nd choice. m0 was best, by 2.0.",
    );
  });

  it('is hidden with no decision data', () => {
    expect(choiceGapText(undefined, 'en')).toBeNull();
    expect(choiceGapText(null, 'en')).toBeNull();
    expect(choiceGapText({ playedRank: 2 }, 'en')).toBeNull();
    expect(
      choiceGapText({ playedRank: null, candidates: info(2, [50, 40], 1).candidates }, 'en'),
    ).toBeNull();
    // A table without the played row cannot give a gap.
    expect(choiceGapText(info(2, [54, 50], -1), 'en')).toBeNull();
  });

  it('translates to Chinese with a bare rank number', async () => {
    await ensureLocaleCatalog('zh-Hans');
    await ensureLocaleCatalog('zh-Hant');
    expect(choiceGapText(info(2, [56.3, 53.6], 1), 'zh-Hans')).toBe(
      '引擎第 2 选。最佳是 m0，高 2.7。',
    );
    expect(choiceGapText(info(2, [56.3, 53.6], 1), 'zh-Hant')).toBe(
      '引擎第 2 選。最佳是 m0，高 2.7。',
    );
  });
});

describe('englishOrdinal', () => {
  it('handles the teens and the st/nd/rd endings', () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 101, 111].map(englishOrdinal)).toEqual([
      '1st',
      '2nd',
      '3rd',
      '4th',
      '11th',
      '12th',
      '13th',
      '21st',
      '22nd',
      '23rd',
      '101st',
      '111th',
    ]);
  });
});
