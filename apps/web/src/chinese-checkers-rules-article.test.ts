import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CHINESE_CHECKERS_PAGE_COLORS,
  chineseCheckersHoleCenter,
  chineseCheckersStarHoleCenter,
  renderChineseCheckersStarDiagramSvg,
} from '@mistboard/board-render';
import {
  applyChineseCheckersMove,
  CHINESE_CHECKERS_DEFAULT_RULES,
  CHINESE_CHECKERS_HOLE_COUNT,
  CHINESE_CHECKERS_HOLES,
  chineseCheckersCornerHoles,
  chineseCheckersHoleName,
  chineseCheckersHomeHoles,
  chineseCheckersNeighbors,
  createChineseCheckersGame,
  getChineseCheckersDestinations,
  randomChineseCheckersMove,
} from '@mistboard/game';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Article } from './articles/types.js';
import { articles, findArticle } from './articles-data.js';
import {
  CHINESE_CHECKERS_RULES_ARTICLE,
  CHINESE_CHECKERS_RULES_FRIEND_HREF,
  CHINESE_CHECKERS_RULES_PLAY_HREF,
  CHINESE_CHECKERS_SHOWCASE_GAME,
  CHINESE_CHECKERS_SHOWCASE_HEADING,
  CHINESE_CHECKERS_SHOWCASE_STUDY,
  chineseCheckersRulesArticle,
  chineseCheckersShowcase,
} from './chinese-checkers-rules-article.js';
import {
  CC_CHAIN_SVG,
  CC_FINISH_SVG,
  CC_HOP_SVG,
  CC_MANY_HOPS_SVG,
  CC_RULES_CHAIN_STOPS,
  CC_RULES_MANY_HOPS,
  CC_RULES_STAR_COLORS,
  CC_RULES_STAR_ROW_FRACTION,
  CC_STAR_COMPARE_SVG,
  CC_START_SVG,
  CC_STEP_SVG,
  ccRulesChainHop,
  ccRulesChainPosition,
  ccRulesFinish,
  ccRulesHole,
  ccRulesHopPosition,
  ccRulesManyHopsPosition,
  ccRulesPlay,
  ccRulesPosition,
  ccRulesSingleHop,
  ccRulesStarHoles,
  ccRulesStepPosition,
} from './chinese-checkers-rules-diagrams.js';
import { chineseCheckersRulesArticleForRoute } from './chinese-checkers-rules-route.js';
import { webVariantTenantForSpecId } from './variant-tenant/registry.js';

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
    else if (block.kind === 'faq')
      for (const item of block.items) parts.push(item.question, item.answer);
  }
  return parts.join('\n');
}

const prose = articleText(CHINESE_CHECKERS_RULES_ARTICLE);
const SHOWCASE_FIXTURE = { study: 'StudyAb1', chapter: 'Chapt_r2' } as const;

