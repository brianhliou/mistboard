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
  it('names the top choice when the played move led the ranking', () => {
    expect(choiceGapText(info(1, [54.2, 53.6, 50.1], 0), 'en')).toBe("Engine's top choice");
  });

  it('gives the rank and the gap to best, to one decimal', () => {
    expect(choiceGapText(info(2, [54.3, 53.7, 50.1], 1), 'en')).toBe('2nd choice, 0.6 below best');
  });

  it('ranks a played move outside the stored top three by the engine rank', () => {
    expect(choiceGapText(info(7, [60, 58, 57, 51.25], 3), 'en')).toBe('7th choice, 8.7 below best');
  });

  it('floors the gap so it never reads as the 5-point bar it did not reach', () => {
    expect(choiceGapText(info(2, [55, 50.04, 40], 1), 'en')).toBe('2nd choice, 4.9 below best');
  });

  it('says less than 0.1 when a lower-ranked move is a hair behind', () => {
    expect(choiceGapText(info(2, [54.03, 54.0, 50], 1), 'en')).toBe(
      '2nd choice, less than 0.1 below best',
    );
  });

  it('is hidden with no decision data', () => {
    expect(choiceGapText(undefined, 'en')).toBeNull();
    expect(choiceGapText(null, 'en')).toBeNull();
    expect(choiceGapText({ playedRank: 2 }, 'en')).toBeNull();
    expect(
      choiceGapText({ playedRank: null, candidates: info(1, [5, 4], 0).candidates }, 'en'),
    ).toBeNull();
    // A table without the played row cannot give a gap.
    expect(choiceGapText(info(2, [54, 50], -1), 'en')).toBeNull();
  });

  it('is hidden when every stored candidate is within 0.1 (a decided position)', () => {
    expect(choiceGapText(info(1, [99.98, 99.95, 99.9], 0), 'en')).toBeNull();
    expect(choiceGapText(info(3, [0.05, 0.02, 0.0], 2), 'en')).toBeNull();
    // A forced move: one candidate, nothing to compare.
    expect(choiceGapText(info(1, [42], 0), 'en')).toBeNull();
  });

  it('translates to Chinese with a bare rank number', async () => {
    await ensureLocaleCatalog('zh-Hans');
    await ensureLocaleCatalog('zh-Hant');
    expect(choiceGapText(info(1, [54.2, 53.6], 0), 'zh-Hans')).toBe('引擎首选');
    expect(choiceGapText(info(2, [54.3, 53.7], 1), 'zh-Hans')).toBe('引擎第 2 选，比最佳低 0.6');
    expect(choiceGapText(info(2, [54.3, 53.7], 1), 'zh-Hant')).toBe('引擎第 2 選，比最佳低 0.6');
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
