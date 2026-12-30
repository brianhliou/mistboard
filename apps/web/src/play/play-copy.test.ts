import { PLAY_PAGES, type PlayPage } from '@mistboard/game/play-pages';
import { describe, expect, it } from 'vitest';
import { SUPPORTED_LOCALES } from '../i18n/locale.js';
import { landingBotLadder } from '../landing-bot-policy.js';
import { seoMetaLengthProblems } from '../seo-meta-length.js';
import { loadPlayCopy } from './play-assets.js';
import { startingRung } from './play-bots.js';
import { type PlayCopy, taglineFor } from './play-copy.js';
import { PLAY_INDEX_COPY } from './play-index-copy.js';

const pages: { path: string; page: PlayPage; locale: string; copy: PlayCopy }[] = [];
for (const page of PLAY_PAGES) {
  const all = await loadPlayCopy(page);
  for (const locale of SUPPORTED_LOCALES) {
    const prefix = locale === 'en' ? '' : `/${locale.toLowerCase()}`;
    pages.push({ path: `${prefix}/play/${page.slug}`, page, locale, copy: all[locale] });
  }
}

const words = (copy: PlayCopy): string[] => [
  copy.title,
  copy.description,
  copy.h1,
  copy.tagline,
  ...copy.sections.flatMap(({ heading, body = [], list = [] }) => [heading, ...body, ...list]),
  ...copy.faq.flatMap(({ q, a }) => [q, a]),
];

const DIGITS: Record<string, number> = { seven: 7, eight: 8, 七: 7, 八: 8 };

/** Numbers of levels the words claim, the highest level they name in a range,
 *  and the level they say you start on. */
function levelClaims(copy: PlayCopy): { counts: number[]; upTo: number[]; starts: number[] } {
  const text = words(copy).join('\n');
  return {
    counts: [
      ...[...text.matchAll(/\b(seven|eight) levels/gi)].map((m) => DIGITS[m[1]!.toLowerCase()]!),
      ...[...text.matchAll(/([七八])[档檔]/g)].map((m) => DIGITS[m[1]!]!),
    ],
    upTo: [
      ...[...text.matchAll(/\blevels? \d to (\d)/gi)].map((m) => Number(m[1])),
      ...[...text.matchAll(/\d 到 (\d) [级級]/g)].map((m) => Number(m[1])),
    ],
    starts: [
      ...[...text.matchAll(/\bstarts? on level (\d)/g)].map((m) => Number(m[1])),
      ...[...text.matchAll(/[从從]第 (\d) [级級][开開]始/g)].map((m) => Number(m[1])),
    ],
  };
}

/** Every level the site has for a game: a server that can seat all of them. */
const EVERY = { has: () => true } as unknown as ReadonlySet<string>;
const wholeLadder = (page: PlayPage) => landingBotLadder(page.gameSpecId, EVERY, EVERY);

const levelOf = (name: string): number | null => Number(/Level (\d+)$/.exec(name)?.[1]) || null;

describe('the words of the play pages', () => {
  it('have titles and descriptions a search result shows whole', () => {
    expect(pages.flatMap(({ path, copy }) => seoMetaLengthProblems(path, copy))).toEqual([]);
    expect(
      SUPPORTED_LOCALES.flatMap((locale) =>
        seoMetaLengthProblems(`/play ${locale}`, PLAY_INDEX_COPY[locale]),
      ),
    ).toEqual([]);
  });

  // The server's sitemap test leaves these routes to this one.
  it('give every address its own title and description', () => {
    const all = [
      ...pages.map(({ copy }) => copy),
      ...SUPPORTED_LOCALES.map((locale) => PLAY_INDEX_COPY[locale]),
    ];
    expect(all).toHaveLength(48);
    expect(new Set(all.map(({ title }) => title)).size).toBe(48);
    expect(new Set(all.map(({ description }) => description)).size).toBe(48);
  });

  // A page that swaps the game's name into shared sentences is a doorway page.
  it('are written for one game each', () => {
    for (const locale of SUPPORTED_LOCALES) {
      const seen = new Map<string, string>();
      for (const entry of pages.filter((candidate) => candidate.locale === locale)) {
        for (const text of entry.copy.sections.flatMap(({ body = [], list = [] }) => [
          ...body,
          ...list,
        ])) {
          expect(seen.get(text), `${entry.path}: "${text}"`).toBeUndefined();
          seen.set(text, entry.path);
        }
      }
    }
  });

  it('use no em dashes', () => {
    for (const { path, copy } of pages) expect(words(copy).join('\n'), path).not.toMatch(/—/);
  });

  // Characters a machine conversion from Simplified gets wrong.
  it('are written in Traditional characters throughout', () => {
    for (const { path, locale, copy } of pages) {
      if (locale === 'zh-Hant') expect(words(copy).join('\n'), path).not.toMatch(/里|瞭(?![解望])/);
    }
  });

  it('state the levels the game has', () => {
    let claims = 0;
    for (const { path, page, copy } of pages) {
      const ladder = wholeLadder(page);
      // Distinct levels: Duck Xiangqi has two level 8s, Fairy-Stockfish's and Misty's.
      const numbered = new Set(ladder.map(({ name }) => levelOf(name)).filter(Boolean)).size;
      const { counts, upTo, starts } = levelClaims(copy);
      for (const count of counts) expect([numbered, ladder.length], path).toContain(count);
      // Pages that name ranges name every one, so the last ends the ladder.
      if (upTo.length > 0) expect(Math.max(...upTo), path).toBe(numbered);
      for (const start of starts) {
        expect(levelOf(ladder[startingRung(page.gameSpecId, ladder)]!.name), path).toBe(start);
      }
      claims += counts.length + upTo.length + starts.length;
    }
    // The patterns above still find the sentences they are written for.
    expect(claims).toBeGreaterThan(50);
  });

  it('reads the level claims it is meant to check', () => {
    const copy = {
      ...pages[0]!.copy,
      faq: [
        {
          q: 'Eight levels?',
          a: 'You start on level 9. Levels 2 to 6. 电脑有七档难度，默认从第 3 级开始。',
        },
      ],
      sections: [],
      description: '',
    };
    expect(levelClaims(copy)).toEqual({ counts: [8, 7], upTo: [6], starts: [9, 3] });
  });
});

describe('the line under the heading', () => {
  const lines = [
    ...pages.map(({ path, copy }) => [path, copy.tagline] as const),
    ...SUPPORTED_LOCALES.map(
      (locale) => [`/play ${locale}`, PLAY_INDEX_COPY[locale].tagline] as const,
    ),
  ];
  it.each(lines)('%s does not tell an account holder they need no account', (_, tagline) => {
    const line = taglineFor(tagline, true);
    expect(line).not.toMatch(/sign-up|注册|註冊/);
    expect(line.length).toBeGreaterThan(5);
    expect(taglineFor(tagline, false)).toBe(tagline);
  });
});
