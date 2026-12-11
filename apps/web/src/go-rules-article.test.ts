import { classifyGoRepetition } from '@mistboard/board-render';
import {
  checkGoMove,
  createGoState,
  GO_DEFAULT_KOMI,
  isPublicGameSpec,
  playGoMove,
  resumeGoPlay,
} from '@mistboard/game';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { hasTranslation, translateArticle, translateArticleText } from './article-i18n.js';
import { loadArticleI18n } from './article-i18n-runtime.js';
import { articleProse } from './article-prose.js';
import { goArticle } from './articles/content/go.js';
import type { Article } from './articles/types.js';
import { articles, findArticle } from './articles-data.js';
import {
  GO_CAPTURE_AFTER_SVG,
  GO_CAPTURE_BEFORE_SVG,
  GO_KO_SVG,
  GO_RULES_CAPTURE_BEFORE,
  GO_RULES_KO_BEFORE,
  GO_RULES_SCORED,
  GO_RULES_TWO_EYES,
  GO_SCORED_SVG,
  GO_TWO_EYES_SVG,
  goRulesKoAfterCapture,
  goRulesPlay,
  goRulesPoint,
  goRulesPosition,
  goRulesScore,
} from './go-rules-diagrams.js';
import { loadAppI18nDomains, t } from './i18n/catalog.js';

const place = (name: string) => ({ type: 'place' as const, point: goRulesPoint(name) });

function articleText(article: Article): string {
  const parts: string[] = [article.title];
  const blocks = [
    ...(article.intro ?? []),
    ...article.sections.flatMap((s) => [s.heading, ...(s.blocks ?? [])]),
  ];
  for (const block of blocks) {
    if (typeof block === 'string') parts.push(block);
    else if (block.kind === 'paragraph') parts.push(block.text);
    else if (block.kind === 'raw-svg' && block.caption) parts.push(block.caption);
  }
  return parts.join('\n');
}

const prose = articleText(goArticle);

// The page is a draft until Go is public: production serves no /rules/go, and
// the rail leaves it out.
const goPublic = isPublicGameSpec('go');

describe('Go rules diagrams are legal and show what the text says', () => {
  it('parses every position', () => {
    for (const text of [
      GO_RULES_CAPTURE_BEFORE,
      GO_RULES_KO_BEFORE,
      GO_RULES_TWO_EYES,
      GO_RULES_SCORED,
    ])
      expect(() => goRulesPosition(text)).not.toThrow();
  });

  it('capture: Black E4 takes the two white stones on E5 and E6', () => {
    const played = playGoMove(goRulesPosition(GO_RULES_CAPTURE_BEFORE), place('E4'));
    if (!played.ok) throw new Error(played.reason);
    expect([...played.captured].sort((a, b) => a - b)).toEqual(
      [goRulesPoint('E5'), goRulesPoint('E6')].sort((a, b) => a - b),
    );
    expect(played.state.board[goRulesPoint('E5')]).toBeNull();
    expect(played.state.board[goRulesPoint('E6')]).toBeNull();
  });

  it('ko: White E5 takes F5, Black may not retake at once, and may after an exchange elsewhere', () => {
    const after = goRulesKoAfterCapture();
    expect(after.board[goRulesPoint('F5')]).toBeNull();
    expect(checkGoMove(after, place('F5'))).toMatchObject({ ok: false, reason: 'superko' });
    expect(classifyGoRepetition(after, goRulesPoint('F5'))).toBe('ko');
    const exchanged = goRulesPlay(goRulesPlay(after, 'A9'), 'J1');
    expect(checkGoMove(exchanged, place('F5'))).toMatchObject({ ok: true });
  });

  it('two eyes: White may play on neither eye, both are suicide', () => {
    const state = goRulesPosition(GO_RULES_TWO_EYES);
    expect(state.turn).toBe('white');
    expect(checkGoMove(state, place('A1'))).toMatchObject({ ok: false, reason: 'suicide' });
    expect(checkGoMove(state, place('C1'))).toMatchObject({ ok: false, reason: 'suicide' });
  });

  it('scored: with B3 dead, Black 41 and White 40, White wins by 6 on 7 komi', () => {
    const score = goRulesScore();
    expect(score).toMatchObject({
      black: 41,
      white: 40,
      neutral: 0,
      komi: 7,
      winner: 'white',
      margin: 6,
    });
    expect(prose).toContain('Black has 41 points and White 40');
    expect(prose).toContain('White has 47 against Black’s 41, so White wins by 6 points');
  });

  it('passes: two in a row count, a stone between them does not, and resume hands the move to the first passer', () => {
    const start = goRulesPosition('9/9/9/9/9/9/9/9/9 b 0 0,0 7');
    const pass = { type: 'pass' as const };
    const once = playGoMove(start, pass);
    if (!once.ok) throw new Error(once.reason);
    const broken = playGoMove(once.state, place('E5'));
    if (!broken.ok) throw new Error(broken.reason);
    expect(broken.state.phase).toBe('play');
    expect(broken.state.consecutivePasses).toBe(0);
    const twice = playGoMove(once.state, pass);
    if (!twice.ok) throw new Error(twice.reason);
    expect(twice.state.phase).toBe('scoring');
    const resumed = resumeGoPlay(twice.state);
    if (!resumed.ok) throw new Error(resumed.reason);
    expect(resumed.state.turn).toBe('black');
  });

  it('renders each figure with a title and its board', () => {
    for (const svg of [
      GO_CAPTURE_BEFORE_SVG,
      GO_CAPTURE_AFTER_SVG,
      GO_KO_SVG,
      GO_TWO_EYES_SVG,
      GO_SCORED_SVG,
    ]) {
      const html = svg();
      expect(html).toMatch(/^<svg [^>]*class="go-board go-board--9"[^>]*><title>Go board: /);
    }
  });
});