describe('Chinese checkers rules: the numbers and rules the text states', () => {
  it('the room plays 10 pieces a side on a 49-hole diamond, Red first', () => {
    expect(CHINESE_CHECKERS_DEFAULT_RULES).toMatchObject({
      board: 'diamond',
      diamondSide: 7,
      piecesPerSide: 10,
      mayEndInNeutralCorner: false,
      winRule: 'all-pieces-home',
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

  it('the hop figure is the chain figure’s position, Blue’s pieces included', () => {
    expect(ccRulesHopPosition().board).toEqual(ccRulesChainPosition().board);
    expect(ccRulesHopPosition().turn).toBe('red');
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

  it('many hops: the figure marks exactly the kernel’s destinations for the one piece', () => {
    const state = ccRulesManyHopsPosition();
    expect(state.turn).toBe('red');
    const from = ccRulesHole(CC_RULES_MANY_HOPS.piece);
    expect(state.board[from]).toBe('red');
    const reach = getChineseCheckersDestinations(state, from);
    expect(sorted(reach)).toEqual(sorted(CC_RULES_MANY_HOPS.destinations.map(ccRulesHole)));
    // The figure draws one dot per destination, on the destination's hole.
    const svg = CC_MANY_HOPS_SVG();
    const dotsOf = (markup: string) =>
      [...markup.matchAll(/class="cc-hint" cx="([-\d.]+)" cy="([-\d.]+)"/g)]
        .map(([, x, y]) => `${x},${y}`)
        .sort();
    const expected = reach
      .map((id) => {
        const c = chineseCheckersHoleCenter(id);
        return `${c.x},${c.y}`;
      })
      .sort();
    expect(dotsOf(svg)).toEqual(expected);
    // Planted: a figure missing one dot fails the same comparison.
    expect(dotsOf(svg.replace(/<circle class="cc-hint"[^>]*\/>/, ''))).not.toEqual(expected);
    // The caption states the count, and the copy's claims hold: backward,
    // sideways and forward (Red moves up the board, toward higher r).
    expect(reach.length).toBe(17);
    expect(prose).toContain(
      `Each dot is a hole the highlighted Red piece can move to this turn: ${reach.length} in all.`,
    );
    const r = (id: number) => CHINESE_CHECKERS_HOLES[id]!.r;
    expect(reach.some((id) => r(id) < r(from))).toBe(true);
    expect(reach.some((id) => r(id) === r(from))).toBe(true);
    expect(reach.some((id) => r(id) > r(from))).toBe(true);
    // A busy middle game: no side still has its whole starting triangle.
    for (const side of ['red', 'blue'] as const) {
      const home = chineseCheckersHomeHoles(side, 10);
      expect(home.filter((id) => state.board[id] === side).length).toBeLessThan(10);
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
    expect(prose).not.toMatch(/belong to nobody|pass through the four side points/i);
  });

  it('the diamond is the middle of the classic star at the same spacing, not a resized copy', () => {
    const { star, diamond } = ccRulesStarHoles();
    expect(star).toHaveLength(121);
    expect(diamond.size).toBe(49);
    // Every diamond hole is a star hole at the same (q, r): same spacing, same centre.
    const starAt = new Set(star.map((hole) => `${hole.q},${hole.r}`));
    expect(CHINESE_CHECKERS_HOLES.every((hole) => starAt.has(`${hole.q},${hole.r}`))).toBe(true);
    // The star's tips are two rows beyond the diamond's.
    const tip = (holes: readonly { r: number }[]) => Math.max(...holes.map((hole) => hole.r));
    expect(tip(star) - tip(CHINESE_CHECKERS_HOLES)).toBe(2);
    // None of the four side points' holes is in the diamond.
    for (const corner of ['northeast', 'southeast', 'northwest', 'southwest'] as const) {
      const side = star.filter((hole) => hole.corner === corner);
      expect(side).toHaveLength(10);
      expect(side.some((hole) => diamond.has(hole.id))).toBe(false);
    }
    expect(prose).toContain('six-pointed star of 121 holes');
    expect(prose).toContain('up to six people play on it');
    expect(prose).toContain('the two-player game on a diamond made for two');
    expect(prose).toContain('at the same spacing: 49 of its holes');
    expect(prose).toContain(
      'stopping two rows short of each tip and leaving out the four side points',
    );
  });

  it('star figure: the classic six-player start beside the diamond, at one spacing', () => {
    const html = CC_STAR_COMPARE_SVG();
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const star = doc.querySelector('.cc-star-compare > svg.cc-star');
    const diamond = doc.querySelector('.cc-star-compare > svg.cc-board');
    if (!star || !diamond) throw new Error('the figure needs both boards');
    // Every star hole once, and 60 marbles: 10 in each of the six points.
    expect(star.querySelectorAll('circle.cc-star-hole')).toHaveLength(121);
    const marbles = [...star.querySelectorAll('circle.cc-star-marble')];
    expect(marbles).toHaveLength(60);
    const { star: starHoles } = ccRulesStarHoles();
    for (const corner of Object.keys(CC_RULES_STAR_COLORS)) {
      expect(marbles.filter((m) => m.getAttribute('data-point') === corner)).toHaveLength(10);
    }
    expect(starHoles.filter((hole) => hole.corner !== null)).toHaveLength(60);
    // Six distinct colours, Red and Blue the board's own.
    const fills = new Set(
      marbles.map((m) => /fill:([^;]+);/.exec(m.getAttribute('style') ?? '')?.[1]),
    );
    expect(fills.size).toBe(6);
    expect(CC_RULES_STAR_COLORS.south).toContain('--cc-red');
    expect(CC_RULES_STAR_COLORS.north).toContain('--cc-blue');
    // The common marble set: Red and Blue the board's own, then green,
    // yellow, black and white, each in the point it is drawn in.
    expect(CC_RULES_STAR_COLORS).toMatchObject({
      southeast: '#2a8a3e',
      northwest: { fill: '#f2c318' },
      northeast: { fill: '#ffffff' },
      southwest: '#222222',
    });
    // What a reader sees: each marble's fill, or else its outline, at least
    // 3:1 against the plate (light-theme fallbacks), read off the drawn marbles.
    const luminance = (css: string) => {
      const hex = /#[0-9a-f]{6}/i.exec(css)![0];
      const [r, g, b] = [1, 3, 5].map((i) => {
        const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const plate = luminance(CHINESE_CHECKERS_PAGE_COLORS.boardBg);
    const contrast = (css: string) => (plate + 0.05) / (luminance(css) + 0.05);
    const readsOnPlate = (style: string) => {
      const fill = /fill:([^;]+);/.exec(style)?.[1] ?? '';
      const stroke = /stroke:(#[0-9a-f]{6})/i.exec(style)?.[1];
      return contrast(fill) >= 3 || (stroke !== undefined && contrast(stroke) >= 3);
    };
    for (const corner of Object.keys(CC_RULES_STAR_COLORS)) {
      const style = marbles
        .find((m) => m.getAttribute('data-point') === corner)
        ?.getAttribute('style');
      expect(readsOnPlate(style ?? ''), corner).toBe(true);
    }
    // Planted: a white marble with only the derived outline (or none) does not read.
    const bare = renderChineseCheckersStarDiagramSvg({ title: 't', points: { south: '#ffffff' } });
    const bareStyle = /class="cc-star-marble"[^>]*style="([^"]+)"/.exec(bare)![1]!;
    expect(readsOnPlate(bareStyle)).toBe(false);
    expect(readsOnPlate('fill:#f2c318;stroke:#f2c318')).toBe(false);
    // The diamond beside it is the start: 20 pieces.
    expect(diamond.querySelectorAll('circle.cc-piece')).toHaveLength(20);
    // One horizontal spacing: every diamond hole is drawn at the same x as the
    // star hole at the same (q, r), relative to the middle hole...
    const starCentre = (id: number) =>
      chineseCheckersStarHoleCenter(id, CC_RULES_STAR_ROW_FRACTION);
    for (const hole of CHINESE_CHECKERS_HOLES) {
      const twin = starHoles.find((h) => h.q === hole.q && h.r === hole.r)!;
      expect(starCentre(twin.id).x).toBeCloseTo(chineseCheckersHoleCenter(hole.id).x, 1);
    }
    // ...the star's rows are a true triangular lattice, every neighbour one
    // spacing away, so it is a regular star; the diamond keeps the live
    // board's flatter rows, where a diagonal neighbour is closer...
    expect(CC_RULES_STAR_ROW_FRACTION).toBeCloseTo(Math.sqrt(3) / 2, 6);
    const spacing =
      chineseCheckersHoleCenter(ccRulesHole('e7')).x -
      chineseCheckersHoleCenter(ccRulesHole('d7')).x;
    for (const hole of starHoles) {
      for (const other of chineseCheckersNeighbors(hole.id, {
        ...CHINESE_CHECKERS_DEFAULT_RULES,
        board: 'star',
      })) {
        const p = starCentre(hole.id);
        const q = starCentre(other);
        expect(Math.hypot(p.x - q.x, p.y - q.y)).toBeCloseTo(spacing, 1);
      }
    }
    const [d7, d8] = [ccRulesHole('d7'), ccRulesHole('d8')].map((id) =>
      chineseCheckersHoleCenter(id),
    );
    expect(Math.hypot(d7!.x - d8!.x, d7!.y - d8!.y)).toBeLessThan(spacing - 1);
    // ...the marbles are the same size...
    const radius = (svg: Element, selector: string) =>
      Number(svg.querySelector(selector)?.getAttribute('r'));
    expect(radius(star, 'circle.cc-star-marble')).toBeCloseTo(
      radius(diamond, 'circle.cc-piece'),
      2,
    );
    // ...and each board's grid column is as wide as its viewBox, so a viewBox
    // unit is the same number of pixels in both.
    const width = (svg: Element) => Number(svg.getAttribute('viewBox')?.split(' ')[2]);
    expect(doc.querySelector('.cc-star-compare')?.getAttribute('style')).toContain(
      `grid-template-columns:minmax(0,${width(star)}fr) minmax(0,${width(diamond)}fr)`,
    );
    // Two labels, star first.
    expect([...doc.querySelectorAll('.cc-star-compare-label')].map((el) => el.textContent)).toEqual(
      ['The classic star, for up to six', 'This site’s diamond, for two'],
    );
  });

  it('finish: all 10 pieces in the target wins, and the game ends there', () => {
    const finish = ccRulesFinish();
    expect(finish.after.status).toEqual({ type: 'finished', winner: 'red', reason: 'home' });
    const target = new Set(chineseCheckersHomeHoles('blue', 10));
    expect(finish.after.board.every((side, id) => side !== 'red' || target.has(id))).toBe(true);
    expect(prose).toContain('You win when all 10 of your pieces are in your target.');
  });

  it('a Blue piece left in Red’s target stops Red winning (the 2026-12-04 rule)', () => {
    // Red fills every other hole of its target; the Blue piece on b11 means
    // Red's tenth piece is still out, so the game goes on.
    const blocked = ccRulesPlay(
      ccRulesPosition(
        [...BLUE_HOME.filter((name) => name !== 'd10' && name !== 'b11'), 'd9', 'd7'],
        [...RED_HOME.filter((name) => !['d4', 'g4', 'f4'].includes(name)), 'b11', 'd6', 'e6'],
      ),
      'd9',
      'd10',
    );
    expect(blocked.after.board[ccRulesHole('b11')]).toBe('blue');
    expect(blocked.after.status).toEqual({ type: 'playing' });
    expect(prose).toContain('All 10 pieces in your target have to be your own.');
    expect(prose).not.toContain('do not all have to be yours');
  });

  it('the starting-corner deadline: a piece left home after move 50 loses, and the corner closes', () => {
    expect(CHINESE_CHECKERS_DEFAULT_RULES.homeDeadlineMove).toBe(50);
    expect(prose).toContain('Every piece has to be out of your starting corner by your 50th move.');
    expect(prose).toContain('If one of your pieces is still there when that move ends, you lose.');
    expect(prose).toContain('can hop through your starting corner but cannot stop there');
    // Red's tip piece never moves; otherwise both sides play seeded random moves.
    let state = createChineseCheckersGame(CHINESE_CHECKERS_DEFAULT_RULES);
    const tip = sorted(chineseCheckersHomeHoles('red', 10))[0]!;
    let seed = 1;
    while (state.status.type === 'playing') {
      let move = randomChineseCheckersMove(state, seed++);
      while (move && state.turn === 'red' && move.from === tip)
        move = randomChineseCheckersMove(state, seed++);
      const next = applyChineseCheckersMove(state, move!);
      if (!next.ok) throw new Error(next.reason);
      state = next.state;
    }
    expect(state.status).toEqual({ type: 'finished', winner: 'blue', reason: 'home-deadline' });
    // Red's 50th move is the game's 99th.
    expect(state.ply).toBe(99);
  });

  it('a move into your own starting triangle no longer wins the game for your opponent', () => {
    // Blue holds 9 of Red's 10 home holes; Red steps its own piece into the
    // last one. Under the filled-target rule this was Blue's win; under the
    // default since 2026-12-04 Blue's tenth piece is still out.
    const state = ccRulesPosition(
      [...BLUE_HOME.filter((name) => name !== 'd10'), 'd5'],
      [...RED_HOME.filter((name) => name !== 'd4'), 'd7'],
    );
    const result = applyChineseCheckersMove(state, {
      from: ccRulesHole('d5'),
      to: ccRulesHole('d4'),
    });
    if (!result.ok) throw new Error(result.reason);
    expect(result.state.status).toEqual({ type: 'playing' });
    expect(prose).not.toContain('win the game for them');
  });

  it('renders each figure with a title and its board', () => {
    for (const svg of [
      CC_START_SVG,
      CC_STEP_SVG,
      CC_HOP_SVG,
      CC_CHAIN_SVG,
      CC_FINISH_SVG,
      CC_MANY_HOPS_SVG,
    ]) {
      const html = svg();
      expect(html).toMatch(
        /^<svg style="width:min\(100%,420px\);margin:0 auto" class="cc-board"[^>]*><title>Chinese Checkers board: /,
      );
    }
    expect(CC_CHAIN_SVG().match(/class="cc-last-hop"/g)).toHaveLength(2);
    expect(CC_STAR_COMPARE_SVG()).toMatch(
      /<svg class="cc-star"[^>]*><title>The classic six-pointed star board/,
    );
    expect(CC_STEP_SVG().match(/class="cc-hint"/g)?.length ?? 0).toBeGreaterThan(0);
  });
});

describe('Chinese checkers rules page: copy and shape', () => {
  it('has five to eight sections before the closing call to play, each with a heading', () => {
    // Eight with the game between the bots, seven without it.
    for (const article of [
      chineseCheckersRulesArticle(null),
      chineseCheckersRulesArticle(SHOWCASE_FIXTURE),
    ]) {
      const sections = article.sections;
      expect(sections.length - 1).toBeGreaterThanOrEqual(5);
      expect(sections.length - 1).toBeLessThanOrEqual(8);
      for (const section of sections) expect(section.heading.length).toBeGreaterThan(0);
      // Short topic labels, as on every other rules page (their longest is 40).
      for (const section of sections) expect(section.heading.length).toBeLessThanOrEqual(30);
    }
  });

  it('ends on the play pair, computer then friend, with nothing after it', () => {
    const last = CHINESE_CHECKERS_RULES_ARTICLE.sections.at(-1)!;
    expect(last.blocks).toHaveLength(1);
    const block = last.blocks?.at(-1);
    expect(block).toMatchObject({ kind: 'cta' });
    if (block?.kind !== 'cta') throw new Error('no cta');
    expect(block.buttons).toEqual([
      {
        label: 'Play the computer',
        href: '/?play=computer&gameSpecId=chinese-checkers',
        emphasis: 'primary',
      },
      {
        label: 'Play a friend',
        href: '/?play=friend&gameSpecId=chinese-checkers',
        emphasis: 'secondary',
      },
    ]);
    expect(CHINESE_CHECKERS_RULES_PLAY_HREF).toBe('/?play=computer&gameSpecId=chinese-checkers');
    expect(CHINESE_CHECKERS_RULES_FRIEND_HREF).toBe('/?play=friend&gameSpecId=chinese-checkers');
    expect(
      CHINESE_CHECKERS_RULES_ARTICLE.kind === 'rules' && CHINESE_CHECKERS_RULES_ARTICLE.playButtons,
    ).toBe('computer-and-friend');
    // The friend link opens the setup on a game with a person: the tenant offers pvp.
    expect(webVariantTenantForSpecId('chinese-checkers')?.landing?.modes).toContain('pvp');
  });

  it('names the game Chinese Checkers, title case, in its title and text', () => {
    expect(CHINESE_CHECKERS_RULES_ARTICLE.title).toBe('How to play Chinese Checkers');
    const everything = [prose, CHINESE_CHECKERS_RULES_ARTICLE.audience ?? ''];
    expect(everything.join('\n')).not.toMatch(/Chinese checkers/);
  });

  it('opens with the game’s Chinese name and answers where it comes from in the common questions', () => {
    const intro = (CHINESE_CHECKERS_RULES_ARTICLE.intro ?? []).map((block) =>
      typeof block === 'string' ? block : block.kind === 'paragraph' ? block.text : '',
    );
    expect(intro.join('\n')).toContain('In China it is called tiaoqi (跳棋), "jump chess"');
    expect(intro.join('\n')).not.toMatch(/Despite the name/);
    const sections = CHINESE_CHECKERS_RULES_ARTICLE.sections;
    // Not a body section: an FAQ block, as the other rules pages do it, just
    // before the closing call to play.
    expect(sections.some((s) => s.heading === 'Is Chinese Checkers from China?')).toBe(false);
    const faq = sections.findIndex((s) => s.heading === 'Common questions');
    expect(faq).toBe(sections.length - 2);
    const blocks = sections[faq]!.blocks ?? [];
    expect(blocks).toHaveLength(1);
    const block = blocks[0]!;
    if (typeof block === 'string' || block.kind !== 'faq')
      throw new Error('expected one faq block');
    expect(block.items.map((item) => item.question)).toEqual([
      'Are pieces captured when you hop over them?',
      'Do I have to hop when I can?',
      'Can I stop partway through a chain of hops?',
      'Can a game end in a draw?',
      'What if my opponent never leaves their starting corner?',
      'Why a diamond and not the star?',
      'Is Chinese Checkers from China?',
    ]);
    expect(block.items.at(-1)!.answer).toBe(
      'No. It comes from Halma by way of Stern-Halma, a star-shaped version made in Germany in the 1890s. "Chinese Checkers" is a trade name the game was given in the United States in the 1920s.',
    );
    expect(prose).toContain('Stern-Halma, a star-shaped version made in Germany in the 1890s');
    expect(prose).toContain('a trade name the game was given in the United States in the 1920s');
  });

  it('keeps the draw section to draws, resigning and the clock', () => {
    const draws = CHINESE_CHECKERS_RULES_ARTICLE.sections.find((s) => s.heading === 'Draws');
    expect(draws?.blocks).toEqual([
      {
        kind: 'paragraph',
        text: 'The game is a draw when the same position comes up for the third time with the same player to move, or when 400 moves have been played between the two players. You can resign at any time, and a player whose clock runs out loses.',
      },
    ]);
  });

  it('has four to seven diagrams, each with a caption', () => {
    const figures = CHINESE_CHECKERS_RULES_ARTICLE.sections.flatMap((s) =>
      (s.blocks ?? []).filter((b) => typeof b !== 'string' && b.kind === 'raw-svg'),
    );
    expect(figures.length).toBeGreaterThanOrEqual(4);
    expect(figures.length).toBeLessThanOrEqual(7);
    for (const figure of figures) {
      if (typeof figure === 'string' || figure.kind !== 'raw-svg') continue;
      expect(figure.caption?.length ?? 0).toBeGreaterThan(0);
    }
  });

  it('writes plain American English with no em dashes, squares or Chinese characters', () => {
    const prose = articleText(chineseCheckersRulesArticle(SHOWCASE_FIXTURE));
    expect(prose).not.toMatch(/\u2014/);
    expect(prose).not.toMatch(/\bsquares?\b/i);
    // The one Chinese term, with its pinyin and gloss beside it.
    expect(prose.replace('tiaoqi (跳棋), "jump chess"', '')).not.toMatch(/[\u3400-\u9fff]/);
    expect(prose).not.toMatch(/\b(colour|neighbour|centre|favour)/i);
    expect(prose).toContain('holes');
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

  it('mounts zh-Hans and zh-Hant pages on their matching paths and refuses mismatched paths or other slugs', async () => {
    const zhHans = await chineseCheckersRulesArticleForRoute(
      'chinese-checkers',
      'zh-Hans',
      '/zh-hans/rules/chinese-checkers',
      open,
    );
    expect(zhHans?.title).toBe('中国跳棋规则');
    const zhHant = await chineseCheckersRulesArticleForRoute(
      'chinese-checkers',
      'zh-Hant',
      '/zh-hant/rules/chinese-checkers',
      open,
    );
    expect(zhHant?.title).toBe('中國跳棋規則');
    for (const [slug, lang, pathname] of [
      ['chinese-checkers', 'zh-Hans', '/rules/chinese-checkers'],
      ['chinese-checkers', 'zh-Hant', '/zh-hans/rules/chinese-checkers'],
      ['chinese-checkers', 'vi', '/vi/rules/chinese-checkers'],
      ['chinese-checkers', null, '/rules/chinese-checkers/extra'],
      ['go', null, '/rules/go'],
    ] as const) {
      await expect(
        chineseCheckersRulesArticleForRoute(slug, lang, pathname, open),
      ).resolves.toBeNull();
    }
  });

  it('translates every string of the rules page (including the showcase section) in zh-Hans and zh-Hant', async () => {
    const { articleProse } = await import('./article-prose.js');
    const {
      hasChineseCheckersRulesTranslation,
      translateChineseCheckersRulesArticle,
      translateChineseCheckersRulesText,
    } = await import('./chinese-checkers-rules-i18n.js');
    const full = chineseCheckersRulesArticle(SHOWCASE_FIXTURE);
    const missing: string[] = [];
    for (const { path: fieldPath, text } of articleProse(full)) {
      for (const lang of ['zh-Hans', 'zh-Hant'] as const) {
        if (!hasChineseCheckersRulesTranslation(lang, text)) {
          missing.push(`[${lang}] ${fieldPath}: ${text}`);
        }
      }
    }
    expect(missing).toEqual([]);

    const hans = translateChineseCheckersRulesArticle(full, 'zh-Hans');
    const hant = translateChineseCheckersRulesArticle(full, 'zh-Hant');
    expect(articleText(hans)).not.toBe(articleText(hant));
    const simplifiedOnly = /[将帅马车过双应这个们时说对开关门问题见长无从为国让选级复盘与条样难]/;
    const leaked = [...articleProse(full)].filter(({ text }) => {
      const s = translateChineseCheckersRulesText('zh-Hans', text);
      const t = translateChineseCheckersRulesText('zh-Hant', text);
      return s === t && simplifiedOnly.test(t);
    });
    expect(leaked).toEqual([]);
  });
});

describe('Chinese checkers rules page: the game between the bots', () => {
  type ShowcaseData = {
    games: {
      red: string;
      blue: string;
      facts: {
        plies: number;
        winner: string;
        loserHome: number;
        loserStepsLeft: number;
        longestChain: { hops: number; ply: number; move: string };
      };
    }[];
  };
  const data = JSON.parse(
    readFileSync(
      resolve(
        dirname(fileURLToPath(import.meta.url)),
        '../../../scripts/data/chinese-checkers-study.json',
      ),
      'utf8',
    ),
  ) as ShowcaseData;
  const headings = (article: Article) => article.sections.map((s) => s.heading);

  it('has no game section and no embed while the study id is unset', () => {
    // The committed state until the study exists on prod; a launch sets the constant.
    expect(chineseCheckersShowcase({}, null)).toBeNull();
    const article = chineseCheckersRulesArticle(null);
    expect(headings(article)).not.toContain(CHINESE_CHECKERS_SHOWCASE_HEADING);
    expect(article.sections.flatMap((s) => s.blocks ?? []).some((b) => b.kind === 'embed')).toBe(
      false,
    );
    if (
      CHINESE_CHECKERS_SHOWCASE_STUDY === null &&
      !import.meta.env.VITE_CHINESE_CHECKERS_SHOWCASE_STUDY
    )
      expect(CHINESE_CHECKERS_RULES_ARTICLE.sections).toEqual(article.sections);
  });

  it('puts the game right before the common questions, with its embed and study link, once set', () => {
    const article = chineseCheckersRulesArticle(SHOWCASE_FIXTURE);
    const at = headings(article).indexOf(CHINESE_CHECKERS_SHOWCASE_HEADING);
    expect(at).toBeGreaterThan(0);
    expect(headings(article)[at + 1]).toBe('Common questions');
    const blocks = article.sections[at]!.blocks ?? [];
    expect(blocks.find((b) => b.kind === 'embed')).toMatchObject({
      path: '/embed/study/StudyAb1/Chapt_r2',
    });
    const text = blocks.flatMap((b) => (b.kind === 'paragraph' ? [b.text] : [])).join(' ');
    expect(text).toContain('(/study/StudyAb1)');
    // Nothing else moved.
    expect(headings(article).filter((h) => h !== CHINESE_CHECKERS_SHOWCASE_HEADING)).toEqual(
      headings(chineseCheckersRulesArticle(null)),
    );
  });

  it('takes the id from the constant first, else a well-formed local env pair', () => {
    const env = {
      VITE_CHINESE_CHECKERS_SHOWCASE_STUDY: 'LocalSt1',
      VITE_CHINESE_CHECKERS_SHOWCASE_CHAPTER: 'LocalCh1',
    };
    expect(chineseCheckersShowcase(env, null)).toEqual({ study: 'LocalSt1', chapter: 'LocalCh1' });
    expect(chineseCheckersShowcase(env, SHOWCASE_FIXTURE)).toEqual(SHOWCASE_FIXTURE);
    // Half a pair, or anything that is not an id, gives no section.
    expect(
      chineseCheckersShowcase({ VITE_CHINESE_CHECKERS_SHOWCASE_STUDY: 'LocalSt1' }, null),
    ).toBeNull();
    expect(
      chineseCheckersShowcase({ ...env, VITE_CHINESE_CHECKERS_SHOWCASE_CHAPTER: '../x"y' }, null),
    ).toBeNull();
  });

  it('states the first chapter’s numbers as the replay has them', () => {
    const facts = data.games[0]!.facts;
    const game = CHINESE_CHECKERS_SHOWCASE_GAME;
    expect({ red: game.red, blue: game.blue }).toEqual({
      red: data.games[0]!.red,
      blue: data.games[0]!.blue,
    });
    expect({
      winner: game.winner,
      plies: game.plies,
      loserHome: game.loserHome,
      loserStepsLeft: game.loserStepsLeft,
      longestChain: game.longestChain,
    }).toEqual({
      winner: facts.winner,
      plies: facts.plies,
      loserHome: facts.loserHome,
      loserStepsLeft: facts.loserStepsLeft,
      longestChain: {
        hops: facts.longestChain.hops,
        ply: facts.longestChain.ply,
        move: facts.longestChain.move,
      },
    });
    const article = chineseCheckersRulesArticle(SHOWCASE_FIXTURE);
    const section = article.sections.find((s) => s.heading === CHINESE_CHECKERS_SHOWCASE_HEADING)!;
    const text = (section.blocks ?? [])
      .flatMap((b) => (b.kind === 'paragraph' ? [b.text] : []))
      .join(' ');
    expect(text).toContain(`move ${Math.ceil(facts.longestChain.ply / 2)}`);
    expect(text).toContain(`${facts.longestChain.hops} hops`);
  });

  it('renders the embed frame on the page', async () => {
    const { buildArticlePageFrom } = await import('./articles.js');
    const page = buildArticlePageFrom(chineseCheckersRulesArticle(SHOWCASE_FIXTURE));
    const frames = [...page.querySelectorAll<HTMLIFrameElement>('iframe.article-embed-frame')];
    expect(frames.map((f) => f.getAttribute('src'))).toEqual(['/embed/study/StudyAb1/Chapt_r2']);
    const none = buildArticlePageFrom(chineseCheckersRulesArticle(null));
    expect(none.querySelectorAll('iframe.article-embed-frame')).toHaveLength(0);
  });
});

describe('Chinese checkers rules page: rendered', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('shows the same play pair at the top and as the last thing on the page, flag on', async () => {
    vi.stubEnv('VITE_CHINESE_CHECKERS_ENABLED', 'true');
    const { buildArticlePageFrom } = await import('./articles.js');
    const page = buildArticlePageFrom(CHINESE_CHECKERS_RULES_ARTICLE);
    const rows = [...page.querySelectorAll<HTMLElement>('.article-play-cta')];
    expect(rows).toHaveLength(2);
    expect(rows[0]!.outerHTML).toBe(rows[1]!.outerHTML);
    const pair = [...rows[0]!.querySelectorAll<HTMLAnchorElement>('a.article-cta')].map((a) => [
      a.textContent,
      a.getAttribute('href'),
      a.className,
    ]);
    expect(pair).toEqual([
      ['Play the computer', CHINESE_CHECKERS_RULES_PLAY_HREF, 'article-cta article-cta-primary'],
      ['Play a friend', CHINESE_CHECKERS_RULES_FRIEND_HREF, 'article-cta article-cta-secondary'],
    ]);
    // The top row sits under the header, before the intro.
    expect(rows[0]!.compareDocumentPosition(page.querySelector('.article-body')!)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    // Nothing follows the closing row in the article body.
    expect(rows[1]!.nextElementSibling).toBeNull();
    expect(rows[1]!.parentElement?.lastElementChild).toBe(rows[1]);
    // No other play buttons: the authored closing row was replaced, not doubled.
    expect(page.querySelectorAll('.article-cta-row')).toHaveLength(2);
    // Six boards: the blocker figure went with the filled-target rule (2026-12-04).
    expect(page.querySelectorAll('svg.cc-board')).toHaveLength(6);
    expect(page.querySelectorAll('svg.cc-star')).toHaveLength(1);
  });

  it('shows no play row with the flag off', async () => {
    vi.stubEnv('VITE_CHINESE_CHECKERS_ENABLED', 'false');
    const { buildArticlePageFrom } = await import('./articles.js');
    const page = buildArticlePageFrom(CHINESE_CHECKERS_RULES_ARTICLE);
    expect(page.querySelectorAll('.article-play-cta')).toHaveLength(0);
  });

  it('carries the rules rail with itself last, named and marked, and joins no other page', async () => {
    const { buildArticlePageFrom, buildArticlePage } = await import('./articles.js');
    const page = buildArticlePageFrom(CHINESE_CHECKERS_RULES_ARTICLE);
    const links = [...page.querySelectorAll<HTMLAnchorElement>('.article-variant-sidebar a')];
    expect(links.length).toBeGreaterThan(2);
    const current = links.filter((link) => link.getAttribute('aria-current') === 'page');
    expect(current).toHaveLength(1);
    expect(current[0]).toBe(links.at(-1));
    expect(current[0]?.textContent?.trim()).toBe('Chinese Checkers');
    expect(current[0]?.querySelector('.variant-marker')?.getAttribute('aria-label')).toBe(
      'Chinese Checkers marker',
    );

    // Unlaunched: no registered rules page links to it.
    const other = buildArticlePage('gomoku');
    const otherHrefs = [...other.querySelectorAll<HTMLAnchorElement>('.article-variant-sidebar a')];
    expect(otherHrefs.length).toBeGreaterThan(2);
    expect(otherHrefs.some((link) => link.getAttribute('href')?.includes('chinese-checkers'))).toBe(
      false,
    );
  });
});
