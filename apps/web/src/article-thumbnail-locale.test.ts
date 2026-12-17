import { describe, expect, it } from 'vitest';
import { loadArticleI18n } from './article-i18n-runtime.js';
import {
  CARD_TEXT_MAX_WIDTH,
  estimateLineWidth,
  type TextCardSpec,
  textCard,
  textCardLines,
} from './articles/text-card.js';
import { renderArticleThumbnail } from './articles.js';
import { type Article, articles } from './articles-data.js';
import type { Locale } from './i18n/locale.js';

const LOCALES: Locale[] = ['en', 'zh-Hans', 'zh-Hant'];
const HAN = /\p{Script=Han}/u;
const LATIN = /\p{Script=Latin}/u;

const cardSvg = (article: Article, locale: Locale): string | null => {
  const thumb = article.thumbnail;
  if (thumb?.kind !== 'svg') return null;
  return typeof thumb.svg === 'function' ? thumb.svg(locale) : thumb.svg;
};

const cardWords = (markup: string) =>
  [...markup.matchAll(/<text\b([^>]*)>([\s\S]*?)<\/text>/g)].map((m) => ({
    text: m[2].replace(/<[^>]+>/g, '').trim(),
    keep: /translate="no"/.test(m[1]),
  }));

// A thumbnail thunk is handed the locale of the page the card sits on, and a
// text card is set wholly in that language (2026-10-03): an English reader saw
// a hanzi eyebrow on every text card and read it as a bug.
// Article renders below call the zh dictionaries synchronously; the page
// mounts await this load before they render (#1352).
await loadArticleI18n('zh-Hans');

describe('text cards are in the page language', () => {
  // The river inscription (楚河 漢界) is board art, drawn on every xiangqi
  // board, one character to a <text>.
  const RIVER = /^[楚河漢汉界\s]+$/u;

  it('no English index card carries hanzi', () => {
    const offenders: string[] = [];
    for (const article of articles) {
      const svg = cardSvg(article, 'en');
      if (!svg) continue;
      for (const { text } of cardWords(svg)) {
        if (HAN.test(text) && !RIVER.test(text)) offenders.push(`${article.slug}: ${text}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  // No post carries a text card since the picture cards (2026-12-17); the
  // builder stays for the next post, so its language rules are pinned on cards
  // built here. 'Pikafish' is in the article dictionary in both scripts.
  const named: TextCardSpec = {
    palette: 'xiangqi',
    eyebrow: 'Pikafish',
    lead: { text: 'KATAGO', name: true },
    tagline: 'Pikafish',
    ariaLabel: 'test',
  };
  const translatable: TextCardSpec = { ...named, lead: 'Pikafish' };

  it('a zh card keeps Latin only for a name marked as one', () => {
    for (const locale of ['zh-Hans', 'zh-Hant'] as Locale[]) {
      const words = cardWords(textCard(named, locale));
      expect(
        words.filter((w) => LATIN.test(w.text) && !w.keep),
        locale,
      ).toEqual([]);
      expect(
        words.some((w) => w.text === 'KATAGO' && w.keep),
        locale,
      ).toBe(true);
    }
  });

  it('names stay as written; translatable leads follow the script', () => {
    const lead = (spec: TextCardSpec, locale: Locale) => cardWords(textCard(spec, locale))[1];
    expect(lead(named, 'zh-Hans')).toEqual({ text: 'KATAGO', keep: true });
    expect(lead(translatable, 'en').text).toBe('Pikafish');
    expect(lead(translatable, 'zh-Hans').text).toBe('皮卡鱼');
    expect(lead(translatable, 'zh-Hant').text).toBe('皮卡魚');
  });

  it('renders the card the locale asks for, not the ambient one', () => {
    const hant = renderArticleThumbnail(
      { kind: 'svg', svg: (locale: Locale) => textCard(translatable, locale) },
      'zh-Hant',
    );
    expect(hant.textContent).toContain('皮卡魚');
    expect(hant.textContent).not.toContain('Pikafish');
  });
});

describe('textCard fitting', () => {
  const spec: TextCardSpec = {
    palette: 'xiangqi',
    eyebrow: 'XIANGQI',
    lead: 'WORLD TITLE',
    tagline: 'AND WHY IT IS NOT THE HARDER ONE',
    footer: 'SINCE 1990',
    ariaLabel: 'test',
  };

  it('shrinks a line that would run off the card, in every locale', () => {
    for (const locale of LOCALES) {
      for (const line of textCardLines(spec, locale)) {
        expect(
          estimateLineWidth(line.text, line.style),
          `${locale} ${line.text}`,
        ).toBeLessThanOrEqual(CARD_TEXT_MAX_WIDTH);
      }
    }
    const tagline = textCardLines(spec, 'en').find((l) => l.role === 'tagline');
    expect(tagline?.style.size).toBeLessThan(15);
  });

  it('leaves a line that fits at its design size', () => {
    const eyebrow = textCardLines(spec, 'en').find((l) => l.role === 'eyebrow');
    expect(eyebrow?.style.size).toBe(20);
  });
});
