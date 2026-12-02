import {
  applyChineseCheckersMove,
  CHINESE_CHECKERS_DEFAULT_RULES,
  chineseCheckersCornerHoles,
  chineseCheckersHoleName,
  chineseCheckersHomeHoles,
  chineseCheckersMoveRejection,
  createChineseCheckersGame,
  getChineseCheckersDestinations,
} from '@mistboard/game';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Article } from './articles/types.js';
import { articles, findArticle } from './articles-data.js';
import {
  CHINESE_CHECKERS_RULES_ARTICLE,
  CHINESE_CHECKERS_RULES_PLAY_HREF,
} from './chinese-checkers-rules-article.js';
import {
  CC_BLOCKER_SVG,
  CC_CHAIN_SVG,
  CC_FINISH_SVG,
  CC_HOP_SVG,
  CC_RULES_CHAIN_STOPS,
  CC_START_SVG,
  CC_STEP_SVG,
  ccRulesBlocker,
  ccRulesChainHop,
  ccRulesChainPosition,
  ccRulesFinish,
  ccRulesHole,
  ccRulesHopPosition,
  ccRulesPlay,
  ccRulesPosition,
  ccRulesSingleHop,
  ccRulesStepPosition,
} from './chinese-checkers-rules-diagrams.js';
import { chineseCheckersRulesArticleForRoute } from './chinese-checkers-rules-route.js';
import { webVariantTenantForSpecId } from './variant-tenant/registry.js';

const holes = (text: string) => text.split(' ').map(ccRulesHole);
const RED_HOME = chineseCheckersHomeHoles('red', 15).map((id) => chineseCheckersHoleName(id));
const BLUE_HOME = chineseCheckersHomeHoles('blue', 15).map((id) => chineseCheckersHoleName(id));
const sorted = (ids: readonly number[]) => [...ids].sort((a, b) => a - b);

