import { classifyGoRepetition } from '@mistboard/board-render';
import {
  checkGoMove,
  createGoState,
  GO_DEFAULT_KOMI,
  playGoMove,
  resumeGoPlay,
} from '@mistboard/game';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Article } from './articles/types.js';
import { findArticle } from './articles-data.js';
import { GO_RULES_ARTICLE } from './go-rules-article.js';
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
import { goRulesArticleForRoute } from './go-rules-route.js';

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

const prose = articleText(GO_RULES_ARTICLE);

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
    const tagline = GO_RULES_ARTICLE.kind === 'rules' ? (GO_RULES_ARTICLE.tagline ?? '') : '';
    const english = [prose, GO_RULES_ARTICLE.summary, tagline].join('\n');
    expect(english).not.toContain('—');
    expect(english).not.toMatch(/square/i);
    const cjk = /[぀-ヿ㐀-鿿가-힯豈-﫿＀-￯]/;
    // Planted cases the check must catch: simplified, traditional, kana, a full-width comma.
    for (const planted of ['围棋', '圍棋', 'ご', '，']) expect(planted).toMatch(cjk);
    expect(english).not.toMatch(cjk);
  });

  it('has the rule sections in a newcomer’s order, then the example game, the questions and the play closing', () => {
    expect(GO_RULES_ARTICLE.sections.map((s) => s.heading)).toEqual([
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
    const intro = (GO_RULES_ARTICLE.intro ?? [])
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
    expect(GO_RULES_ARTICLE.summary).toContain('under Chinese rules');
    expect(prose).toContain('it is how the Chinese rules count');
  });

  it('ends on the play closing', () => {
    const last = GO_RULES_ARTICLE.sections.at(-1);
    expect(last?.blocks?.at(-1)).toMatchObject({ kind: 'cta' });
  });
});

describe('Go rules page stays out of the article registry', () => {
  it('is not a listed article', () => {
    expect(findArticle('go')).toBeUndefined();
    expect(GO_RULES_ARTICLE.noindex).toBe(true);
    expect(GO_RULES_ARTICLE.showInIndex).toBe(false);
  });

  it('mounts only for /rules/go in English, offered and admitted', async () => {
    const open = { offered: () => true, admitted: () => true };
    expect(await goRulesArticleForRoute('go', null, '/rules/go', open)).toBe(GO_RULES_ARTICLE);
    expect(await goRulesArticleForRoute('go', 'zh-hans', '/zh-hans/rules/go', open)).toBeNull();
    expect(await goRulesArticleForRoute('go', null, '/learn/go', open)).toBeNull();
    expect(await goRulesArticleForRoute('xiangqi', null, '/rules/xiangqi', open)).toBeNull();
    expect(
      await goRulesArticleForRoute('go', null, '/rules/go', {
        offered: () => false,
        admitted: () => true,
      }),
    ).toBeNull();
    // A forged admin hint on the server's not-found shell still gets nothing.
    expect(
      await goRulesArticleForRoute('go', null, '/rules/go', {
        offered: () => true,
        admitted: () => false,
      }),
    ).toBeNull();
  });
});

describe('Go rules page render', () => {
  afterEach(() => {
    document.body.replaceChildren();
    vi.unstubAllEnvs();
  });

  it('renders the title and the computer and friend buttons at the top and the bottom for a viewer Go is offered to', async () => {
    vi.stubEnv('VITE_GO_ENABLED', 'true');
    const { buildArticlePageFrom } = await import('./articles.js');
    const page = buildArticlePageFrom(GO_RULES_ARTICLE);
    document.body.append(page);
    expect(page.querySelector('h1')?.textContent).toBe('How to play Go');
    expect(page.querySelectorAll('svg.go-board')).toHaveLength(5);
    const hrefs = [
      ...page.querySelectorAll<HTMLAnchorElement>('a.article-cta[href*="gameSpecId=go"]'),
    ].map((a) => a.getAttribute('href'));
    expect(hrefs).toEqual([
      '/?play=computer&gameSpecId=go',
      '/?play=friend&gameSpecId=go',
      '/?play=computer&gameSpecId=go',
      '/?play=friend&gameSpecId=go',
    ]);
    expect(page.querySelector('.article-cta-playtest-note')).toBeNull();
  });
});