describe('Go rules page copy', () => {
  it('is 600 to 900 words', () => {
    const words = prose.split(/\s+/).filter(Boolean).length;
    expect(words).toBeGreaterThanOrEqual(600);
    expect(words).toBeLessThanOrEqual(900);
  });

  it('keeps the copy rules: no em dash, no squares, no CJK', () => {
    // Every English string on the page, headings, captions and the summary included.
    const tagline = goArticle.kind === 'rules' ? (goArticle.tagline ?? '') : '';
    const english = [prose, goArticle.summary, tagline].join('\n');
    expect(english).not.toContain('—');
    expect(english).not.toMatch(/square/i);
    const cjk = /[぀-ヿ㐀-鿿가-힯豈-﫿＀-￯]/;
    // Planted cases the check must catch: simplified, traditional, kana, a full-width comma.
    for (const planted of ['围棋', '圍棋', 'ご', '，']) expect(planted).toMatch(cjk);
    expect(english).not.toMatch(cjk);
  });

  it('has the rule sections in a newcomer’s order, then the example game, the questions and the play closing', () => {
    expect(goArticle.sections.map((s) => s.heading)).toEqual([
      'Placing and capturing',
      'Forbidden moves',
      'Ending the game',
      'Counting',
      'Level 7 against Level 8',
      'Common questions',
      'Play on Mistboard',
    ]);
  });

  it('defines each Go term in plain words where it first appears', () => {
    for (const definition of [
      'you may pass: you skip your turn',
      'liberties are the empty points right next to it',
      'An eye is an empty point that one group surrounds',
      'This is the ko rule',
      'Dead stones are stones that would surely be captured',
      'Those surrounded points are your territory',
      'extra points, called komi',
    ])
      expect(prose).toContain(definition);
  });

  it('says near the top that the games follow Chinese rules, with the kernel’s komi', () => {
    // Decided 2026-12-01: Mistboard's Go follows Chinese rules and says so.
    expect(createGoState({ size: 9 }).rules).toEqual({ ruleset: 'chinese', komi: GO_DEFAULT_KOMI });
    const intro = (goArticle.intro ?? [])
      .map((block) =>
        typeof block === 'string' ? block : block.kind === 'paragraph' ? block.text : '',
      )
      .join('\n');
    expect(intro).toContain('Chinese rules of Go');
    expect(prose).toContain(`White gets ${GO_DEFAULT_KOMI} extra points, called komi`);
    // Decided 2026-12-09: whole-number komi, so equal totals are a draw.
    expect(GO_DEFAULT_KOMI).toBe(7);
    expect(prose).toContain('If the two totals come out equal, the game is a draw.');
    expect(prose).not.toContain('never end in a tie');
    expect(goArticle.summary).toContain('under Chinese rules');
    expect(prose).toContain('it is how the Chinese rules count');
  });

  it('ends on the play closing', () => {
    const last = goArticle.sections.at(-1);
    expect(last?.blocks?.at(-1)).toMatchObject({ kind: 'cta' });
  });
});

