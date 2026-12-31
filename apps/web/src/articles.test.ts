import { readFileSync } from 'node:fs';
import http from 'node:http';
import { setImmediate } from 'node:timers/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isArticleTranslationPublished, translateArticle } from './article-i18n.js';
import { loadArticleI18n } from './article-i18n-runtime.js';
import { articleProse } from './article-prose.js';
import {
  BANQI_BOARD_W,
  BANQI_ENGINE_THUMBNAIL,
  BANQI_RULES_THUMBNAIL,
} from './articles/diagrams.js';
import { articleIsLive } from './articles/publish-time.js';
import type { XiangqiReplayBlock } from './articles/types.js';
import {
  buildArticleFooter,
  buildArticlePage,
  buildArticlesIndex,
  buildHomeArticleCards,
  buildRulesArticleRailEntries,
  buildRulesIndex,
  HOME_ARTICLE_ROW_SIZE,
  mountArticlePlayLinks,
  renderArticleThumbnail,
  renderBlock,
} from './articles.js';
import { articles, type BilibiliBlock } from './articles-data.js';
import { articleIsNoindex, rulesSlugPublicSurfaceEnabled } from './variant-public-surfaces.js';

const articleStyles = readFileSync('src/articles.css', 'utf8');

// happy-dom's selector caches use WeakRefs. Their targets stay alive until
// the current JS task ends; synchronous tests plus promise-only hooks can
// otherwise retain gigabytes of detached SVG trees across this whole file.
afterEach(() => setImmediate());

// These assertions are about which slugs are curated, how they order, and what
// each card renders. None is about recency, and several name articles from June
// on purpose, so they opt out of the homepage row's age cut rather than being
// rewritten every time the calendar moves past one of them.
const NO_AGE_CUT = { maxAgeDays: Number.POSITIVE_INFINITY };

// Article renders below call the zh dictionaries synchronously; the page
// mounts await this load before they render (#1352).
await loadArticleI18n('zh-Hans');

describe('Jieqi review explanation', () => {
  it('explains grading before the reveal and luck after it, with a worked example', () => {
    const page = buildArticlePage('jieqi-platform');
    const headings = [...page.querySelectorAll('h3')].map((heading) => heading.textContent);
    expect(headings).toEqual(
      expect.arrayContaining(['How the review grades a move', 'How the review measures luck']),
    );
    expect(headings.indexOf('How the review grades a move')).toBeLessThan(
      headings.indexOf('How the review measures luck'),
    );
    const text = page.textContent ?? '';
    for (const explanation of [
      '5 points of winning chance or more',
      'At 10 points it is a mistake, and at 15 a blunder.',
      'weights each one by how many of that piece are left',
      'it never depends on what actually turned over',
      'The die by the piece shows it: teal when the piece was better than average, violet when it was worse, grey when it was close, with more pips for a bigger swing. The move list gives the number, such as +12%.',
      'plus any of your pieces your opponent captured while they were still face-down',
      'Luck averages out to zero over many flips, by design.',
    ]) {
      expect(text).toContain(explanation);
    }
    const list = [...page.querySelectorAll('ul')].find((element) =>
      element.textContent.includes('your winning chance with the piece you actually got'),
    );
    expect([...(list?.querySelectorAll('li') ?? [])].map((item) => item.textContent)).toEqual([
      'your winning chance with the piece you actually got;',
      'the average over every piece you could have got.',
    ]);
    const example = [...page.querySelectorAll('p')].find((paragraph) =>
      paragraph.textContent.startsWith('An example: three pieces'),
    );
    expect(example?.textContent).toContain('(70 + 45 + 45) / 3, about 53');
    expect(example?.textContent).toContain('17 points lucky');
    expect(example?.textContent).toContain('8 points unlucky');
    expect(text.match(/a lucky flip cannot flatter/g)).toHaveLength(1);
    expect(page.querySelector('.article-piece-marks--grades')).not.toBeNull();
    expect(page.querySelector('.article-piece-marks--luck')).not.toBeNull();
    expect(page.querySelector('img[src="/article-thumbs/jieqi-review-marks.png"]')).not.toBeNull();
  });

  for (const [slug, lang, grading, luck, note] of [
    [
      'jieqi-platform',
      'zh-Hans',
      '复盘如何为着法评分',
      '复盘如何衡量运气',
      '揭棋等级机器人和浏览器分析已更新为 Pikafish NNUE，使用以 jqe 标注数据训练的 MIT 许可网络。',
    ],
    [
      'jieqi-platform',
      'zh-Hant',
      '復盤如何為著法評分',
      '復盤如何衡量運氣',
      '揭棋等級機器人和瀏覽器分析已更新為 Pikafish NNUE，使用以 jqe 標註資料訓練的 MIT 授權網路。',
    ],
    [
      'co-up',
      undefined,
      'Cách phần xem lại chấm điểm nước đi',
      'Cách phần xem lại đo may rủi',
      'Đã cập nhật các cấp cờ úp và phân tích trên trình duyệt sang Pikafish NNUE với mạng được huấn luyện bằng nhãn jqe, cấp phép MIT.',
    ],
  ] as const) {
    it(`${slug} ${lang ?? 'vi'} serves the explanation and update note in its language`, () => {
      const page = buildArticlePage(slug, lang);
      const headings = [...page.querySelectorAll('h3')].map((heading) => heading.textContent);
      expect(headings).toEqual(expect.arrayContaining([grading, luck]));
      expect(page.textContent).toContain('(70 + 45 + 45) / 3');
      expect(page.textContent).toContain('+12%');
      expect(page.textContent).toContain(note);
      expect(page.textContent).toContain('AB-JChess');
      expect(page.textContent).not.toContain('your winning chance with the piece you actually got');
      const source = articles.find((article) => article.slug === slug);
      expect(source?.updatedAt).toBe('2026-11-13');
    });
  }
});

describe('Pikafish search intent', () => {
  for (const [lang, name, online, download] of [
    ['zh-Hans', '皮卡鱼', '在线', '下载'],
    ['zh-Hant', '皮卡魚', '線上', '下載'],
  ] as const) {
    it(`${lang}: describes play, analysis and the engine download route in search results`, () => {
      const source = articles.find((article) => article.slug === 'pikafish');
      expect(source).toBeDefined();
      if (!source) return;
      const article = translateArticle(source, lang);
      // #757: the title promises what the page does (play and analyse online);
      // the download route is a link out, so only the description names it.
      for (const text of [article.seoTitle, article.summary]) {
        expect(text).toContain(`${name}象棋`);
        expect(text).toContain(online);
        expect(text).toContain('分析');
      }
      // From 2026-12-30 zh-Hans alone carries the pre-11-22 title again, to see
      // whether Bing moves it back up; zh-Hant is the comparison.
      if (lang === 'zh-Hans') expect(article.seoTitle).toContain(download);
      else expect(article.seoTitle).not.toContain(download);
      expect(article.summary).toContain(download);
    });

    // The game's own page; its language follows the address, English here.
    const play = '/play/xiangqi';

    it(`${lang}: puts the easier levels, the analysis board and the editor in the intro, and ends on play buttons`, () => {
      const page = buildArticlePage('pikafish', lang);
      const intro = page.querySelector('.article-intro');
      const hrefs = [...(intro?.querySelectorAll<HTMLAnchorElement>('a') ?? [])].map((a) =>
        a.getAttribute('href'),
      );
      for (const level of [1, 4, 8]) {
        expect(hrefs).toContain(`${play}?engineId=fairy-stockfish-xiangqi-level-${level}`);
      }
      expect(hrefs).toContain(play);
      expect(hrefs).toContain('/editor/xiangqi');
      expect(hrefs.filter((href) => href === '/analysis/xiangqi').length).toBeGreaterThanOrEqual(2);
      const ctas = [...page.querySelectorAll<HTMLAnchorElement>('.article-cta')];
      expect(ctas.slice(-2).map((a) => a.getAttribute('href'))).toEqual([
        `${play}?engineId=pikafish-xiangqi-level-8`,
        '/analysis/xiangqi',
      ]);
    });

    it(`${lang}: renders play, analysis and official engine links before the first section`, () => {
      const intro = buildArticlePage('pikafish', lang).querySelector('.article-intro');
      const buttons = [...(intro?.querySelectorAll<HTMLAnchorElement>('.article-cta') ?? [])];
      expect(buttons.map((button) => button.getAttribute('href'))).toEqual([
        `${play}?engineId=pikafish-xiangqi-level-8`,
        '/analysis/xiangqi',
      ]);
      const official = intro?.querySelector<HTMLAnchorElement>(
        'a[href="https://github.com/official-pikafish/Pikafish"]',
      );
      expect(official?.parentElement?.textContent).toContain(download);
      expect(official?.closest('.article-cta-row')).toBeNull();
      expect(intro?.textContent).toContain('11 MB');
    });

    it(`${lang}: renders FAQs for the online, analysis and download searches without interaction`, () => {
      const page = buildArticlePage('pikafish', lang);
      const questions = [...page.querySelectorAll('.article-faq-question')].map(
        (question) => question.textContent ?? '',
      );
      for (const intent of [online, '分析', download]) {
        expect(
          questions.some((question) => question.includes(name) && question.includes(intent)),
        ).toBe(true);
      }
      const answers = [...page.querySelectorAll('.article-faq-answer')]
        .map((answer) => answer.textContent)
        .join('\n');
      expect(answers).toContain('11 MB');
      expect(answers).toContain('CC0');
      expect(answers).toContain('Fairy-Stockfish');
      expect(answers).toContain(`${name}官方`);
      expect(answers).not.toMatch(/\[[^\]]+\]\(/);
    });
  }
});