function articleText(article: Article): string {
  const parts: string[] = [
    article.title,
    article.kind === 'rules' ? (article.tagline ?? '') : '',
    article.summary ?? '',
  ];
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

const prose = articleText(CHINESE_CHECKERS_RULES_ARTICLE);

describe('Chinese checkers rules: the numbers and rules the text states', () => {
  it('the room plays 15 pieces a side on 121 holes, Red first, no ending in a side corner', () => {
    expect(CHINESE_CHECKERS_DEFAULT_RULES).toMatchObject({
      piecesPerSide: 15,
      mayEndInNeutralCorner: false,
      winRule: 'filled-target',
      noMoveRule: 'loss',
      maxPlies: 400,
    });
    const start = createChineseCheckersGame(CHINESE_CHECKERS_DEFAULT_RULES);
    expect(start.board).toHaveLength(121);
    expect(start.turn).toBe('red');
    expect(start.board.filter((side) => side === 'red')).toHaveLength(15);
    expect(sorted(chineseCheckersHomeHoles('red', 15))).toEqual(
      sorted(start.board.flatMap((side, id) => (side === 'red' ? [id] : []))),
    );
    expect(prose).toContain('121 holes');
    expect(prose).toContain('15 pieces');
    expect(prose).toContain('Red moves first');
    expect(prose).toContain('400 moves');
  });

  it('step: a lone piece reaches its six neighbors and nothing else', () => {
    const state = ccRulesStepPosition();
    expect(sorted(getChineseCheckersDestinations(state, ccRulesHole('i9')))).toEqual(
      sorted(holes('j9 h9 i10 h10 j8 i8')),
    );
  });

  it('single hop: over a Blue piece, which stays on the board', () => {
    const hop = ccRulesSingleHop();
    expect(hop.path).toEqual(holes('i9 k9'));
    expect(hop.after.board[ccRulesHole('j9')]).toBe('blue');
    expect(hop.after.board[ccRulesHole('k9')]).toBe('red');
  });

  it('hops jump one piece only, of either color, never a gap', () => {
    const state = ccRulesHopPosition();
    const reach = getChineseCheckersDestinations(state, ccRulesHole('i9'));
    // Over Blue j9 to k9, then over Red k10 to k11.
    expect(reach).toEqual(expect.arrayContaining(holes('k9 k11')));
    // Nothing beyond an empty hole: no long jump to k9's far side along the rank.
    expect(reach).not.toContain(ccRulesHole('m9'));
  });

  it('chain: three hops that turn, and the piece may stop after the first or second', () => {
    const chain = ccRulesChainHop();
    expect(chain.path).toEqual(holes('i9 k9 k11 i11'));
    expect(chain.after.status.type).toBe('playing');
    const before = ccRulesChainPosition();
    const reach = getChineseCheckersDestinations(before, ccRulesHole('i9'));
    for (const stop of CC_RULES_CHAIN_STOPS) {
      expect(reach).toContain(ccRulesHole(stop));
      expect(() => ccRulesPlay(before, 'i9', stop)).not.toThrow();
    }
  });

  it('side corners: a hop chain passes through one but a move cannot end there', () => {
    const state = ccRulesPosition(
      [...RED_HOME.filter((name) => name !== 'i5'), 'l7'],
      [...BLUE_HOME.filter((name) => name !== 'h13' && name !== 'i13'), 'm7', 'm8'],
    );
    expect(chineseCheckersCornerHoles('southeast')).toContain(ccRulesHole('n7'));
    expect(
      chineseCheckersMoveRejection(state, { from: ccRulesHole('l7'), to: ccRulesHole('n7') }),
    ).not.toBeNull();
    expect(getChineseCheckersDestinations(state, ccRulesHole('l7'))).not.toContain(
      ccRulesHole('n7'),
    );
    const through = ccRulesPlay(state, 'l7', 'l9');
    expect(through.path).toEqual(holes('l7 n7 l9'));
    expect(prose).toContain(
      'may pass through the four side points, but a move cannot finish in one',
    );
  });

  it('finish: filling the target wins, and the game ends there', () => {
    const finish = ccRulesFinish();
    expect(finish.after.status).toEqual({ type: 'finished', winner: 'red', reason: 'home' });
  });

  it('blocker: a Blue piece left in Red’s target does not stop Red winning', () => {
    const blocker = ccRulesBlocker();
    expect(blocker.after.board[ccRulesHole('g14')]).toBe('blue');
    expect(blocker.after.status).toEqual({ type: 'finished', winner: 'red', reason: 'home' });
    // Red has a piece outside its target and has still won.
    const target = new Set(chineseCheckersHomeHoles('blue', 15));
    expect(blocker.after.board.some((side, id) => side === 'red' && !target.has(id))).toBe(true);
  });

  it('a move into your own starting triangle can win the game for your opponent', () => {
    // Blue holds 14 of Red's 15 home holes; Red steps its own piece into the last one.
    const state = ccRulesPosition(
      [...BLUE_HOME.filter((name) => name !== 'i13'), 'i6'],
      [...RED_HOME.filter((name) => name !== 'i5'), 'j7'],
    );
    const result = applyChineseCheckersMove(state, {
      from: ccRulesHole('i6'),
      to: ccRulesHole('i5'),
    });
    if (!result.ok) throw new Error(result.reason);
    expect(result.state.status).toEqual({ type: 'finished', winner: 'blue', reason: 'home' });
    expect(prose).toContain(
      'a move back into your own starting triangle can fill your opponent’s target and win the game for them',
    );
  });

  it('renders each figure with a title and its board', () => {
    for (const svg of [
      CC_START_SVG,
      CC_STEP_SVG,
      CC_HOP_SVG,
      CC_CHAIN_SVG,
      CC_FINISH_SVG,
      CC_BLOCKER_SVG,
    ]) {
      const html = svg();
      expect(html).toMatch(
        /^<svg style="width:min\(100%,420px\);margin:0 auto" class="cc-board"[^>]*><title>Chinese checkers board: /,
      );
    }
    expect(CC_CHAIN_SVG().match(/class="cc-last-hop"/g)).toHaveLength(2);
    expect(CC_STEP_SVG().match(/class="cc-hint"/g)?.length ?? 0).toBeGreaterThan(0);
  });
});

describe('Chinese checkers rules page: copy and shape', () => {
  it('has five or six sections before the closing call to play, each with a heading', () => {
    const sections = CHINESE_CHECKERS_RULES_ARTICLE.sections;
    expect(sections.length - 1).toBeGreaterThanOrEqual(5);
    expect(sections.length - 1).toBeLessThanOrEqual(6);
    for (const section of sections) expect(section.heading.length).toBeGreaterThan(0);
  });

  it('ends on the play button, with nothing after it', () => {
    const last = CHINESE_CHECKERS_RULES_ARTICLE.sections.at(-1)!;
    const block = last.blocks?.at(-1);
    expect(block).toMatchObject({ kind: 'cta' });
    if (block?.kind !== 'cta') throw new Error('no cta');
    expect(block.buttons[0]).toMatchObject({
      href: '/?play=computer&gameSpecId=chinese-checkers',
      emphasis: 'primary',
    });
    expect(CHINESE_CHECKERS_RULES_PLAY_HREF).toBe('/?play=computer&gameSpecId=chinese-checkers');
  });

  it('has four to six diagrams, each with a caption', () => {
    const figures = CHINESE_CHECKERS_RULES_ARTICLE.sections.flatMap((s) =>
      (s.blocks ?? []).filter((b) => typeof b !== 'string' && b.kind === 'raw-svg'),
    );
    expect(figures.length).toBeGreaterThanOrEqual(4);
    expect(figures.length).toBeLessThanOrEqual(6);
    for (const figure of figures) {
      if (typeof figure === 'string' || figure.kind !== 'raw-svg') continue;
      expect(figure.caption?.length ?? 0).toBeGreaterThan(0);
    }
  });

  it('writes plain American English with no em dashes, squares or Chinese characters', () => {
    expect(prose).not.toMatch(/\u2014/);
    expect(prose).not.toMatch(/\bsquares?\b/i);
    expect(prose).not.toMatch(/[\u3400-\u9fff]/);
    expect(prose).not.toMatch(/\b(colour|neighbour|centre|favour)/i);
    expect(prose).toContain('holes');
  });

  it('describes the setup dialog the tenant offers: clocks, levels, side, casual', () => {
    const landing = webVariantTenantForSpecId('chinese-checkers')?.landing;
    expect(landing?.timePresetIds).toEqual(['1m1', '3m2', '5m5', '10m5']);
    expect(prose).toContain('1+1, 3+2, 5+5 and 10+5');
    expect(landing?.engineOptions?.map((option) => option.name)).toEqual(
      [1, 2, 3, 4, 5, 6, 7, 8].map((level) => `Bot Level ${level}`),
    );
    expect(prose).toContain('eight levels from 1 to 8');
    expect(landing?.capabilities?.supportsRated).toBe(false);
    expect(prose).toContain('not rated');
    // The dialog hides its Red/Blue/Random row for this variant, so the page
    // must not offer a side choice the player cannot make.
    expect(landing?.hideColorPicker).toBe(true);
    expect(prose).not.toMatch(/as Red, as Blue|choose (your )?(side|color)/i);
    expect(prose).toContain('side picked at random');
  });

  it('stays out of the registry, so no prerender, index, sitemap or feed lists it', () => {
    expect(findArticle('chinese-checkers')).toBeUndefined();
    expect(articles.some((article) => article.slug === 'chinese-checkers')).toBe(false);
    expect(CHINESE_CHECKERS_RULES_ARTICLE).toMatchObject({ noindex: true, showInIndex: false });
  });
});

describe('Chinese checkers rules route gate', () => {
  const open = { offered: () => true, admitted: () => true };
  const path = '/rules/chinese-checkers';

  it('mounts the page only when the build offers it and the server admitted the response', async () => {
    await expect(
      chineseCheckersRulesArticleForRoute('chinese-checkers', null, path, open),
    ).resolves.toBe(CHINESE_CHECKERS_RULES_ARTICLE);
    await expect(
      chineseCheckersRulesArticleForRoute('chinese-checkers', null, path, {
        ...open,
        offered: () => false,
      }),
    ).resolves.toBeNull();
  });

  it('refuses a flag-on build when the server sent no marker (planted)', async () => {
    // Planted: a client built with the flag on, served the not-found shell by a
    // flag-off server. If the gate trusted the build flag alone, the page would show.
    await expect(
      chineseCheckersRulesArticleForRoute('chinese-checkers', null, path, {
        offered: () => true,
        admitted: () => false,
      }),
    ).resolves.toBeNull();
  });

  it('reads the server marker from the document', async () => {
    const meta = document.createElement('meta');
    meta.name = 'mistboard-chinese-checkers-rules';
    meta.content = 'enabled';
    const { chineseCheckersRulesPageMarked } = await import('./chinese-checkers-rules-route.js');
    expect(chineseCheckersRulesPageMarked()).toBe(false);
    document.head.append(meta);
    expect(chineseCheckersRulesPageMarked()).toBe(true);
    meta.remove();
  });

  it('gives nothing to a locale prefix, another slug or another path', async () => {
    for (const [slug, lang, pathname] of [
      ['chinese-checkers', 'zh-hans', '/zh-hans/rules/chinese-checkers'],
      ['chinese-checkers', null, '/rules/chinese-checkers/extra'],
      ['go', null, '/rules/go'],
    ] as const) {
      await expect(
        chineseCheckersRulesArticleForRoute(slug, lang, pathname, open),
      ).resolves.toBeNull();
    }
  });
});

describe('Chinese checkers rules page: rendered', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('shows the play button with the flag on', async () => {
    vi.stubEnv('VITE_CHINESE_CHECKERS_ENABLED', 'true');
    const { buildArticlePageFrom } = await import('./articles.js');
    const page = buildArticlePageFrom(CHINESE_CHECKERS_RULES_ARTICLE);
    const buttons = [...page.querySelectorAll<HTMLAnchorElement>('a.article-cta')];
    expect(buttons.map((a) => a.getAttribute('href'))).toContain(CHINESE_CHECKERS_RULES_PLAY_HREF);
    expect(page.querySelectorAll('svg.cc-board')).toHaveLength(6);
  });
});