describe('Go rules page is a rules article (#1231)', () => {
  it('is in the registry once, dated, and a draft until Go is public', () => {
    expect(findArticle('go')).toBe(goArticle);
    expect(articles.filter((article) => article.slug === 'go')).toHaveLength(1);
    expect(goArticle.noindex).toBeUndefined();
    expect(goArticle.showInIndex).toBeUndefined();
    expect(goArticle.status).toBe(goPublic ? 'published' : 'draft');
    expect(goArticle.publishedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(goArticle.thumbnail).toMatchObject({ kind: 'svg' });
    expect(goArticle.tldr).toHaveLength(3);
  });

  it('has its Chinese titles through the site’s article translation', () => {
    expect(translateArticle(goArticle, 'zh-Hans').title).toBe('围棋规则');
    expect(translateArticle(goArticle, 'zh-Hant').title).toBe('圍棋規則');
  });
});

describe('Go rules page in Chinese', () => {
  const FIGURES = [
    GO_CAPTURE_BEFORE_SVG,
    GO_CAPTURE_AFTER_SVG,
    GO_KO_SVG,
    GO_TWO_EYES_SVG,
    GO_SCORED_SVG,
  ];
  const figureTitle = (svg: () => string) => /<title>([^<]*)<\/title>/.exec(svg())?.[1] ?? '';
  const english = () => [
    ...[...articleProse(goArticle)].map(({ text }) => text),
    ...FIGURES.map(figureTitle),
  ];

  it('translates every string and figure title in both scripts', () => {
    expect(english().length).toBeGreaterThan(40);
    for (const lang of ['zh-Hans', 'zh-Hant'] as const)
      expect(english().filter((text) => !hasTranslation(lang, text))).toEqual([]);
    // A planted English string is reported as untranslated.
    expect(hasTranslation('zh-Hans', 'An untranslated sentence.')).toBe(false);
  });

  it('keeps simplified characters out of the traditional page', () => {
    const simplified =
      /[与围规则双棋盘气块剩颜图战这着们时说对关见长无从为让选级复条样难盘数马认输负单贴]/;
    const traditional =
      /[與圍規則雙棋盤氣塊剩顏圖戰這們時說對關見長無從為讓選級複條樣難數馬認輸負單貼]/g;
    const simplifiedOnly = (text: string) => simplified.test(text.replace(traditional, ''));
    expect(simplifiedOnly('围棋规则')).toBe(true);
    const leaked = english()
      .map((text) => translateArticleText('zh-Hant', text))
      .filter(simplifiedOnly);
    expect(leaked).toEqual([]);
  });

  it('keeps the points, scores and bold leads of the English', () => {
    const facts = (text: string) => [...new Set(text.match(/[A-J]?\d+(?:\.\d+)?/g) ?? [])];
    for (const text of english())
      for (const lang of ['zh-Hans', 'zh-Hant'] as const) {
        const zh = translateArticleText(lang, text);
        for (const fact of facts(text)) expect(facts(zh), text).toContain(fact);
        expect(zh.split('**').length, text).toBe(text.split('**').length);
      }
  });

  it('quotes the scoring buttons by the labels the game screen shows', async () => {
    await loadAppI18nDomains();
    for (const lang of ['zh-Hans', 'zh-Hant'] as const) {
      const page = english()
        .map((text) => translateArticleText(lang, text))
        .join('\n');
      expect(page).toContain(t('live.goAccept', {}, lang));
      expect(page).toContain(t('live.goResume', {}, lang));
    }
  });

  it('localizes the figure titles on the zh page', async () => {
    const { buildArticlePage } = await import('./articles.js');
    await loadArticleI18n('zh-Hant');
    window.history.replaceState(null, '', '/zh-hant/rules/go');
    try {
      // happy-dom drops what follows an inline <style>, so the board labels are
      // the next test's. The route passes the language it read from the URL (pages-static.ts).
      const page = buildArticlePage('go', 'zh-Hant');
      const boards = [...page.querySelectorAll('svg.go-board')];
      expect(boards).toHaveLength(5);
      for (const board of boards) {
        expect(board.querySelector('title')?.textContent).toMatch(/^圍棋棋盤：/);
      }
    } finally {
      window.history.replaceState(null, '', '/');
    }
  });

  it('marks every board label as not to be translated', () => {
    // The article dictionary reads a lone "D" as a draw (和), and the zh pages
    // translate any diagram text not marked translate="no" (localizeSvgMarkup).
    const unmarked = (svg: string) =>
      [...svg.matchAll(/<text\b([^>]*)>([^<]*)/g)]
        .filter(([, attrs]) => !/\btranslate="no"/.test(attrs!))
        .map(([, , label]) => label);
    expect(unmarked('<text x="1">D</text>')).toEqual(['D']);
    for (const svg of FIGURES) {
      expect(svg().match(/<text\b/g)).toHaveLength(18);
      expect(unmarked(svg())).toEqual([]);
    }
  });
});

describe('Go rules page render', () => {
  afterEach(() => {
    document.body.replaceChildren();
    vi.unstubAllEnvs();
  });

  it.skipIf(!goPublic)(
    'renders the title and the computer and friend buttons at the top and the bottom, flag or no flag',
    async () => {
      const { buildArticlePage } = await import('./articles.js');
      for (const flag of ['true', 'false']) {
        vi.stubEnv('VITE_GO_ENABLED', flag);
        const page = buildArticlePage('go');
        document.body.replaceChildren(page);
        expect(page.querySelector('h1')?.textContent).toBe('How to play Go');
        expect(page.querySelectorAll('svg.go-board')).toHaveLength(5);
        const hrefs = [
          ...page.querySelectorAll<HTMLAnchorElement>('a.article-cta[href*="gameSpecId=go"]'),
        ].map((a) => a.getAttribute('href'));
        expect(hrefs, flag).toEqual([
          '/?play=computer&gameSpecId=go',
          '/?play=friend&gameSpecId=go',
          '/?play=computer&gameSpecId=go',
          '/?play=friend&gameSpecId=go',
        ]);
        expect(page.querySelector('.article-cta-playtest-note')).toBeNull();
      }
    },
  );

  it('joins the rules rail once Go is public, its own and another page’s', async () => {
    const { buildArticlePage } = await import('./articles.js');
    for (const slug of ['go', 'gomoku']) {
      const links = [
        ...buildArticlePage(slug).querySelectorAll<HTMLAnchorElement>(
          '.article-variant-sidebar a[href="/rules/go"]',
        ),
      ];
      expect(links, slug).toHaveLength(goPublic ? 1 : 0);
      if (!goPublic) continue;
      expect(links[0]?.getAttribute('aria-current'), slug).toBe(slug === 'go' ? 'page' : null);
    }
  });

  it.skipIf(!goPublic)(
    'sits between Xiangqi Mahjong and Gomoku in the rail, as on the shelf',
    async () => {
      const { listedRulesArticles } = await import('./articles.js');
      const slugs = listedRulesArticles().map((article) => article.slug);
      const at = slugs.indexOf('go');
      expect(slugs.slice(at - 1, at + 2)).toEqual(['xiangqi-mahjong-32', 'go', 'gomoku']);
    },
  );
});