describe('article public listing gates', () => {
  afterEach(() => {
    document.body.replaceChildren();
    vi.unstubAllEnvs();
  });

  it('uses a timeless introduction on the rules landing', () => {
    const rules = buildRulesIndex();
    const intro = rules.querySelector('.articles-index-intro')?.textContent;
    const paragraphs = [...rules.querySelectorAll('.rules-landing-paragraph')].map(
      (paragraph) => paragraph.textContent,
    );

    expect(intro).toBe('Learn the rules for every game you can play on Mistboard.');
    expect(paragraphs).toEqual([
      'Each guide explains the board, how the pieces move, and how the game ends, with interactive examples you can step through.',
    ]);
  });

  it('gives every published article a publish date', () => {
    // The byline, JSON-LD datePublished and the sitemap lastmod all read it;
    // without one the page prints no date at all.
    const undated = articles
      .filter((article) => article.status !== 'draft' && !article.publishedAt)
      .map((article) => article.slug);

    expect(undated).toEqual([]);
  });

  it('says what changed on every article whose updated date differs from its publish date', () => {
    // An "Updated" date with nothing behind it reads as freshness theatre; the
    // note is the reader's reason to look again. A note with no date to hang on
    // is a stray, and an update before publication is a typo.
    const problems = articles
      .filter((article) => article.status === 'published')
      .flatMap((article) => {
        const { slug, publishedAt, updatedAt, updateNote } = article;
        const out: string[] = [];
        if (updatedAt && updatedAt !== publishedAt && !updateNote?.trim()) {
          out.push(`${slug}: updatedAt ${updatedAt} without an updateNote`);
        }
        if (updateNote && (!updatedAt || updatedAt === publishedAt)) {
          out.push(`${slug}: updateNote without an updatedAt after publishedAt`);
        }
        if (updatedAt && publishedAt && updatedAt < publishedAt) {
          out.push(`${slug}: updatedAt ${updatedAt} is before publishedAt ${publishedAt}`);
        }
        if (updateNote?.includes('\u2014')) out.push(`${slug}: updateNote has an em dash`);
        return out;
      });
    expect(problems).toEqual([]);
  });

  it('orders the articles page by publish date newest first', () => {
    vi.stubEnv('DEV', true);

    // The dated list only; the Featured row above it is in pinned order.
    const hrefs = [
      ...buildArticlesIndex().querySelectorAll<HTMLAnchorElement>(
        '.articles-index-list .articles-index-card',
      ),
    ].map((link) => link.getAttribute('href'));

    expect(hrefs).toEqual([
      // The 2026 Taiwan Xiangqi Championship final, scheduled for Tuesday 2026-12-29.
      '/blog/taiwan-xiangqi-championship-2026',
      // The perpetual check and chase rules, scheduled for Tuesday 2026-12-22.
      '/blog/xiangqi-perpetual-check-and-chase',
      // The Misty memory engineering post, a draft with a placeholder date of 2026-12-31.
      '/blog/misty-memory',
      // The guide to playing xiangqi online, scheduled for Wednesday 2026-12-16.
      '/blog/xiangqi-online',
      // Is Jungle a draw?, scheduled for Tuesday 2026-12-15.
      '/blog/is-jungle-a-draw',
      // Meng Fanrui's title run, a draft dated 2026-12-02 so it leads on a dev pair.
      '/blog/meng-fanrui-2026-national-title',
      // Rapfi against KataGomo, scheduled for Friday 2026-11-27.
      '/blog/rapfi-vs-katagomo',
      // The xiangqi own-net engineering post, a draft dated Tuesday 2026-11-24.
      '/blog/xiangqi-nnue-training',
      // Four correspondence games against one opponent, dated Friday 2026-11-20.
      '/blog/one-opponent-four-variants',
      // Meng Fanrui, dated Wednesday 2026-11-18, the day after the fog post.
      '/blog/meng-fanrui',
      '/blog/fog-future',
      // The board and piece settings showcase, scheduled for 2026-11-06
      // (DEV shows it early for review).
      '/blog/ten-thousand-games',
      '/blog/set-up-your-board',
      // The sixth player page, the ten-time national women's champion Tang Dan,
      // scheduled for 2026-11-05 (DEV shows it early for review).
      '/blog/tang-dan',
      // AB-JChess-20261031 against jqe, scheduled for 2026-11-04.
      '/blog/ab-jchess-vs-jqe',
      // The shortest xiangqi stalemate we found, scheduled for 2026-11-03
      // (DEV shows it early for review).
      '/blog/shortest-stalemate-xiangqi',
      // A solved banqi endgame (chariot and horse against chariot, horse and
      // soldier), scheduled for 2026-10-30 (DEV shows it early for review).
      '/blog/banqi-chariot-endgame',
      // jqe against AB-JChess, scheduled for 2026-10-27 (DEV shows it early).
      '/blog/jqe',
      // The unstyled first-paint engineering post, scheduled for 2026-10-23
      // (DEV shows it early for review).
      '/blog/unstyled-first-paint',
      // Helpmates in xiangqi (composed helpmates in two), 2026-10-20.
      '/blog/helpmates-in-xiangqi',
      // The General Blunder challenge (draw it, then make it win), 2026-10-19.
      '/blog/general-blunder-challenge',
      // The fifth player page, the 2022 women's world champion Zuo Wenjing,
      // scheduled for 2026-10-16 (DEV shows it early for review).
      '/blog/zuo-wenjing',
      // Fortress and Atomic Xiangqi on hold for a redesign, scheduled for 2026-10-13
      // (DEV shows it early for review).
      '/blog/fortress-and-atomic-xiangqi-on-hold',
      // The banqi perpetual-chase (長捉) rule, 2026-10-10.
      '/blog/banqi-perpetual-chase',
      // The jieqi puzzle investigation write-up, 2026-10-10.
      '/blog/jieqi-puzzle-search',
      // The longest forced mates in xiangqi (tablebase records), 2026-10-09.
      '/blog/longest-forced-mates-xiangqi',
      // The Benedict Xiangqi design study, 2026-10-08, leads its date-mate on
      // the tie order.
      '/blog/benedict-xiangqi',
      // The xiangqi endgames page (象棋残局), 2026-10-08.
      '/blog/xiangqi-endgames',
      // The chariot/cannon repetition-key bug (fe26e31c), 2026-10-07, leads its
      // date-mate on the tie order.
      '/blog/chariot-cannon-repetition-key',
      // How the duck widens xiangqi's game tree, 2026-10-07.
      '/blog/duck-xiangqi-game-tree',
      // The solver audit of the classical composition manuals, 2026-10-06.
      '/blog/solver-audit',
      // KataGo, the new top Jungle Chess bot, scheduled for 2026-10-03.
      '/blog/katago-jungle',
      // The Pikafish reveal bug (#497), the AB-JChess post's follow-up, 2026-10-03.
      '/blog/pikafish-reveal-bug',
      // The fourth player page, Hong Kong's Tony Fung, 2026-10-03.
      '/blog/tony-fung-ga-zen',
      // AB-JChess, the new top jieqi bot, scheduled for 2026-10-02.
      '/blog/ab-jchess',
      // The third player page, the world champion Lại Lý Huynh, 2026-10-02.
      '/blog/lai-ly-huynh',
      // The jieqi bot's record and the games people won, scheduled for
      // 2026-10-01 (DEV shows it early for review).
      '/blog/jieqi-bot-wins',
      // The 1,000-games milestone post, dated the day the count crossed.
      '/blog/one-thousand-games',
      // The second player page, published 2026-09-25.
      '/blog/cao-yanlei',
      // The banqi result post is scheduled for 2026-09-23 (DEV shows it early
      // for review), the newest on the site.
      '/blog/banqi-statistics',
      // The Pikafish page is scheduled for 2026-09-22 (DEV shows it early for
      // review).
      '/blog/pikafish',
      // Moved from brianhliou.com (2026-09-21), a draft until Brian's go; it
      // shares the date with yin-sheng and sorts ahead of it.
      '/blog/most-played-move',
      // The first player page, dated 2026-09-21.
      '/blog/yin-sheng',
      // Moved from brianhliou.com (2026-09-20) on 2026-10-16, reframed on the way.
      '/blog/lichess-analysis-accuracy',
      // The horde-xiangqi and anti-xiangqi write-ups are dated 2026-09-15 and
      // 2026-09-13, and this index is ordered by date alone. The atomic-xiangqi
      // launch note (2026-09-16) is served by URL only since the variant retired.
      '/blog/horde-xiangqi',
      '/blog/anti-xiangqi',
      // Moved from brianhliou.com (2026-09-12), a draft until Brian's go.
      '/blog/en-passant-under-fog',
      // Published with the variant on 2026-09-11, the same date as the
      // puzzles post; ties break on HOME_ARTICLE_LEAD_ON_TIE, and this
      // index is ordered by date alone, so the newest pair leads.
      '/blog/duck-xiangqi-strategy',
      '/blog/puzzles-with-more-than-one-solution',
      // The jieqi pair shipped as one batch on 2026-09-03, because each of the
      // five jieqi pages links another in prose and a published page cannot link
      // a draft. They are dated a day apart anyway, the way the champion pair
      // below is: two halves of one launch landing on the same date read as a
      // dump, and the platform page takes the earlier date because it is the one
      // the openings article links to.
      '/blog/jieqi-openings',
      '/blog/jieqi-platform',
      // jieqi-platform's Vietnamese derivation (co-up) inherits its date but
      // never appears here: a page with sourceLang set is out of the index by
      // rule, so moving that date still moves two articles, it just moves one
      // of them somewhere this list cannot see.
      '/blog/how-puzzle-mining-works',
      // Moved from brianhliou.com (2026-08-31) on 2026-10-16.
      '/blog/jungle-den-term',
      '/blog/xiangqi-match-fixing',
      // The two champion articles, newest first. They shipped hours apart on
      // 2026-08-29 and are deliberately dated a day apart: two halves of one
      // argument landing on the same date read as a dump, and the world-title
      // piece is the one that answers the other.
      '/blog/xiangqi-world-championship',
      '/blog/xiangqi-champions',
      '/blog/titled-players',
      '/blog/riverbank-cannon',
      '/blog/skill-vs-luck',
      '/blog/fog-openings',
      '/blog/flip-jungle-skill-ceiling',
      // Moved from brianhliou.com (2026-06-27) on 2026-10-16.
      '/blog/dou-shou-qi-engine',
      '/blog/misty',
      '/blog/mistybanqi',
      '/blog/server-enforced-fog',
      // Moved from brianhliou.com (2026-05-07), a draft until Brian's go.
      '/blog/chess960-starting-positions',
      '/blog/fog-chess-concepts',
    ]);
  });

  it('keeps Vietnamese pages out of the index, in every locale, drafts included', () => {
    // They are not hidden, they are unlisted: search and the sitemap are their
    // discovery path, and they stay reachable by direct URL. An English index
    // card for a Vietnamese page is noise to both readers.
    vi.stubEnv('DEV', true);

    for (const locale of [undefined, 'zh-Hans', 'zh-Hant'] as const) {
      const index = buildArticlesIndex(locale);
      expect(index.querySelector('.articles-index-card[href$="/blog/co-up"]')).toBeNull();
      expect(index.querySelector('.articles-index-card[href$="/blog/luat-co-up"]')).toBeNull();
    }
  });

  it('keeps only working Community posts and By Mistboard blog navigation', () => {
    const official = buildArticlesIndex();
    const community = buildArticlesIndex(undefined, 'community');
    const officialLinks = [
      ...official.querySelectorAll<HTMLAnchorElement>('.articles-community-rail a'),
    ].map((link) => ({
      label: link.textContent,
      href: link.getAttribute('href'),
      current: link.getAttribute('aria-current'),
    }));

    expect(officialLinks).toEqual([
      { label: 'By Mistboard', href: '/blog', current: 'page' },
      { label: 'Community posts', href: '/blog/community', current: null },
    ]);
    expect(
      community.querySelector('.articles-community-rail a[aria-current="page"]')?.textContent,
    ).toBe('Community posts');
    expect(official.querySelector('.articles-index-controls')).toBeNull();
    expect(official.querySelectorAll('button')).toHaveLength(0);
    expect(official.textContent).not.toContain('All languages');
    expect(community.querySelector('.articles-index-card')).toBeNull();
    // With no posts the view asks for contributors rather than reading as broken.
    expect(community.querySelector('h1')?.textContent).toBe('Become a Mistboard contributor');
    const pitch = community.querySelector<HTMLElement>('.articles-community-pitch');
    expect(pitch).not.toBeNull();
    expect(
      [...community.querySelectorAll('.articles-community-pitch-benefits h3')].map(
        (title) => title.textContent,
      ),
    ).toEqual([
      'Read in three languages',
      'Boards readers can play through',
      'A place on the homepage',
      'Your name and your links',
    ]);
    // Every column card links a live example post, so a retired slug fails here,
    // and each shows that post's own card thumbnail.
    const ideaCards = [
      ...community.querySelectorAll<HTMLAnchorElement>('a.articles-community-pitch-idea'),
    ];
    expect(ideaCards.map((card) => card.getAttribute('href'))).toEqual([
      '/blog/jieqi-bot-wins',
      '/blog/jieqi-openings',
      '/blog/yin-sheng',
      '/blog/duck-xiangqi-strategy',
    ]);
    for (const card of ideaCards) {
      expect(
        card.querySelector('.articles-index-card-media .articles-index-card-thumb'),
      ).not.toBeNull();
      expect(card.querySelector('.articles-community-pitch-example')?.textContent).toMatch(
        /^Example: /,
      );
    }
    // No hand-drawn icons: the only SVG left is inside an example's thumbnail.
    expect(community.querySelector('.articles-community-pitch-icon')).toBeNull();
    for (const svg of pitch?.querySelectorAll('svg') ?? []) {
      expect(svg.closest('.articles-index-card-thumb')).not.toBeNull();
    }
    expect(community.querySelectorAll('.articles-community-pitch-steps li')).toHaveLength(3);
    const ctaLinks = [
      ...community.querySelectorAll<HTMLAnchorElement>('.articles-community-pitch-cta a'),
    ].map((link) => [link.textContent, link.getAttribute('href')]);
    expect(ctaLinks).toEqual([
      ['Apply to contribute', '/contact?about=/blog/community'],
      ['Read the Mistboard blog', '/blog'],
    ]);
    // Nothing after the buttons.
    expect(pitch?.lastElementChild?.classList.contains('articles-community-pitch-cta')).toBe(true);
    expect(official.querySelector('.articles-community-pitch')).toBeNull();
  });

  it('filters community-authored posts out of the By Mistboard view', () => {
    const post = articles.find((article) => article.slug === 'server-enforced-fog');
    if (post?.kind !== 'article') throw new Error('missing server-enforced-fog article');
    const originalPublisher = post.publisher;

    try {
      post.publisher = 'community';
      expect(
        buildArticlesIndex(undefined, 'community').querySelector(
          'a[href="/blog/server-enforced-fog"]',
        ),
      ).not.toBeNull();
      expect(buildArticlesIndex().querySelector('a[href="/blog/server-enforced-fog"]')).toBeNull();
    } finally {
      post.publisher = originalPublisher;
    }
  });

  it.each([
    ['en', '', 'By Mistboard', 'Community posts', 'Blog navigation'],
    ['zh-Hans', '/zh-hans', 'Mistboard 官方文章', '社区文章', '博客导航'],
    ['zh-Hant', '/zh-hant', 'Mistboard 官方文章', '社群文章', '網誌導覽'],
  ] as const)(
    '%s: localizes blog rail labels and canonical destinations',
    (locale, prefix, officialLabel, communityLabel, navigationLabel) => {
      for (const view of ['mistboard', 'community'] as const) {
        const index = buildArticlesIndex(locale === 'en' ? undefined : locale, view);
        const rail = index.querySelector('.articles-community-rail');
        const links = [...index.querySelectorAll<HTMLAnchorElement>('.articles-community-rail a')];

        expect(rail?.getAttribute('aria-label')).toBe(navigationLabel);
        expect(
          links.map((link) => ({
            label: link.textContent,
            href: link.getAttribute('href'),
            current: link.getAttribute('aria-current'),
          })),
        ).toEqual([
          {
            label: officialLabel,
            href: `${prefix}/blog`,
            current: view === 'mistboard' ? 'page' : null,
          },
          {
            label: communityLabel,
            href: `${prefix}/blog/community`,
            current: view === 'community' ? 'page' : null,
          },
        ]);
      }
    },
  );

  it('localizes only publication-ready zh-Hans article cards', () => {
    vi.stubEnv('DEV', false);

    const index = buildArticlesIndex('zh-Hans');
    const text = index.textContent ?? '';

    expect(index.querySelector('a[href="/zh-hans/blog/mistybanqi"]')).not.toBeNull();
    expect(index.querySelector('a[href="/zh-hans/blog/misty"]')).not.toBeNull();
    expect(index.querySelector('a[href="/zh-hans/blog/server-enforced-fog"]')).not.toBeNull();
    expect(text).toContain('MistyBanqi 怎么下棋，又是怎么做出来的');
    expect(text).toContain('Misty 是怎么下棋的');
    expect(text).toContain('用服务器端真实局面实现迷雾国际象棋');
  });

  it('localizes Traditional Chinese article chrome and content links', () => {
    vi.stubEnv('DEV', false);

    // A limit above the article count: a fixed 50 dropped the oldest post from
    // the row the day the 51st article went public (2026-12-22).
    const home = buildHomeArticleCards(1000, 'zh-Hant', NO_AGE_CUT);
    expect(home?.getAttribute('aria-label')).toBe('網誌');
    expect(home?.querySelector('.landing-carousel-nav-prev')?.getAttribute('aria-label')).toBe(
      '上一組文章',
    );
    expect(home?.querySelector('.landing-carousel-nav-next')?.getAttribute('aria-label')).toBe(
      '更多文章',
    );
    expect(home?.querySelector('a[href="/zh-hant/blog/misty"]')).not.toBeNull();
    // Engineering posts show on the homepage's latest row in every language
    // (since 2026-11-29; MistyBanqi is one since 2026-10-28).
    expect(home?.querySelector('a[href="/zh-hant/blog/mistybanqi"]')).not.toBeNull();
    expect(home?.querySelector('a[href="/zh-hant/blog/server-enforced-fog"]')).not.toBeNull();

    const page = buildArticlePage('banqi', 'zh-Hant');
    // A rules page's only breadcrumb is the phone-width way back to /rules.
    expect(page.querySelector('.article-breadcrumb:not(.article-rules-back)')).toBeNull();
    expect(page.querySelector('.article-rules-back a')?.textContent).toBe('← 全部規則');
    expect(page.querySelector('.article-chip')).toBeNull();
    expect(page.querySelector('.article-meta-dates')?.textContent).toContain('發布於');
    expect(page.querySelector('.article-variant-sidebar')?.getAttribute('aria-label')).toBe(
      '規則導覽',
    );
    expect(page.querySelector('.article-toc-sidebar .article-toc-title')?.textContent).toBe(
      '本頁內容',
    );
    expect(
      page.querySelector('.article-toc-sidebar .article-toc-nav')?.getAttribute('aria-label'),
    ).toBe('目錄');
    expect(
      page.querySelector('.article-variant-sidebar a[href="/zh-hant/rules/banqi"]'),
    ).not.toBeNull();
    // Section headings keep the questions Taiwan players search with.
    const headings = [...page.querySelectorAll('h2')].map((h) => h.textContent?.trim());
    expect(headings).toContain('暗棋大小順序：誰吃誰？');
    expect(headings).toContain('暗棋可以連吃嗎？');
  });

  it('names the cannon blind shot as the rejected banqi house rule, in every language', () => {
    // The 09-17 copy listed Mistboard's own rules as the house rules it rejects.
    const en = buildArticlePage('banqi').textContent ?? '';
    expect(en).toContain('no cannon shot at a face-down tile');
    expect(en).not.toContain('house rules are deliberately not used');
    expect(en).not.toContain('Taiwan Computer Game Association');
    expect(buildArticlePage('banqi', 'zh-Hans').textContent).toContain(
      '不能连吃，炮不能打暗子，马也不能斜走',
    );
    expect(buildArticlePage('banqi', 'zh-Hant').textContent).toContain(
      '不能連吃，炮不能打暗子，馬也不能斜走',
    );
  });

  it('publishes the completed Fortress Xiangqi localization', () => {
    const simplified = buildArticlePage('fortress-xiangqi', 'zh-Hans');
    const traditional = buildArticlePage('fortress-xiangqi', 'zh-Hant');

    expect(simplified.dataset.articleLang).toBe('zh-Hans');
    expect(simplified.querySelector('.article-title')?.textContent).toBe('堡垒象棋规则');
    expect(simplified.querySelector('.article-meta-dates')?.textContent).toContain('发布于');
    expect(traditional.dataset.articleLang).toBe('zh-Hant');
    expect(traditional.querySelector('.article-title')?.textContent).toBe('堡壘象棋規則');
    expect(traditional.querySelector('.article-meta-dates')?.textContent).toContain('發布於');
  });

  it('limits the homepage article widget to editorial article cards ordered by publish date', () => {
    const hrefs = [
      ...(buildHomeArticleCards(100, undefined, NO_AGE_CUT)?.querySelectorAll<HTMLAnchorElement>(
        '.landing-article-card[data-card-kind="article"]',
      ) ?? []),
    ].map((link) => link.getAttribute('href'));

    // Rules reference pages are excluded from this row; every listed editorial
    // (blog/concept) article without a homeRow appears, newest first, with no
    // curated list. Deep dives have their own row (next test); engineering
    // posts join this row and never that one (2026-11-29).
    expect(hrefs).toEqual([
      // The perpetual check and chase rules, scheduled for Tuesday 2026-12-22.
      '/blog/xiangqi-perpetual-check-and-chase',
      // The Misty memory draft, placeholder date 2026-12-31.
      '/blog/misty-memory',
      // The guide to playing xiangqi online, scheduled for 2026-12-16.
      '/blog/xiangqi-online',
      '/blog/is-jungle-a-draw',
      '/blog/rapfi-vs-katagomo',
      '/blog/xiangqi-nnue-training',
      '/blog/fog-future',
      '/blog/ten-thousand-games',
      '/blog/set-up-your-board',
      '/blog/ab-jchess-vs-jqe',
      '/blog/shortest-stalemate-xiangqi',
      '/blog/banqi-chariot-endgame',
      '/blog/jqe',
      '/blog/unstyled-first-paint',
      '/blog/helpmates-in-xiangqi',
      '/blog/general-blunder-challenge',
      '/blog/fortress-and-atomic-xiangqi-on-hold',
      '/blog/banqi-perpetual-chase',
      '/blog/jieqi-puzzle-search',
      '/blog/longest-forced-mates-xiangqi',
      '/blog/benedict-xiangqi',
      '/blog/xiangqi-endgames',
      '/blog/chariot-cannon-repetition-key',
      '/blog/duck-xiangqi-game-tree',
      '/blog/solver-audit',
      '/blog/katago-jungle',
      '/blog/pikafish-reveal-bug',
      '/blog/ab-jchess',
      '/blog/jieqi-bot-wins',
      '/blog/one-thousand-games',
      '/blog/banqi-statistics',
      '/blog/pikafish',
      '/blog/most-played-move',
      '/blog/lichess-analysis-accuracy',
      '/blog/horde-xiangqi',
      '/blog/anti-xiangqi',
      '/blog/en-passant-under-fog',
      '/blog/duck-xiangqi-strategy',
      '/blog/puzzles-with-more-than-one-solution',
      '/blog/jieqi-openings',
      '/blog/jieqi-platform',
      '/blog/how-puzzle-mining-works',
      '/blog/jungle-den-term',
      '/blog/titled-players',
      '/blog/riverbank-cannon',
      '/blog/skill-vs-luck',
      '/blog/fog-openings',
      '/blog/flip-jungle-skill-ceiling',
      // Moved from brianhliou.com (2026-06-27) on 2026-10-16.
      '/blog/dou-shou-qi-engine',
      '/blog/misty',
      '/blog/mistybanqi',
      '/blog/server-enforced-fog',
      // Moved from brianhliou.com (2026-05-07), a draft until Brian's go.
      '/blog/chess960-starting-positions',
      '/blog/fog-chess-concepts',
    ]);
  });

  it('fills the deep-dives row with the tagged articles, newest first, and nothing else', () => {
    const hrefs = [
      ...(buildHomeArticleCards(50, undefined, {
        row: 'deep-dives',
      })?.querySelectorAll<HTMLAnchorElement>('.landing-article-card') ?? []),
    ].map((link) => link.getAttribute('href'));

    // No age cut on this row, so this holds whatever the date.
    expect(hrefs).toEqual([
      // The 2026 Taiwan Xiangqi Championship final, scheduled for Tuesday 2026-12-29.
      '/blog/taiwan-xiangqi-championship-2026',
      // A draft dated 2026-12-02.
      '/blog/meng-fanrui-2026-national-title',
      '/blog/one-opponent-four-variants',
      '/blog/meng-fanrui',
      '/blog/tang-dan',
      '/blog/zuo-wenjing',
      '/blog/tony-fung-ga-zen',
      '/blog/lai-ly-huynh',
      '/blog/cao-yanlei',
      '/blog/yin-sheng',
      '/blog/xiangqi-match-fixing',
      '/blog/xiangqi-world-championship',
      '/blog/xiangqi-champions',
    ]);
  });

  it('makes "From the blog" articles only, with More linking the blog index', () => {
    // Brian, 2026-10-26: announcements live in the News box, not this row.
    const section = buildHomeArticleCards(HOME_ARTICLE_ROW_SIZE);
    expect(section?.querySelector('.landing-row-label')?.textContent).toBe('From the blog');
    expect(section?.querySelector('.landing-row-more')?.getAttribute('href')).toBe('/blog');
    const cards = [...(section?.querySelectorAll<HTMLAnchorElement>('a') ?? [])].filter(
      (link) => !link.classList.contains('landing-row-more'),
    );
    // HOME_CARD_MIN (4) keeps the row full of articles through a quiet month.
    expect(cards.length).toBeGreaterThanOrEqual(4);
    for (const card of cards) {
      expect(card.dataset.cardKind).toBe('article');
      expect(card.getAttribute('href')).toMatch(/^\/blog\//);
    }
    const zh = buildHomeArticleCards(HOME_ARTICLE_ROW_SIZE, 'zh-Hans');
    expect(zh?.querySelector('.landing-row-label')?.textContent).toBe('博客');
    expect(zh?.querySelector('.landing-row-more')?.getAttribute('href')).toBe('/zh-hans/blog');
  });

  it('keeps Banqi rules surfaces on the variant marker while the MistyBanqi thumbnail renders a full-board card', () => {
    const rules = buildRulesIndex();
    expect(
      rules.querySelector(
        '.rules-landing-tile[href="/rules/banqi"] span[data-variant-marker-id="banqi"]',
      ),
    ).not.toBeNull();
    expect(BANQI_RULES_THUMBNAIL()).not.toContain('data-banqi-thumbnail-crop');

    const thumbnail = BANQI_ENGINE_THUMBNAIL();
    expect(thumbnail).toContain('data-banqi-thumbnail-layout="engine-full-board"');
    expect(thumbnail).toContain(`--xq-svg-width: ${BANQI_BOARD_W + 8}px`);

    const articles = buildArticlesIndex();
    const card = articles.querySelector<HTMLAnchorElement>(
      '.articles-index-card[href="/blog/mistybanqi"]',
    );
    expect(
      card?.querySelector('svg g[data-banqi-thumbnail-layout="engine-full-board"]'),
    ).not.toBeNull();

    // The Banqi rules page carries the shared variant marker on the /rules
    // index (it no longer rides the homepage editorial row)...
    const rulesIndex = buildRulesIndex();
    expect(
      rulesIndex.querySelector('a[href="/rules/banqi"] span[data-variant-marker-id="banqi"]'),
    ).not.toBeNull();

    // ...while the MistyBanqi card keeps the full-board thumbnail on /blog
    // (above) and on the homepage's latest row, where engineering posts show
    // since 2026-11-29.
    const home = buildHomeArticleCards(100, undefined, NO_AGE_CUT);
    expect(
      home?.querySelector(
        '.landing-article-card[href="/blog/mistybanqi"] svg g[data-banqi-thumbnail-layout="engine-full-board"]',
      ),
    ).not.toBeNull();
  });

  it('renders Misty with the generated thumbnail', () => {
    const articles = buildArticlesIndex();
    const card = articles.querySelector<HTMLAnchorElement>(
      '.articles-index-card[href="/blog/misty"]',
    );
    expect(card?.querySelector('img')?.getAttribute('src')).toBe(
      '/article-thumbs/misty-engine-belief-20260708.jpg',
    );

    const home = buildHomeArticleCards(100, undefined, NO_AGE_CUT);
    const homeThumb = home?.querySelector<HTMLElement>(
      '.landing-article-card[href="/blog/misty"] .articles-index-card-thumb',
    );
    expect(homeThumb?.querySelector('img')).toBeNull();
    expect(homeThumb?.dataset.lazyBg).toBe(
      '/article-thumbs/home/misty-engine-belief-20260708.webp',
    );
  });

  it('renders the server-side truth article with the generated truth-core thumbnail', () => {
    const articles = buildArticlesIndex();
    expect(
      articles
        .querySelector(
          '.articles-index-card[href="/blog/server-enforced-fog"] img[src="/article-thumbs/server-fog-cutaway-truth-20260708.jpg"]',
        )
        ?.getAttribute('alt'),
    ).toBe('A foggy visible board layer floating above a hidden golden truth layer.');
  });

  // Mini Xiangqi is registered but never built: every request 501s, and the
  // page kept its rules article after the game went away. It used to close by
  // offering Dark Mini Xiangqi, which is disabled in production, so the link
  // silently dropped the reader on the homepage with no mention of either
  // game. It now sends them to the one live game on the page's own subject.

  it('links the Dark Chess rules CTA to engine play', () => {
    const page = buildArticlePage('dark-chess');
    const links = [...page.querySelectorAll<HTMLAnchorElement>('a')].map((link) => ({
      href: link.getAttribute('href'),
      text: link.textContent,
    }));

    expect(links).toContainEqual({
      href: '/play/fog-chess',
      text: 'Play vs computer',
    });
    expect(links).not.toContainEqual({
      href: '/?play=lobby',
      text: 'Play dark chess',
    });
  });

  it('uses quiet headers and one standardized closing on public playable rules pages', () => {
    const publicPlayableSlugs = [
      'xiangqi',
      'banqi',
      'jungle',
      'jungle-flip',
      'jieqi',
      'fog-xiangqi',
      'fog-chess',
    ];

    for (const slug of publicPlayableSlugs) {
      const page = buildArticlePage(slug);
      // Quiet: no blog breadcrumb; the rules back link shows only without the rail.
      expect(page.querySelector('.article-breadcrumb:not(.article-rules-back)'), slug).toBeNull();
      expect(page.querySelector('.article-chip'), slug).toBeNull();
      const closing = [...page.querySelectorAll('h2')].find(
        (heading) => heading.textContent === 'Play on Mistboard',
      );
      expect(closing, slug).toBeTruthy();

      // Two play affordances, deliberately: the header row for a reader who
      // arrived from a search already knowing they want this game, and the
      // standardized closing for one who read the doc through. The closing
      // leads with the two play buttons (engine, friend); a page may add a
      // secondary button after them, a companion study or the bot's own
      // post, so the section's links are buttons rather than prose links.
      const headerRow = page.querySelector('.article-cta-row.article-play-cta');
      expect(headerRow, slug).toBeTruthy();
      expect(headerRow?.querySelectorAll('.article-cta').length, slug).toBeGreaterThan(0);
      const headerCtas = headerRow?.querySelectorAll('.article-cta').length ?? 0;
      expect(
        page.querySelectorAll('.article-cta').length - headerCtas,
        slug,
      ).toBeGreaterThanOrEqual(2);
      expect(page.textContent, slug).toMatch(/No account (is )?needed|Rated games need an account/);
    }
  });

  // A rules tile uses a marker, name and tagline. The landing used to
  // hang a "Playable here" badge off every tile, which carried no information:
  // playableOnMistboard is true for every rules article that exists, so the
  // badge appeared on all of them and distinguished nothing. If a genuinely
  // unplayable variant ever gets a rules page, mark THAT one, not all the rest.
  // A variant without marker art used to fall back to its article's board
  // thumbnail, a full board picture in a column of one-colour icons
  // (three-kingdoms-banqi, 2026-10-24). It gets the question-mark placeholder.
  it('gives every rules tile a marker, the placeholder when the variant has no art', () => {
    const tiles = [...buildRulesIndex().querySelectorAll('.rules-landing-tile')];
    expect(tiles.length).toBeGreaterThan(0);
    for (const tile of tiles) {
      const href = tile.getAttribute('href') ?? '';
      expect(tile.querySelector('.variant-marker'), href).not.toBeNull();
      expect(tile.querySelector('svg, img, .articles-thumb-board'), href).toBeNull();
    }
  });

  // The launched rules page follows the shared publicSurface switch.
  it('lists the launched Three Kingdoms Banqi rules tile', () => {
    expect(rulesSlugPublicSurfaceEnabled('three-kingdoms-banqi')).toBe(true);
    expect(
      buildRulesIndex().querySelector('.rules-landing-tile[href="/rules/three-kingdoms-banqi"]'),
    ).not.toBeNull();
  });

  it('orders the banqi family banqi, fanfanqi, three kingdoms', () => {
    const rules = articles.filter((article) => article.kind === 'rules' && !article.sourceLang);
    const slugs = buildRulesArticleRailEntries(rules).map((article) => article.slug);
    const banqi = slugs.indexOf('banqi');
    expect(slugs.slice(banqi, banqi + 3)).toEqual(['banqi', 'fanfanqi', 'three-kingdoms-banqi']);
  });

  it('renders rules tiles as marker, label and tagline, with no per-tile badge', () => {
    const index = buildRulesIndex();
    const tiles = [...index.querySelectorAll('.rules-landing-tile')];

    expect(tiles.length).toBeGreaterThan(0);
    expect(index.textContent).not.toContain('Playable here');
    for (const tile of tiles) {
      const href = tile.getAttribute('href') ?? '';
      expect(tile.querySelectorAll('.rules-landing-tile-label'), href).toHaveLength(1);
      expect(tile.querySelectorAll('.rules-landing-tile-tagline'), href).toHaveLength(1);
      expect(tile.children, href).toHaveLength(3);
    }
  });
});

function _memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => Array.from(values.keys())[index] ?? null,
    removeItem: (key) => values.delete(key),
    setItem: (key, value) => values.set(key, value),
  };
}

