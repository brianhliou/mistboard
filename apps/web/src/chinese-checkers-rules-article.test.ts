import {
  applyChineseCheckersMove,
  CHINESE_CHECKERS_DEFAULT_RULES,
  CHINESE_CHECKERS_HOLE_COUNT,
  CHINESE_CHECKERS_HOLES,
  CHINESE_CHECKERS_SPEC_ID,
  CORRESPONDENCE_RESTRICTED_SPEC_IDS,
  chineseCheckersCornerHoles,
  chineseCheckersHoleName,
  chineseCheckersHomeHoles,
  createChineseCheckersGame,
  DAYS_PER_MOVE_OPTIONS,
  gameSpecForId,
  getChineseCheckersDestinations,
  isCorrespondenceRatedSpec,
  isStudyEligibleSpecId,
  RATED_TIME_CONTROLS,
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
import { t } from './i18n/catalog.js';
import { webVariantTenantForSpecId } from './variant-tenant/registry.js';

const RATED_TIME_CONTROL_IDS = new Set<string>(RATED_TIME_CONTROLS.map((tc) => tc.id));
const holes = (text: string) => text.split(' ').map(ccRulesHole);
const RED_HOME = chineseCheckersHomeHoles('red', 10).map((id) => chineseCheckersHoleName(id));
const BLUE_HOME = chineseCheckersHomeHoles('blue', 10).map((id) => chineseCheckersHoleName(id));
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
  it('the room plays 10 pieces a side on a 49-hole diamond, Red first', () => {
    expect(CHINESE_CHECKERS_DEFAULT_RULES).toMatchObject({
      board: 'diamond',
      diamondSide: 7,
      piecesPerSide: 10,
      mayEndInNeutralCorner: false,
      winRule: 'filled-target',
      noMoveRule: 'loss',
      maxPlies: 400,
    });
    const start = createChineseCheckersGame(CHINESE_CHECKERS_DEFAULT_RULES);
    expect(start.board).toHaveLength(49);
    expect(CHINESE_CHECKERS_HOLE_COUNT).toBe(49);
    expect(start.turn).toBe('red');
    expect(start.board.filter((side) => side === 'red')).toHaveLength(10);
    expect(start.board.filter((side) => side === 'blue')).toHaveLength(10);
    expect(sorted(chineseCheckersHomeHoles('red', 10))).toEqual(
      sorted(start.board.flatMap((side, id) => (side === 'red' ? [id] : []))),
    );
    // Rows of 1 to 7 and back to 1, seven holes on each edge.
    const rows = new Map<number, number>();
    for (const hole of CHINESE_CHECKERS_HOLES) rows.set(hole.r, (rows.get(hole.r) ?? 0) + 1);
    expect([...rows.entries()].sort(([a], [b]) => a - b).map(([, n]) => n)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 6, 5, 4, 3, 2, 1,
    ]);
    expect(prose).toContain('49 holes');
    expect(prose).toContain('seven holes on each side');
    expect(prose).toContain('10 pieces');
    expect(prose).toContain('four rows');
    expect(prose).toContain('Red moves first');
    expect(prose).toContain('400 moves');
  });

  it('step: a lone piece reaches its six neighbors and nothing else', () => {
    const state = ccRulesStepPosition();
    expect(sorted(getChineseCheckersDestinations(state, ccRulesHole('d7')))).toEqual(
      sorted(holes('e7 c7 d8 c8 e6 d6')),
    );
  });

  it('single hop: over a Blue piece, which stays on the board', () => {
    const hop = ccRulesSingleHop();
    expect(hop.path).toEqual(holes('d7 f7'));
    expect(hop.after.board[ccRulesHole('e7')]).toBe('blue');
    expect(hop.after.board[ccRulesHole('f7')]).toBe('red');
  });

  it('hops jump one piece only, of either color, never a gap', () => {
    const state = ccRulesHopPosition();
    const reach = getChineseCheckersDestinations(state, ccRulesHole('d7'));
    // Over Blue e7 to f7, then over Red e8 to d9.
    expect(reach).toEqual(expect.arrayContaining(holes('f7 d9')));
    // Nothing beyond an empty hole: no long jump past f7 along the rank.
    expect(reach).not.toContain(ccRulesHole('g7'));
  });

  it('chain: three hops that turn, and the piece may stop after the first or second', () => {
    const chain = ccRulesChainHop();
    expect(chain.path).toEqual(holes('d7 f7 d9 b9'));
    expect(chain.after.status.type).toBe('playing');
    const before = ccRulesChainPosition();
    const reach = getChineseCheckersDestinations(before, ccRulesHole('d7'));
    for (const stop of CC_RULES_CHAIN_STOPS) {
      expect(reach).toContain(ccRulesHole(stop));
      expect(() => ccRulesPlay(before, 'd7', stop)).not.toThrow();
    }
  });

  it('the diamond has no side points: every hole is open to both sides', () => {
    for (const corner of ['northeast', 'southeast', 'northwest', 'southwest'] as const)
      expect(chineseCheckersCornerHoles(corner)).toEqual([]);
    // Only the two starting triangles are corners; every other hole is open play.
    expect(
      CHINESE_CHECKERS_HOLES.every(
        (hole) => hole.corner === null || hole.corner === 'south' || hole.corner === 'north',
      ),
    ).toBe(true);
    expect(prose).not.toMatch(/belong to nobody|pass through the four side points|121 holes/i);
    expect(prose).toContain('part of the classic star that two players use');
  });

  it('finish: filling the target wins, and the game ends there', () => {
    const finish = ccRulesFinish();
    expect(finish.after.status).toEqual({ type: 'finished', winner: 'red', reason: 'home' });
  });

  it('blocker: a Blue piece left in Red’s target does not stop Red winning', () => {
    const blocker = ccRulesBlocker();
    expect(blocker.after.board[ccRulesHole('b11')]).toBe('blue');
    expect(blocker.after.status).toEqual({ type: 'finished', winner: 'red', reason: 'home' });
    // Red has a piece outside its target and has still won.
    const target = new Set(chineseCheckersHomeHoles('blue', 10));
    expect(blocker.after.board.some((side, id) => side === 'red' && !target.has(id))).toBe(true);
  });

  it('a move into your own starting triangle can win the game for your opponent', () => {
    // Blue holds 9 of Red's 10 home holes; Red steps its own piece into the last one.
    const state = ccRulesPosition(
      [...BLUE_HOME.filter((name) => name !== 'd10'), 'd5'],
      [...RED_HOME.filter((name) => name !== 'd4'), 'd7'],
    );
    const result = applyChineseCheckersMove(state, {
      from: ccRulesHole('d5'),
      to: ccRulesHole('d4'),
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
        /^<svg style="width:min\(100%,420px\);margin:0 auto" class="cc-board"[^>]*><title>Chinese Checkers board: /,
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

  it('names the game Chinese Checkers, title case, in its title, text and button', () => {
    expect(CHINESE_CHECKERS_RULES_ARTICLE.title).toBe('How to play Chinese Checkers');
    const last = CHINESE_CHECKERS_RULES_ARTICLE.sections.at(-1)!.blocks?.at(-1);
    if (last?.kind !== 'cta') throw new Error('no cta');
    expect(last.buttons[0]?.label).toBe('Play Chinese Checkers against the computer');
    const everything = [
      prose,
      CHINESE_CHECKERS_RULES_ARTICLE.audience ?? '',
      last.buttons[0]?.label,
    ];
    expect(everything.join('\n')).not.toMatch(/Chinese checkers/);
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
      [1, 2, 3, 4, 5, 6, 7].map((level) => `Bot Level ${level}`),
    );
    expect(prose).toContain('seven levels from 1 to 7');
    // Rated play exists between two accounts (#1232); the page's sentence is
    // about games against the computer, which never rate.
    expect(landing?.capabilities?.supportsRated).toBe(true);
    expect(prose).toContain('these games are not rated');
    // The dialog shows its Red/Random/Blue row for this variant, as for every
    // other two-seat game, and the page names the same three choices.
    expect(landing?.hideColorPicker).toBeUndefined();
    expect(prose).toContain('as Red, as Blue or on a side picked at random');
  });

  it('describes play between people, rated play, correspondence and studies as configured', () => {
    const landing = webVariantTenantForSpecId('chinese-checkers')?.landing;
    // Find opponent (lobby) and a friend link (pvp) beside the bot (pve), on
    // the same clock list, every one of which can rate.
    expect(landing?.modes).toEqual(['pve', 'pvp', 'lobby']);
    expect(t('play.findOpponent')).toBe('Find opponent');
    expect(prose).toContain('through Find opponent or with a link you send a friend');
    expect(landing?.timePresetIds.every((id) => RATED_TIME_CONTROL_IDS.has(id))).toBe(true);
    expect(prose).toContain('on the same clocks');
    expect(landing?.capabilities?.supportsRated).toBe(true);
    expect(gameSpecForId(CHINESE_CHECKERS_SPEC_ID).rated).toBe(true);
    expect(prose).toContain('When both players are signed in, the game can be rated or casual');
    // Correspondence: playable while hidden (restricted to the flag), rated
    // allowed, at the site's days-per-move choices.
    expect(CORRESPONDENCE_RESTRICTED_SPEC_IDS).toContain(CHINESE_CHECKERS_SPEC_ID);
    expect(isCorrespondenceRatedSpec(CHINESE_CHECKERS_SPEC_ID)).toBe(true);
    expect(DAYS_PER_MOVE_OPTIONS).toEqual([1, 2, 3, 7]);
    expect(prose).toContain('1, 2, 3 or 7 days a move');
    expect(prose).toContain('it can be rated or casual too');
    // Studies: the spec takes study chapters, and the review menu names the row.
    expect(isStudyEligibleSpecId(CHINESE_CHECKERS_SPEC_ID)).toBe(true);
    expect(t('review.newStudyFromGame')).toBe('New study from this game');
    expect(prose).toContain('choose New study from this game');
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
