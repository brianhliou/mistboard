import { describe, expect, it } from 'vitest';
import { ARTICLE_LANGS, type ArticleLang } from './article-i18n.js';
import { loadArticleI18n } from './article-i18n-runtime.js';
import { scheduledArticleIndexEntry } from './article-index-schedule.js';
import { buildArticlePage, buildRulesIndex, rulesGameName } from './articles.js';
import { articles } from './articles-data.js';
import { t } from './i18n/catalog.js';
import { SUPPORTED_LOCALES } from './i18n/locale.js';

await loadArticleI18n('zh-Hans');

// The rules rail, the /rules tiles, the scheduled index entry and the "Play X"
// button all name the game. They used to cut that name out of the page title,
// so every retitle for search (#1349: "暗棋規則與玩法：大小順序、…") also
// renamed the game, and the button read "下暗棋規則與玩法". These read what a
// visitor sees on every rules page in every language.
const LANGS: (ArticleLang | undefined)[] = [undefined, ...ARTICLE_LANGS];
const rules = articles.filter((article) => article.kind === 'rules');

function labelProblem(label: string): string | null {
  if (label.trim() === '') return 'empty';
  const cjk = /\p{Script=Han}/u.test(label);
  if (cjk ? [...label].length > 12 : label.length > 30) return 'too long';
  if (/規則|规则|玩法|\brules\b|how to play/iu.test(label)) return 'carries page-title words';
  if (/[：:|—–?？]/u.test(label)) return 'carries a separator';
  return null;
}

function gameFromPlayButton(text: string, lang: ArticleLang | undefined): string | null {
  const [prefix = '', suffix = ''] = t('articles.playThisGame', {}, lang ?? 'en').split('{game}');
  if (!text.startsWith(prefix) || !text.endsWith(suffix)) return null;
  return text.slice(prefix.length, text.length - suffix.length);
}

describe('rules game labels', () => {
  it('covers the rules articles', () => {
    expect(rules.length).toBeGreaterThan(5);
  });

  // Builds every rules page in every language: about 3 s here, past the 15 s default
  // on a loaded CI shard (timed out twice on 2026-12-17).
  it('names the game, never a cut of the page title, on every rules surface', () => {
    const problems = new Set<string>();
    const check = (surface: string, where: string, label: string) => {
      const problem = labelProblem(label);
      if (problem) problems.add(`${surface} ${where}: "${label}" (${problem})`);
    };

    for (const lang of LANGS) {
      const where = lang ?? 'en';
      for (const article of rules) {
        const page = buildArticlePage(article.slug, lang);
        for (const button of page.querySelectorAll('.article-play-cta .article-cta')) {
          const game = gameFromPlayButton(button.textContent ?? '', lang);
          if (game !== null) check('play button', `${where} /rules/${article.slug}`, game);
        }
        for (const label of page.querySelectorAll('.article-variant-label')) {
          check('rail', where, label.textContent ?? '');
        }
      }
      for (const label of buildRulesIndex(lang).querySelectorAll('.rules-landing-tile-label')) {
        check('rules tile', where, label.textContent ?? '');
      }
    }

    for (const article of rules) {
      const entry = scheduledArticleIndexEntry(article);
      for (const [locale, localized] of Object.entries(entry?.locales ?? {})) {
        check('index entry', `${locale} /rules/${article.slug}`, localized.title);
      }
    }

    expect([...problems].sort()).toEqual([]);
  }, 60_000);

  it('names banqi as 暗棋 and Banqi, whatever its page title says', () => {
    const banqi = rules.find((article) => article.slug === 'banqi');
    if (!banqi) throw new Error('missing banqi rules page');
    expect(rulesGameName(banqi, 'en')).toBe('Banqi');
    expect(rulesGameName(banqi, 'zh-Hant')).toBe('暗棋');
    expect(rulesGameName(banqi, 'zh-Hans')).toBe('暗棋');
    const retitled = { ...banqi, title: '暗棋規則與玩法：大小順序、炮怎麼吃、能不能連吃' };
    expect(rulesGameName(retitled, 'zh-Hant')).toBe('暗棋');
  });

  it('gives every rules page a name in every locale', () => {
    for (const article of rules) {
      for (const locale of SUPPORTED_LOCALES) {
        expect(
          labelProblem(rulesGameName(article, locale)),
          `${locale} ${article.slug}`,
        ).toBeNull();
      }
    }
  });

  it('fails a label carved from a title', () => {
    expect(labelProblem('暗棋規則與玩法')).not.toBeNull();
    expect(labelProblem('Banqi Rules')).not.toBeNull();
    expect(labelProblem('暗棋規則怎麼玩？大小順序')).not.toBeNull();
    expect(labelProblem('暗棋')).toBeNull();
  });
});
