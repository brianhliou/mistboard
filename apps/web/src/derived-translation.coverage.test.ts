// The completeness gate for content-language translations.
//
// derived-translation.ts lets an untranslated string fall through as English on
// purpose, so an English edit shows up as visible English rather than silently
// vanishing. That is only a safe default if something counts the fall-throughs:
// `untranslatedStrings` documents empty as the contract a finished translation
// has to meet, and until now nothing asserted it, so a page could ship half
// English and every suite stayed green.
import { describe, expect, it } from 'vitest';
import { CHOI_CO_TUONG_VOI_MAY_VI } from './articles/content/choi-co-tuong-voi-may.js';
import { CO_UP_VI } from './articles/content/co-up.js';
import { jieqiOpeningsArticle } from './articles/content/jieqi-openings.js';
import { jieqiPlatformArticle } from './articles/content/jieqi-platform.js';
import { KHAI_CUOC_CO_UP_VI } from './articles/content/khai-cuoc-co-up.js';
import { laiLyHuynhArticle } from './articles/content/lai-ly-huynh.js';
import { LAI_LY_HUYNH_CO_TUONG_VI } from './articles/content/lai-ly-huynh-co-tuong.js';
import { LUAT_CO_TUONG_VI } from './articles/content/luat-co-tuong.js';
import { MANH_PHON_DUE_CO_TUONG_VI } from './articles/content/manh-phon-due-co-tuong.js';
import { mengFanruiArticle } from './articles/content/meng-fanrui.js';
import { pikafishArticle } from './articles/content/pikafish.js';
import { REGRAS_DO_XADREZ_CHINES_PT } from './articles/content/regras-do-xadrez-chines.js';
import { TAN_CUOC_CO_TUONG_VI } from './articles/content/tan-cuoc-co-tuong.js';
import { XADREZ_CHINES_CONTRA_O_COMPUTADOR_PT } from './articles/content/xadrez-chines-contra-o-computador.js';
import { xiangqiArticle } from './articles/content/xiangqi.js';
import { xiangqiEndgamesArticle } from './articles/content/xiangqi-endgames.js';
import { untranslatedStrings } from './articles/derived-translation.js';
import { buildArticlePage } from './articles.js';
import { articles } from './articles-data.js';

const DERIVED = [
  { slug: 'co-up', lang: 'vi', source: jieqiPlatformArticle, dict: CO_UP_VI },
  { slug: 'khai-cuoc-co-up', lang: 'vi', source: jieqiOpeningsArticle, dict: KHAI_CUOC_CO_UP_VI },
  {
    slug: 'choi-co-tuong-voi-may',
    lang: 'vi',
    source: pikafishArticle,
    dict: CHOI_CO_TUONG_VOI_MAY_VI,
  },
  {
    slug: 'lai-ly-huynh-co-tuong',
    lang: 'vi',
    source: laiLyHuynhArticle,
    dict: LAI_LY_HUYNH_CO_TUONG_VI,
  },
  { slug: 'luat-co-tuong', lang: 'vi', source: xiangqiArticle, dict: LUAT_CO_TUONG_VI },
  {
    slug: 'tan-cuoc-co-tuong',
    lang: 'vi',
    source: xiangqiEndgamesArticle,
    dict: TAN_CUOC_CO_TUONG_VI,
  },
  {
    slug: 'manh-phon-due-co-tuong',
    lang: 'vi',
    source: mengFanruiArticle,
    dict: MANH_PHON_DUE_CO_TUONG_VI,
  },
  {
    slug: 'regras-do-xadrez-chines',
    lang: 'pt',
    source: xiangqiArticle,
    dict: REGRAS_DO_XADREZ_CHINES_PT,
  },
  {
    slug: 'xadrez-chines-contra-o-computador',
    lang: 'pt',
    source: pikafishArticle,
    dict: XADREZ_CHINES_CONTRA_O_COMPUTADOR_PT,
  },
];

describe('derived translations', () => {
  for (const { slug, source, dict } of DERIVED) {
    it(`${slug} translates every readable string in ${source.slug}`, () => {
      const missing = untranslatedStrings(source, dict);
      expect(
        missing,
        `${slug} would render ${missing.length} English string(s):\n${missing.map((s) => `  - ${s.slice(0, 90)}`).join('\n')}`,
      ).toEqual([]);
    });
  }
});

// The footer ring is the only editorial exit a translated page has, because a
// page with `sourceLang` is out of the /blog index by design. Pointing it at
// English sends the reader who arrived in Vietnamese back out in English, and
// one of the three cards is this page's own English source. Same for Portuguese.
describe('a translated page keeps its reader in its own language', () => {
  for (const { slug, lang } of DERIVED) {
    it(`${slug} links only to same-language articles in Read next`, () => {
      const page = buildArticlePage(slug);
      const hrefs = [...page.querySelectorAll('.article-footer-list a')].map((a) =>
        a.getAttribute('href'),
      );
      expect(hrefs.length).toBeGreaterThan(0);
      const foreign = hrefs.filter((href) => {
        const target = articles.find((a) => href?.endsWith(`/blog/${a.slug}`));
        return target?.sourceLang !== lang;
      });
      expect(foreign, `${slug} sends its reader to ${foreign.join(', ')}`).toEqual([]);
    });
  }
});
