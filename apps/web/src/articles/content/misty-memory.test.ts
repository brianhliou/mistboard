import { describe, expect, it } from 'vitest';
import type { Article } from '../types.js';
import { mistyMemoryArticle } from './misty-memory.js';
import { HEAVY_GAMES, MISTY_MEMORY } from './misty-memory-data.js';

// What a reader sees, without link targets: title, summary, TL;DR, prose and
// table cells.
function readerText(article: Article): string {
  const blocks = [...(article.intro ?? []), ...(article.sections ?? []).flatMap((s) => s.blocks ?? [])];
  const prose = blocks.map((b) => {
    if (b.kind === 'paragraph') return b.text;
    if (b.kind === 'table') return [...b.headers, ...b.rows.flat(), b.caption ?? ''].join(' ');
    return '';
  });
  return [article.title, article.summary, ...(article.tldr ?? []), ...prose]
    .join('\n')
    .replace(/\]\([^)]*\)/g, ']');
}

// Every number token in the text: digits with thousands commas or a decimal
// point kept whole, so "1.7" is one number and "7,017" is one number.
function numbersIn(text: string): string[] {
  return (text.match(/\d+(?:[.,]\d+)*/g) ?? []).map((n) => n.replace(/[.,]$/, ''));
}

// Worked out from the data module here, not through the article, so the two
// are compared rather than one quoted back to itself.
function allowedNumbers(): Set<string> {
  const values: (number | string)[] = [
    ...Object.values(MISTY_MEMORY),
    ...HEAVY_GAMES.flatMap((g) => [g.seed, g.beforeMb, g.afterMb]),
  ];
  return new Set(values.map((v) => (typeof v === 'number' ? v.toLocaleString('en-US') : v)));
}

function strayNumbers(text: string): string[] {
  const allowed = allowedNumbers();
  return numbersIn(text).filter((n) => !allowed.has(n));
}

describe('misty-memory numbers', () => {
  it('states no number the data module does not hold', () => {
    expect(strayNumbers(readerText(mistyMemoryArticle))).toEqual([]);
  });

  it('states the headline numbers', () => {
    const found = new Set(numbersIn(readerText(mistyMemoryArticle)));
    for (const n of [
      MISTY_MEMORY.heaviestBeforeMb,
      MISTY_MEMORY.heaviestAfterMb,
      MISTY_MEMORY.benchGames,
      MISTY_MEMORY.bytesBefore,
      MISTY_MEMORY.bytesAfter,
      MISTY_MEMORY.slowerLowSeconds,
      MISTY_MEMORY.slowerHighSeconds,
    ]) {
      expect(found.has(n.toLocaleString('en-US')), `missing ${n}`).toBe(true);
    }
  });

  it('catches a planted wrong number', () => {
    const planted = `${readerText(mistyMemoryArticle)}\nThe heaviest game reached 7,018 MB and 1.8 GB.`;
    expect(strayNumbers(planted)).toEqual(['7,018', '1.8']);
  });

  it('keeps the headline consistent with the table', () => {
    const heaviest = HEAVY_GAMES.reduce((a, b) => (b.beforeMb > a.beforeMb ? b : a));
    expect(heaviest.beforeMb).toBe(MISTY_MEMORY.heaviestBeforeMb);
    expect(Math.max(...HEAVY_GAMES.map((g) => g.afterMb))).toBe(MISTY_MEMORY.heaviestAfterMb);
    expect(Math.round(MISTY_MEMORY.heaviestBeforeMb / 1000)).toBe(MISTY_MEMORY.headlineBeforeGb);
    expect(HEAVY_GAMES.every((g) => g.afterMb < MISTY_MEMORY.headlineAfterUnderGb * 1000)).toBe(true);
  });
});