describe('rules variant sidebar', () => {
  afterEach(() => {
    document.body.replaceChildren();
    vi.unstubAllEnvs();
  });

  it('lists variants on rules pages with the current one highlighted', () => {
    const page = buildArticlePage('dark-chess');
    const sidebar = page.querySelector('.article-variant-sidebar');
    expect(sidebar).not.toBeNull();

    const current = sidebar?.querySelector('a[aria-current="page"]');
    expect(current?.getAttribute('href')).toBe('/rules/fog-chess');
    expect(current?.querySelector('.article-variant-label')?.textContent).toBe('Fog Chess');
    // Xiangqi pivot: the chess reference article is de-listed (showInIndex=false),
    // so the rail no longer links it (still reachable at /rules/chess directly).
    expect(sidebar?.querySelector('a[href="/rules/chess"]')).toBeNull();
  });

  // Regression: page titles carry search terms the rail must not. When banqi
  // became "Banqi Rules (Chinese Dark Chess)" and jungle gained its alias
  // parenthetical, the rail rendered them whole, widened, and pushed the
  // article column off centre on /rules. Titles may grow; rail labels may not.
  it('keeps rail labels to the bare variant name however long the page title is', () => {
    const sidebar = buildArticlePage('jungle').querySelector('.article-variant-sidebar');
    const labels = [...(sidebar?.querySelectorAll('.article-variant-label') ?? [])].map(
      (node) => node.textContent,
    );
    expect(labels).toContain('Banqi');
    expect(labels).toContain('Jieqi');
    expect(labels).toContain('Jungle Chess');
    expect(labels).toContain('Flip Jungle');
    for (const label of labels) {
      expect(label, `rail label "${label}" leaks page-title freight`).not.toMatch(/Rules|\(|：/);
    }
  });

  // Brian, 2026-10-02: Crazyhouse's page was held back for polish that morning
  // and went public the same day. It is in the rail and the /rules index.
  it('lists the Crazyhouse Xiangqi rules page in the rail and index', () => {
    for (const slug of ['xiangqi', 'crazyhouse-xiangqi']) {
      const sidebar = buildArticlePage(slug).querySelector('.article-variant-sidebar');
      expect(sidebar, slug).not.toBeNull();
      expect(sidebar?.querySelector('a[href="/rules/crazyhouse-xiangqi"]'), slug).not.toBeNull();
    }
    const index = buildRulesIndex();
    expect(index.querySelector('a[href="/rules/crazyhouse-xiangqi"]')).not.toBeNull();
    expect(rulesSlugPublicSurfaceEnabled('crazyhouse-xiangqi')).toBe(true);
  });

  // The play row is gated on the variant's switch, not the page's.
  it('offers the board on the Crazyhouse Xiangqi rules page', () => {
    const page = buildArticlePage('crazyhouse-xiangqi');
    expect(page.querySelector('h1')?.textContent).toContain('Crazyhouse Xiangqi');
    const playRow = page.querySelector('.article-cta-row.article-play-cta');
    expect(playRow).not.toBeNull();
    expect(playRow?.querySelector('a[href*="gameSpecId=crazyhouse-xiangqi"]')).not.toBeNull();
  });

  it('omits the variant sidebar on non-rules articles', () => {
    const page = buildArticlePage('fog-chess-concepts');
    expect(page.querySelector('.article-variant-sidebar')).toBeNull();
  });

  it('lists the rail as one flat variant list in canonical order', () => {
    const page = buildArticlePage('dark-chess');
    const sidebar = page.querySelector('.article-variant-sidebar');
    const titles = [...(sidebar?.querySelectorAll('.article-toc-title') ?? [])].map(
      (title) => title.textContent,
    );
    expect(titles).toEqual([]);

    const navs = sidebar?.querySelectorAll('.article-toc-nav');
    expect(navs).toHaveLength(1);
    const nav = navs?.[0];
    const hrefs = [...(nav?.querySelectorAll('a') ?? [])].map((link) => link.getAttribute('href'));
    // The mini xiangqi trio is de-listed; the rail uses the eight-variant
    // public shelf order.
    expect(nav?.querySelector('a[href="/rules/fog-xiangqi"]')).not.toBeNull();
    expect(nav?.querySelector('a[href="/rules/jieqi"]')).not.toBeNull();
    expect(nav?.querySelector('a[href="/rules/jungle"]')).not.toBeNull();
    expect(nav?.querySelector('a[href="/rules/jungle-flip"]')).not.toBeNull();
    expect(nav?.querySelector('a[href="/rules/banqi"]')).not.toBeNull();
    expect(nav?.querySelector('a[href="/rules/fog-chess"]')).not.toBeNull();
    // Xiangqi pivot: the chess reference article is de-listed from the rail.
    expect(nav?.querySelector('a[href="/rules/chess"]')).toBeNull();
    expect(hrefs.indexOf('/rules/xiangqi')).toBeLessThan(hrefs.indexOf('/rules/jieqi'));
    expect(hrefs.indexOf('/rules/jieqi')).toBeLessThan(hrefs.indexOf('/rules/banqi'));
    expect(hrefs.indexOf('/rules/banqi')).toBeLessThan(hrefs.indexOf('/rules/duck-xiangqi'));
    expect(hrefs.indexOf('/rules/duck-xiangqi')).toBeLessThan(
      hrefs.indexOf('/rules/crazyhouse-xiangqi'),
    );
    expect(hrefs.indexOf('/rules/crazyhouse-xiangqi')).toBeLessThan(
      hrefs.indexOf('/rules/fog-xiangqi'),
    );
    // Retired 2026-10-11: the pages stay up by URL, off the rail.
    expect(nav?.querySelector('a[href="/rules/fortress-xiangqi"]')).toBeNull();
    expect(nav?.querySelector('a[href="/rules/atomic-xiangqi"]')).toBeNull();
    expect(hrefs.indexOf('/rules/fog-xiangqi')).toBeLessThan(hrefs.indexOf('/rules/fog-chess'));
    expect(hrefs.indexOf('/rules/fog-chess')).toBeLessThan(hrefs.indexOf('/rules/jungle'));
    expect(hrefs.indexOf('/rules/jungle')).toBeLessThan(hrefs.indexOf('/rules/jungle-flip'));
  });

  // Fortress and Atomic Xiangqi retired on 2026-10-11. Their rules pages stay
  // readable by URL (no 410, no redirect) but nothing
  // lists them and nothing offers a game the server would refuse.
  it('keeps retired rules pages readable, unlisted and without a play row', () => {
    const index = buildRulesIndex();
    for (const slug of ['fortress-xiangqi', 'atomic-xiangqi']) {
      expect(rulesSlugPublicSurfaceEnabled(slug), slug).toBe(false);
      expect(index.querySelector(`a[href="/rules/${slug}"]`), slug).toBeNull();
      const page = buildArticlePage(slug);
      expect(page.querySelector('h1')?.textContent, slug).toBeTruthy();
      expect(page.querySelector('.article-cta-row.article-play-cta'), slug).toBeNull();
      expect(page.querySelector(`a[href*="gameSpecId=${slug}"]`), slug).toBeNull();
      const rail = page.querySelector('.article-variant-sidebar');
      expect(rail?.querySelector(`a[href="/rules/${slug}"]`) ?? null, slug).toBeNull();
    }
    // Fortress points its reader at the nearest live game instead.
    const fortress = buildArticlePage('fortress-xiangqi');
    expect(fortress.querySelector('a[href="/play/crazyhouse-xiangqi"]')).not.toBeNull();
  });

  // Launched for search 2026-10-25 (#678): indexable, on the rules index and
  // the rules rail, with a play button. Not an article, so not on /blog.
  it('serves the Xiangqi Mahjong rules pages as a launched variant', () => {
    vi.stubEnv('DEV', false);
    const index = buildRulesIndex();
    for (const slug of ['xiangqi-mahjong-32']) {
      const article = articles.find((a) => a.slug === slug);
      expect(article?.gameSpecId, slug).toBeUndefined();
      expect(articleIsNoindex(article!), slug).toBe(false);
      expect(rulesSlugPublicSurfaceEnabled(slug), slug).toBe(true);
      expect(index.querySelector(`a[href="/rules/${slug}"]`), slug).not.toBeNull();
      expect(buildArticlesIndex().querySelector(`a[href$="/${slug}"]`), slug).toBeNull();
      const page = buildArticlePage(slug);
      expect(page.querySelector('h1')?.textContent, slug).toBe(article?.title);
      expect(page.querySelectorAll('svg.xmj-article-tiles').length, slug).toBeGreaterThan(10);
      expect(page.querySelector('.article-cta-row.article-play-cta'), slug).not.toBeNull();
      const rail = page.querySelector('.article-variant-sidebar');
      expect(rail?.querySelector('a[href*="xiangqi-mahjong"]') ?? null, slug).not.toBeNull();
    }
  });

  // The Atomic Xiangqi launch post outlived its variant (retired 2026-10-11):
  // its URL still answers, so inbound links land, but no surface offers it.
  it('serves a noindex post by URL and lists it nowhere', () => {
    vi.stubEnv('DEV', false);
    const slug = 'atomic-xiangqi-build';
    const post = articles.find((article) => article.slug === slug);
    expect(post?.noindex).toBe(true);
    expect(articleIsNoindex(post!)).toBe(true);
    const page = buildArticlePage(slug);
    expect(page.querySelector('h1')?.textContent).toBe(post?.title);
    const href = `a[href="/blog/${slug}"]`;
    expect(buildArticlesIndex().querySelector(href)).toBeNull();
    for (const row of ['latest', 'deep-dives'] as const) {
      expect(
        buildHomeArticleCards(50, undefined, { ...NO_AGE_CUT, row })?.querySelector(href) ?? null,
        row,
      ).toBeNull();
    }
    const others = articles.filter(
      (article) => article.kind === 'article' && article.slug !== slug && articleIsLive(article),
    );
    for (const other of others) {
      expect(
        buildArticlePage(other.slug).querySelector(`.article-footer ${href}`),
        other.slug,
      ).toBeNull();
    }
    // Only this post opts out; every other published post stays indexable.
    expect(
      articles.filter((article) => article.noindex === true).map((article) => article.slug),
    ).toEqual([slug]);
  });

  it('lists the elevated xiangqi variants (not the hidden mini trio) by default', () => {
    // Xiangqi pivot: the mini trio is de-listed; the rail leads with standard
    // Xiangqi as the open-info anchor.
    const page = buildArticlePage('dark-chess');
    const links = [...page.querySelectorAll('.article-variant-sidebar a.article-variant-link')];
    expect(links[0]?.getAttribute('href')).toBe('/rules/xiangqi');
    expect(
      page.querySelector('.article-variant-sidebar a[href="/rules/dark-mini-xiangqi"]'),
    ).toBeNull();
    expect(page.querySelector('.article-variant-sidebar a[href="/rules/mini-xiangqi"]')).toBeNull();
    expect(
      page.querySelector('.article-variant-sidebar a[href="/rules/fog-xiangqi"]'),
    ).not.toBeNull();
  });

  // The rail is the desktop picker and the grid is the same list reflowed for
  // narrow widths, so both render and CSS chooses. They must agree on entries
  // and order: a swap at 1280px that also reorders (or regroups) the list is
  // what makes the compressed page read as a different page.
  it('renders the rules landing with the rail and a matching tile grid', () => {
    const landing = buildRulesIndex();
    expect(landing.querySelector('.article-variant-sidebar')).not.toBeNull();
    expect(landing.querySelector('.rules-landing-paragraph')).not.toBeNull();
    expect(landing.querySelector('.rules-landing-group-title')).toBeNull();

    const railHrefs = [
      ...landing.querySelectorAll('.article-variant-sidebar a.article-variant-link'),
    ].map((link) => link.getAttribute('href'));
    const tileHrefs = [...landing.querySelectorAll('.rules-landing-tile')].map((tile) =>
      tile.getAttribute('href'),
    );
    expect(tileHrefs.length).toBeGreaterThan(0);
    expect(tileHrefs).toEqual(railHrefs);
    const tile = landing.querySelector<HTMLAnchorElement>(
      '.rules-landing-tile[href="/rules/fog-chess"]',
    );
    expect(tile?.querySelector('.rules-landing-tile-label')?.textContent).toBe('Fog Chess');
  });

  // One flat grid, mirroring the rail. The de-listing assertions are the point
  // of this test and outlive the layout: parked and de-listed slugs stay out of
  // the picker while remaining reachable by direct URL.
  it('lists the tile grid as one flat picker without the parked families', () => {
    const landing = buildRulesIndex();
    const grids = landing.querySelectorAll('.rules-landing-grid');
    expect(grids).toHaveLength(1);
    expect(landing.querySelectorAll('.rules-landing-group-title')).toHaveLength(0);

    const grid = grids[0];
    for (const href of [
      '/rules/xiangqi',
      '/rules/fog-xiangqi',
      '/rules/fog-chess',
      '/rules/jungle',
      '/rules/jungle-flip',
    ]) {
      expect(grid?.querySelector(`a[href="${href}"]`), href).not.toBeNull();
    }
    // Xiangqi pivot: the mini xiangqi trio and the chess reference article are
    // de-listed from the tile grid (still reachable by direct URL).
    for (const href of ['/rules/chess', '/rules/shogi4']) {
      expect(grid?.querySelector(`a[href="${href}"]`), href).toBeNull();
    }
  });

  it('renders Jieqi visual diagrams instead of placeholder notes', () => {
    const page = buildArticlePage('jieqi');
    const pageText = page.textContent ?? '';

    expect(pageText).not.toContain('[VISUAL:');
    expect(pageText).not.toMatch(/\bsquares?\b/i);
    expect(pageText).toContain('moves as the piece that starts on its point');
    expect(pageText).toContain('80 plies (40 moves each) pass without a capture');
    expect(pageText).toContain('with the same side to move, comes a third time');
    expect(pageText).toContain('Whoever checked on every turn of the cycle loses');
    expect(pageText).toContain('if one player alone chased on every turn, that player loses');
    const jieqiSvgs = [...page.querySelectorAll('.article-figure .xq-article-svg')];
    // Every figure is a pair, so all the boards draw at one size: the setup beside
    // the xiangqi start, each worked reveal, the two revealed pieces, the tray.
    const setup = jieqiSvgs[0]!;
    expect(setup.getAttribute('data-xq-layout')).toBe('pair');
    expect(setup.textContent).toContain('WHAT YOU SEE');
    expect(setup.textContent).toContain('WHAT EACH POINT MOVES AS');
    expect(jieqiSvgs.filter((svg) => svg.getAttribute('data-xq-layout') === 'pair')).toHaveLength(
      6,
    );
    expect(jieqiSvgs.filter((svg) => svg.getAttribute('data-xq-layout') !== 'pair')).toHaveLength(
      0,
    );
    // Each board after a move carries the live boards' last-move marks.
    expect(page.querySelectorAll('.xq-article-svg .xq-live-lastmove-ring')).toHaveLength(5);
    expect(page.querySelectorAll('.xq-article-svg .xq-live-lastmove-from')).toHaveLength(5);
    const figureText = [...page.querySelectorAll('.article-figure')]
      .map((figure) => figure.textContent)
      .join('');
    expect(figureText).not.toContain('?');
    expect(page.querySelector('.xq-piece-back-mark')).not.toBeNull();
    expect(page.innerHTML).toContain('fill="#2f7d62"');
    expect(page.innerHTML).toContain('fill="#a95f4a"');
    expect(page.innerHTML).toContain('stroke="#202427"');
    expect(page.innerHTML).not.toContain('fill="#286d55"');
    expect(page.innerHTML).not.toContain('stroke="#c8ead2"');
    expect(page.innerHTML).not.toContain('fill="#2563eb"');
    expect(page.innerHTML).not.toContain('C40 39 60 39 66 50');
    expect(pageText).toContain('MOVES AS A HORSE');
    expect(pageText).toContain('TURNS OVER: A SOLDIER');
    expect(pageText).toContain('Only the capturer learns what a face-down piece was.');
    expect(pageText).toContain('see a dark piece leave the board');
    expect(pageText).toContain('CAPTURED PIECE KNOWLEDGE');
    expect(pageText).toContain('RED KNOWS');
    expect(pageText).toContain('BLACK KNOWS');
  });

  it('bolds each Xiangqi Mahjong hand total in its caption', () => {
    const page = buildArticlePage('xiangqi-mahjong-32');
    const totals = [...page.querySelectorAll('.article-figure-caption strong')].map(
      (el) => el.textContent,
    );
    expect(totals).toEqual([
      '2 points',
      '1 point',
      '1 point',
      '2 points',
      '3 points',
      '7 points',
      '3 points',
      '3 points',
    ]);
    expect(page.querySelector('.article-figure-caption')?.textContent).not.toContain('**');
  });

  it('renders Banqi diagrams and states the Mistboard cannon rule clearly', () => {
    const page = buildArticlePage('banqi');
    const pageText = page.textContent ?? '';

    expect(pageText).not.toContain('[VISUAL:');
    expect(pageText).not.toContain('What is the capture order in banqi?');
    expect(pageText).toContain(
      'From strongest to weakest the order is general, advisor, elephant, chariot, horse, cannon, soldier',
    );
    expect(pageText).toContain('60 plies (30 moves each) pass with no flip and no capture');
    expect(pageText).toContain('keeps the 40-ply limit it began under');
    expect(pageText).toContain('The same position comes a third time');
    expect(pageText).toContain('You flip one face-down tile, or move one of your face-up pieces.');
    expect(pageText).toContain('One capture per turn');
    expect(pageText).toContain(
      'The cannon is the one piece that captures differently, by jumping.',
    );
    expect(pageText).toContain('The piece it jumps is called the screen.');
    expect(pageText).toContain(
      'When it does not capture, the cannon moves one square like every other piece.',
    );
    expect(pageText).not.toContain('Rules used on Mistboard');
    expect(pageText).not.toContain('Names');
    expect(pageText).not.toContain('any revealed enemy piece except a soldier can capture it');
    expect(pageText).not.toContain('It slides any distance');
    // The rules are drawn on the real board renderer with its own move hints:
    // every diagram is a live-board SVG, and at least one shows a capture ring.
    const boards = [...page.querySelectorAll('.article-figure svg.banqi-board')];
    expect(boards.length).toBeGreaterThanOrEqual(10);
    expect(
      page.querySelector('.article-figure svg.banqi-board circle.banqi-hint-capture'),
    ).not.toBeNull();
    expect(page.querySelector('.article-figure svg.banqi-board circle.banqi-hint')).not.toBeNull();
    // No custom panel diagrams left: no titled canvases, no HIGH/LOW.
    expect(pageText).not.toContain('CAPTURE RANK LADDER');
    expect(pageText).not.toContain('CANNON SCREEN CAPTURE');
    expect(pageText).not.toContain('HIGH');
    // The ladder is the jungle page's row: seven named slots.
    expect(page.querySelector('.article-figure svg.banqi-rank-ladder')).not.toBeNull();
    expect(page.innerHTML).toContain('aria-label="red advisor"');
    expect(page.textContent).not.toContain('What makes it Fortress Xiangqi');
    expect(page.textContent).not.toContain('chasing rule');
  });

  it('keeps the Fog Chess ending focused on play', () => {
    const page = buildArticlePage('dark-chess');
    const text = page.textContent ?? '';

    expect(text).not.toContain('The full source is AGPL-3.0');
    expect([...page.querySelectorAll('h2')].map((h) => h.textContent)).not.toContain('Names');
  });

  it('localizes zh-Hans Banqi diagram captions and the engine-game embed', async () => {
    // Loading the child page bypasses the usual global fetch mock. Fail if
    // markup inspection ever opens a real localhost connection again.
    const request = vi.spyOn(http, 'request').mockImplementation(() => {
      throw new Error('Article markup tests must not load embed pages');
    });
    try {
      const page = buildArticlePage('banqi', 'zh-Hans');
      // Keep it detached: connecting an iframe starts happy-dom navigation.

      const text = page.textContent ?? '';
      expect(text).toContain('第一次翻子之后。底色标出刚翻开的那个子。');
      expect(text).toContain('最大的在左边。');
      expect(text).toContain('吃子前。箭头就是这步吃子。');
      expect(text).not.toContain('Before the first flip.');
      expect(text).not.toContain('Before. The arrow is the capture.');
      // The engine game is a study-chapter embed, the same card every other
      // variant's rules page uses; its title is localized like any string.
      const embed = page.querySelector('iframe[src*="/embed/study/"]');
      expect(embed).not.toBeNull();
      expect(embed?.getAttribute('title')).toBe('暗棋：第 7 级对第 8 级，附注解');
      await setImmediate();
      expect(request).not.toHaveBeenCalled();
    } finally {
      request.mockRestore();
      document.body.replaceChildren();
    }
  });

  it('keeps fogged xiangqi blockers as question-mark pieces', () => {
    const page = buildArticlePage('dark-xiangqi');
    const figureText = [...page.querySelectorAll('.article-figure')]
      .map((figure) => figure.textContent)
      .join('');

    expect(figureText).toContain('?');
  });
});

describe('blog post read-next footer', () => {
  afterEach(() => {
    document.body.replaceChildren();
    vi.unstubAllEnvs();
  });

  // Live, not merely published: a scheduled post (dated ahead) is hidden in
  // production and has no footer of its own until its moment.
  const publishedBlogSlugs = (): string[] => {
    vi.stubEnv('DEV', false);
    return articles
      .filter(
        (article) =>
          article.kind === 'article' &&
          articleIsLive(article) &&
          article.showInIndex !== false &&
          article.noindex !== true &&
          article.publisher === 'mistboard',
      )
      .map((article) => article.slug);
  };

  // Exercise the real footer without building every post's unrelated boards,
  // diagrams and embeds again for each corpus-wide navigation assertion.
  const footerLinks = (slug: string): string[] => {
    const article = articles.find((article) => article.slug === slug)!;
    return [...(buildArticleFooter(article)?.querySelectorAll('.articles-index-card') ?? [])].map(
      (card) => card.getAttribute('href') ?? '',
    );
  };

  // The date ring has no topic signal, so a platform page whose neighbours by
  // date are unrelated variant write-ups names its own onward posts. Missing
  // slugs are skipped and the ring fills the rest, so the footer never shrinks.
  it('honours an author-chosen readNext list before the date ring', () => {
    // DEV so the page renders while it is still scheduled.
    vi.stubEnv('DEV', true);
    expect(footerLinks('pikafish')).toEqual([
      '/blog/xiangqi-online',
      '/blog/xiangqi-nnue-training',
      '/blog/pikafish-reveal-bug',
    ]);
  });

  // Every author-chosen readNext slug must resolve to an existing blog post
  // (rules pages are excluded from relatedArticles, so naming one silently
  // drops the slot).
  it('only names blog articles in readNext lists', () => {
    const blogSlugs = new Set(articles.filter((a) => a.kind === 'article').map((a) => a.slug));
    const broken: string[] = [];
    for (const a of articles) {
      if (a.kind !== 'article' || !a.readNext) continue;
      for (const target of a.readNext) {
        if (!blogSlugs.has(target)) broken.push(`${a.slug} -> ${target}`);
      }
    }
    expect(broken).toEqual([]);
  });

  // Engineering posts and player posts are two audiences; the footer keeps a
  // reader in the kind they came for while that kind has posts to offer. A
  // hand-picked readNext list still leads, so those posts are not checked here.
  it('offers posts of the same topic before the other kind', () => {
    vi.stubEnv('DEV', false);
    const post = (slug: string) => {
      const found = articles.find((a) => a.slug === slug);
      return found?.kind === 'article' ? found : undefined;
    };
    const topicOf = (slug: string) => post(slug)?.topic ?? 'players';
    const live = publishedBlogSlugs().filter((slug) => !post(slug)?.readNext);
    const engineering = live.filter((slug) => topicOf(slug) === 'engineering');
    expect(engineering.length).toBeGreaterThan(3);
    for (const slug of [...engineering, live.find((s) => topicOf(s) === 'players')!]) {
      const onward = footerLinks(slug).map((href) => topicOf(href.split('/').pop() ?? ''));
      expect(onward, slug).toEqual([topicOf(slug), topicOf(slug), topicOf(slug)]);
    }
  });

  // Brian, 2026-10-28: zuo-wenjing ended on the fortress/atomic post and
  // lai-ly-huynh on a jieqi post. A xiangqi deep dive's footer offers other
  // xiangqi deep dives first, then other xiangqi player posts, and nothing else.
  describe('xiangqi deep dives', () => {
    const post = (slug: string) => {
      const found = articles.find((a) => a.slug === slug);
      return found?.kind === 'article' ? found : undefined;
    };
    const isXiangqiPlayerPost = (slug: string) =>
      post(slug)?.game === 'xiangqi' && post(slug)?.topic !== 'engineering';
    const isXiangqiDeepDive = (slug: string) =>
      post(slug)?.homeRow === 'deep-dives' && isXiangqiPlayerPost(slug);
    const onwardSlugs = (slug: string) =>
      footerLinks(slug).map((href) => href.split('/').pop() ?? '');

    it('offers only xiangqi posts, other deep dives first', () => {
      vi.stubEnv('DEV', false);
      const deepDives = publishedBlogSlugs().filter(isXiangqiDeepDive);
      expect(deepDives).toEqual(expect.arrayContaining(['zuo-wenjing', 'lai-ly-huynh']));
      for (const slug of deepDives) {
        const onward = onwardSlugs(slug);
        // A content-language page walks its own language's posts, which can hold
        // fewer than three xiangqi posts; an English page always has three.
        if (!post(slug)?.sourceLang) expect(onward, slug).toHaveLength(3);
        expect(onward.length, slug).toBeGreaterThan(0);
        expect(onward.filter(isXiangqiPlayerPost), slug).toEqual(onward);
        // Deep dives lead: none follows a post that is not one.
        const firstOther = onward.findIndex((s) => !isXiangqiDeepDive(s));
        if (firstOther >= 0) {
          expect(onward.slice(firstOther).filter(isXiangqiDeepDive), slug).toEqual([]);
        }
      }
    });

    it('fills from deep dives on the pages Brian reported', () => {
      vi.stubEnv('DEV', false);
      for (const slug of ['zuo-wenjing', 'lai-ly-huynh']) {
        const onward = onwardSlugs(slug);
        expect(onward, slug).toHaveLength(3);
        expect(onward.filter(isXiangqiDeepDive), slug).toEqual(onward);
      }
    });

    // The field is the only signal, so a deep dive that forgets it would fall
    // back to the date ring's off-topic fill without a test noticing.
    it('every deep dive names its game', () => {
      const unmarked = articles
        .filter((a) => a.kind === 'article' && a.homeRow === 'deep-dives')
        .filter((a) => a.kind === 'article' && a.game === undefined)
        .map((a) => a.slug);
      expect(unmarked).toEqual([]);
    });

    // A post dated ahead is not offered before it goes live.
    it('never offers a post that is not live yet', () => {
      vi.stubEnv('DEV', false);
      const scheduled = articles.filter(
        (a) => a.kind === 'article' && a.game === 'xiangqi' && !articleIsLive(a),
      );
      for (const slug of publishedBlogSlugs().filter(isXiangqiDeepDive)) {
        const onward = onwardSlugs(slug);
        for (const a of scheduled) expect(onward, slug).not.toContain(a.slug);
      }
    });

    // Posts that name a game prefer other posts on the same game within the
    // same topic before falling back to other games in the date ring.
    it('prefers same-game posts on non-deep-dive posts that name a game', () => {
      vi.stubEnv('DEV', false);
      const onward = onwardSlugs('general-blunder-challenge');
      expect(onward).toHaveLength(3);
      for (const slug of onward) {
        expect(post(slug)?.game, slug).toBe('xiangqi');
      }
      const jieqiOnward = onwardSlugs('jieqi-openings');
      expect(jieqiOnward).toHaveLength(3);
      for (const slug of jieqiOnward) {
        expect(post(slug)?.game, slug).toBe('jieqi');
      }
    });
  });

  it('closes a blog post with three onward posts instead of nothing', () => {
    vi.stubEnv('DEV', false);
    const page = buildArticlePage('riverbank-cannon');
    const footer = page.querySelector('.article-footer');

    expect(footer).not.toBeNull();
    expect(footer?.querySelector('.article-footer-heading')?.textContent).toBe('Read next');
    expect(footer?.querySelectorAll('.articles-index-card')).toHaveLength(3);
  });

  // An English-only post read with a zh UI: the heading and dates follow the UI,
  // so the onward cards must too wherever the onward post has a zh version.
  it('localizes onward cards on an English-only page read in zh', () => {
    // DEV so the English-only draft renders; every published post has a zh version.
    vi.stubEnv('DEV', true);
    vi.stubGlobal('localStorage', { getItem: () => 'zh-Hans', setItem() {}, removeItem() {} });
    try {
      expect(isArticleTranslationPublished('fog-openings')).toBe(false);
      const footer = buildArticlePage('fog-openings').querySelector('.article-footer');
      expect(footer?.querySelector('.article-footer-heading')?.textContent).toBe('接着读');
      let checked = 0;
      for (const card of footer?.querySelectorAll('.articles-index-card') ?? []) {
        const slug = card.getAttribute('href')?.split('/').pop() ?? '';
        const target = articles.find((a) => a.slug === slug);
        if (!target || !isArticleTranslationPublished(slug)) continue;
        expect(card.getAttribute('href'), slug).toBe(`/zh-hans/blog/${slug}`);
        expect(card.textContent, slug).not.toContain(target.title);
        checked += 1;
      }
      expect(checked).toBeGreaterThan(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  // Rules docs already carry the variant rail as their onward path; a second
  // list of unrelated blog posts under it would be noise, not navigation.
  it('leaves rules pages on the variant rail alone', () => {
    expect(buildArticlePage('fog-xiangqi').querySelector('.article-footer')).toBeNull();
  });

  // The zh rules pages are machine-translated; each ends in one line sending a
  // reader who spots a bad term to the contact form, labelled with the page.
  // English has nothing to review.
  it('ends zh rules pages with a translation report link and leaves English without one', () => {
    expect(buildArticlePage('banqi').querySelector('.article-translate-note')).toBeNull();
    for (const [lang, text] of [
      ['zh-Hant', '看到翻譯問題？告訴我們'],
      ['zh-Hans', '看到翻译问题？告诉我们'],
    ] as const) {
      const note = buildArticlePage('banqi', lang).querySelector('.article-translate-note');
      expect(note?.textContent).toBe(text);
      const link = note?.querySelector('a');
      expect(link?.getAttribute('rel')).toBe('nofollow');
      const url = new URL(link?.getAttribute('href') ?? '', 'https://mistboard.com');
      expect(url.pathname).toMatch(/\/contact$/);
      expect(url.searchParams.get('about')).toMatch(/\/rules\/banqi$/);
    }
  });

  // The star marked a Mistboard post apart from a community one. With no
  // community posts it sat on every card as clutter, so it is gone everywhere
  // (2026-10-21); a mark for community posts can come back with the first one.
  it('puts no star on any article card', () => {
    vi.stubEnv('DEV', false);
    const surfaces = [
      buildArticlesIndex(),
      buildArticlePage('riverbank-cannon').querySelector('.article-footer'),
      buildHomeArticleCards(50, undefined, NO_AGE_CUT),
      buildHomeArticleCards(50, undefined, { ...NO_AGE_CUT, row: 'deep-dives' }),
    ];
    for (const surface of surfaces) {
      expect(surface?.textContent ?? '').not.toContain('★');
    }
  });

  // The whole point is that a reader who finishes a post has somewhere to go.
  // A post linking itself, or linking a page the index hides, is a dead end
  // wearing a card.
  it('never points a post at itself or at an unlisted page', () => {
    const listed = new Set(publishedBlogSlugs().map((slug) => `/blog/${slug}`));
    for (const slug of publishedBlogSlugs()) {
      const links = footerLinks(slug);
      // A translated page walks its OWN language's ring, so its trio is capped by
      // how many pages exist in that language. Three Vietnamese pages means two
      // onward links, not a broken footer: asserting a flat 3 here would force
      // the ring back to English and dead-end the reader it was built for.
      // A xiangqi deep dive is likewise capped by how many xiangqi posts exist
      // in its language: the Vietnamese Lại Lý Huynh page has one.
      const article = articles.find((a) => a.slug === slug);
      const xiangqiDeepDive =
        article?.kind === 'article' &&
        article.homeRow === 'deep-dives' &&
        article.game === 'xiangqi';
      // Live, like the footer itself: a sibling dated ahead is not yet a link.
      const pool = articles.filter(
        (a) =>
          a.kind === 'article' &&
          articleIsLive(a) &&
          a.publisher === 'mistboard' &&
          a.sourceLang === article?.sourceLang &&
          a.slug !== slug &&
          (!xiangqiDeepDive || (a.game === 'xiangqi' && a.topic !== 'engineering')),
      );
      const expected = Math.min(3, pool.length);
      expect(expected, `${slug} has no same-language siblings at all`).toBeGreaterThan(0);
      expect(links, `${slug} has no onward posts`).toHaveLength(expected);
      expect(links, `${slug} links itself`).not.toContain(`/blog/${slug}`);
      for (const href of links) {
        expect(listed, `${slug} links ${href}, which the index does not list`).toContain(href);
      }
    }
  });

  // Recency alone would hand all nine posts the same newest three, which makes
  // the row furniture rather than navigation. Walking the date ring from each
  // post is what keeps the trios distinct, so assert the property, not the
  // implementation.
  it('gives each post a different trio', () => {
    const seen = new Map<string, string>();
    for (const slug of publishedBlogSlugs()) {
      const key = footerLinks(slug).join(',');
      expect(seen.get(key), `${slug} repeats the row on ${seen.get(key)}`).toBeUndefined();
      seen.set(key, slug);
    }
  });

  // The row overrides the index's column ladder at two classes of specificity,
  // which outranks the index's own media queries. That is deliberate (three
  // cards in a two-column grid orphan one), but it means the footer owns the
  // whole ladder: without its own narrow-width rule the row stays three across
  // on a phone, and nothing else in the file can rescue it.
  it('collapses its own column ladder instead of inheriting the index one', () => {
    expect(articleStyles).toMatch(
      /\.article-footer \.article-footer-list \{[^}]*grid-template-columns: repeat\(3/,
    );
    expect(articleStyles).toMatch(
      /@media \(max-width: \d+px\) \{\s*\.article-footer \.article-footer-list \{\s*grid-template-columns: 1fr/,
    );
  });
});

describe('a game board that names its study', () => {
  const block = {
    kind: 'xq-replay',
    study: 'VSX0aLce/Ogrhzz2m',
    spec: {
      iccs: 'h2e2 h9g7',
      red: 'Red',
      black: 'Black',
      event: '2026 Shanghai Cup',
      resultText: '1-0',
      startPly: 41,
    },
    caption: 'Move 41 is the one to watch.',
  } satisfies XiangqiReplayBlock;

  it('renders that chapter embed at the start ply, titled with the event, in place of the stepper', () => {
    const figure = renderBlock(block);
    const frame = figure.querySelector('iframe');
    expect(frame?.getAttribute('src')).toBe('/embed/study/VSX0aLce/Ogrhzz2m?ply=41');
    expect(frame?.title).toBe('2026 Shanghai Cup');
    expect(frame?.classList.contains('article-embed-frame')).toBe(true);
    expect(frame?.style.aspectRatio).toBe('702 / 800');
    expect(figure.querySelector('figcaption')?.textContent).toBe(block.caption);
    expect(figure.dataset.pendingWidget).toBeUndefined();
  });

  it('opens on the start position when the spec has no start ply', () => {
    const { startPly: _, ...spec } = block.spec;
    const frame = renderBlock({ ...block, spec }).querySelector('iframe');
    expect(frame?.getAttribute('src')).toBe('/embed/study/VSX0aLce/Ogrhzz2m');
  });

  it('refuses a reference that is not studyId/chapterId', () => {
    expect(() => renderBlock({ ...block, study: 'VSX0aLce' })).toThrow(/studyId\/chapterId/);
    expect(() => renderBlock({ ...block, study: '../x/y?z' })).toThrow(/studyId\/chapterId/);
  });

  it('every study reference on a published page is well formed and points at one game', () => {
    const refs = new Map<string, string>();
    for (const article of articles) {
      const walk = (v: unknown): void => {
        if (Array.isArray(v)) {
          v.forEach(walk);
          return;
        }
        if (!v || typeof v !== 'object') return;
        const o = v as { kind?: string; study?: string; spec?: { iccs?: string } };
        if (o.kind === 'xq-replay' && o.study) {
          expect(o.study).toMatch(/^[A-Za-z0-9_-]{8}\/[A-Za-z0-9_-]{8}$/);
          const prior = refs.get(o.study);
          if (prior !== undefined) expect(o.spec?.iccs).toBe(prior);
          refs.set(o.study, o.spec?.iccs ?? '');
        }
        for (const x of Object.values(o)) walk(x);
      };
      walk(article);
    }
    expect(refs.size).toBeGreaterThanOrEqual(51);
  });
});

describe('Bilibili article block', () => {
  const block = {
    kind: 'bilibili',
    bvid: 'BV1xx411c7mD',
    title: 'A xiangqi lesson',
    caption: 'The cannon controls the river.',
  } satisfies BilibiliBlock;

  it('renders a lazy 16:9 player without autoplay and a plain watch link underneath', () => {
    const figure = renderBlock(block);
    const frame = figure.querySelector('iframe');
    expect(frame?.getAttribute('src')).toBe(
      'https://player.bilibili.com/player.html?bvid=BV1xx411c7mD&autoplay=0',
    );
    expect(frame?.getAttribute('loading')).toBe('lazy');
    expect(frame?.title).toBe(block.title);
    expect(frame?.style.aspectRatio).toBe('16 / 9');
    expect(frame?.getAttribute('width')).toBe('560');
    expect(frame?.getAttribute('height')).toBe('315');
    expect(frame?.hasAttribute('allowfullscreen')).toBe(true);
    expect(frame?.classList.contains('article-embed-frame')).toBe(false);
    const link = figure.querySelector('a');
    expect(link?.getAttribute('href')).toBe('https://www.bilibili.com/video/BV1xx411c7mD');
    expect(link?.textContent).toBe('Watch on Bilibili');
    expect(link?.target).toBe('_blank');
    expect(link?.rel).toBe('noopener');
    expect(figure.firstElementChild).toBe(frame);
    expect(figure.lastElementChild?.contains(link)).toBe(true);
    expect(figure.querySelector('figcaption')?.textContent).toContain(block.caption);
    expect(articleStyles).toMatch(/\.article-bilibili-frame \{[^}]*width: 100%;[^}]*height: auto;/);
  });

  it('keeps the fallback link without a caption and encodes the video ID in both URLs', () => {
    const figure = renderBlock({ ...block, bvid: 'BV1&autoplay=1#test', caption: undefined });
    const player = new URL(figure.querySelector('iframe')!.src);
    expect(player.searchParams.get('bvid')).toBe('BV1&autoplay=1#test');
    expect(player.searchParams.getAll('autoplay')).toEqual(['0']);
    expect(player.hash).toBe('');
    expect(figure.querySelector('a')?.getAttribute('href')).toBe(
      'https://www.bilibili.com/video/BV1%26autoplay%3D1%23test',
    );
    expect(figure.querySelector('figcaption')?.textContent).toBe('Watch on Bilibili');
  });

  it('extracts titles and captions in intros and sections while excluding the video ID', () => {
    const prose = articleProse({
      ...articles[0],
      intro: [block],
      sections: [{ heading: 'Lesson', blocks: [{ ...block, caption: undefined }] }],
    }).filter(({ path }) => path.includes('.bilibili['));
    expect(prose).toEqual([
      { path: 'intro[0].bilibili[0]', text: block.caption },
      { path: 'intro[0].bilibili[1]', text: block.title },
      { path: 'sections[0].blocks[0].bilibili[0]', text: block.title },
    ]);
  });
});

describe('image figure credit', () => {
  // xiangqiqipu.com's portraits are used on condition of a credit and a link
  // (permission of 2026-10-11), so an article figure can carry a linked credit.
  it('renders the credit as a link after the caption, opening in a new tab', () => {
    const el = renderBlock({
      kind: 'image-figure',
      src: '/player-photos/tang-dan.jpg',
      alt: 'A portrait.',
      caption: 'Tang Dan.',
      credit: { text: 'xiangqiqipu.com', href: 'https://www.xiangqiqipu.com/Player/View-33.html' },
    });
    const cap = el.querySelector('figcaption');
    expect(cap?.textContent).toBe('Tang Dan. Photo: xiangqiqipu.com');
    const link = cap?.querySelector('a');
    expect(link?.getAttribute('href')).toBe('https://www.xiangqiqipu.com/Player/View-33.html');
    expect(link?.target).toBe('_blank');
    expect(link?.rel).toBe('noopener');
  });

  it('labels the credit in the page language, keeping the source a link', () => {
    const block = {
      kind: 'image-figure' as const,
      src: '/a.jpg',
      alt: 'A.',
      caption: '孟繁睿。',
      credit: { text: '中国象棋协会', href: 'https://example.com/' },
    };
    for (const lang of ['zh-Hans', 'zh-Hant'] as const) {
      const cap = renderBlock(block, lang).querySelector('figcaption');
      expect(cap?.textContent).toBe('孟繁睿。 照片：中国象棋协会');
      expect(cap?.querySelector('a')?.textContent).toBe('中国象棋协会');
    }
  });

  it('keeps a caption without a credit as plain text', () => {
    const el = renderBlock({ kind: 'image-figure', src: '/a.jpg', alt: 'A.', caption: 'Plain.' });
    expect(el.querySelector('figcaption')?.textContent).toBe('Plain.');
    expect(el.querySelector('figcaption a')).toBeNull();
  });
});

describe('note block', () => {
  it('renders one paragraph of rich text in a bordered aside', () => {
    const el = renderBlock({
      kind: 'note',
      text: 'Spotted an error? [Tell us](/feedback) and we will **correct** it.',
    });
    expect(el.tagName).toBe('ASIDE');
    expect(el.className).toBe('article-note');
    const p = el.querySelector('p.article-note-text');
    expect(p?.textContent).toBe('Spotted an error? Tell us and we will correct it.');
    expect(p?.querySelector('a')?.getAttribute('href')).toBe('/feedback');
    expect(p?.querySelector('strong')?.textContent).toBe('correct');
  });

  it('names the note in a label above its text when it has one', () => {
    const el = renderBlock({ kind: 'note', label: 'As of October 24, 2026', text: 'jqe 0.1.0.' });
    expect(el.firstElementChild?.className).toBe('article-note-label');
    expect(el.firstElementChild?.textContent).toBe('As of October 24, 2026');
    expect(el.querySelector('p.article-note-text')?.textContent).toBe('jqe 0.1.0.');
    expect(
      renderBlock({ kind: 'note', text: 'x' }).querySelector('.article-note-label'),
    ).toBeNull();
  });

  it('styles the note with neutral tokens, not a warning colour', () => {
    const rule = articleStyles.match(/\.article-note \{[^}]*\}/)?.[0] ?? '';
    expect(rule).toContain('var(--site-border-soft)');
    expect(rule).not.toMatch(/warning|danger|error/);
  });
});

describe('image thumbnail crop', () => {
  it('applies an authored object-position', () => {
    const wrap = renderArticleThumbnail({
      kind: 'image',
      src: '/player-photos/cao-yanlei.jpg',
      position: 'center 12%',
    });
    expect(wrap.querySelector('img')?.style.objectPosition).toBe('center 12%');
  });
});

describe('player article contact note', () => {
  it('puts the corrections line below the article panel, about that article', () => {
    const page = buildArticlePage('zuo-wenjing');
    const notes = page.querySelectorAll('.article-contact-note');
    expect(notes).toHaveLength(1);
    expect(notes[0]?.closest('.article-sheet')).toBeNull();
    expect(notes[0]?.parentElement?.lastElementChild).toBe(notes[0]);
    expect(notes[0]?.textContent).toBe('Corrections or rights requests: contact us.');
    expect(notes[0]?.querySelector('a')?.getAttribute('href')).toBe(
      '/contact?about=%2Fblog%2Fzuo-wenjing',
    );
  });

  it('stays off articles that are not about a person', () => {
    expect(buildArticlePage('pikafish').querySelector('.article-contact-note')).toBeNull();
  });
});

describe('mountArticlePlayLinks', () => {
  afterEach(() => {
    for (const el of document.querySelectorAll('.landing-setup-overlay')) {
      el.remove();
    }
  });

  it('opens the Play a game dialog in place for unmodified play links', async () => {
    const container = document.createElement('div');
    const playLink = document.createElement('a');
    playLink.href = '/?play=computer&gameSpecId=xiangqi&engineId=pikafish-xiangqi-level-8';
    playLink.textContent = 'Play Pikafish';
    const analysisLink = document.createElement('a');
    analysisLink.href = '/analysis/xiangqi';
    analysisLink.textContent = 'Analyze';
    container.append(playLink, analysisLink);
    document.body.append(container);

    const stop = mountArticlePlayLinks(container);
    try {
      const click = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
      playLink.dispatchEvent(click);
      expect(click.defaultPrevented).toBe(true);

      // Modified click (open in new tab) must fall through to native navigation.
      const modClick = new MouseEvent('click', {
        bubbles: true,
        cancelable: true,
        button: 0,
        metaKey: true,
      });
      playLink.dispatchEvent(modClick);
      expect(modClick.defaultPrevented).toBe(false);

      // Non-play links are untouched.
      const otherClick = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
      analysisLink.dispatchEvent(otherClick);
      expect(otherClick.defaultPrevented).toBe(false);

      // Wait for the dynamic import of landing-play to open the shared dialog.
      await vi.waitFor(() => {
        expect(document.querySelector('.landing-setup-overlay')).not.toBeNull();
      });
    } finally {
      stop();
      container.remove();
    }
  });
});
