import { loadArticleI18n } from '../article-i18n-runtime.js';
import { luatCoUpArticle } from './content/luat-co-up.js';
import { jieqiPlatformArticle } from './content/jieqi-platform.js';
import { deriveTranslation } from './derived-translation.js';
import type { Locale } from '../i18n/locale.js';
import { textCard } from './text-card.js';
import {
  JIEQI_FIRST_FLIP_BOARD,
  JIEQI_GAME_MOVE_5_ROWS,
  JIEQI_GAME_MOVE_10_ROWS,
  JIEQI_SIX_FLIPS_BOARD,
} from './diagrams.js';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  type JieqiMove,
  type JieqiSquare,
  applyJieqiMove,
  getJieqiPublicView,
  parseJieqiFen,
} from '@mistboard/game';

type JieqiPlanNode = { uci: string; children: JieqiPlanNode[] };
import { describe, expect, it } from 'vitest';
import { buildArticlePage, renderArticleThumbnail } from '../articles.js';
import { articles } from '../articles-data.js';
import { coUpArticle } from './content/co-up.js';
import { isLanguageNeutralLabel, substituteSvgText, svgTextLabels } from './svg-labels.js';

// Article renders below call the zh dictionaries synchronously; the page
// mounts await this load before they render (#1352).
await loadArticleI18n('zh-Hans');

describe('svg diagram labels', () => {
  it('reads and swaps text nodes by their trimmed, decoded text', () => {
    const svg = '<svg><text x="1"> RED&#39;S VIEW </text><text>A &amp; B</text><title>keep</title></svg>';
    expect(svgTextLabels(svg)).toEqual(["RED'S VIEW", 'A & B', 'keep']);
    expect(substituteSvgText(svg, { "RED'S VIEW": '红方视野', 'A & B': 'x < y' })).toBe(
      '<svg><text x="1">红方视野</text><text>x &lt; y</text><title>keep</title></svg>',
    );
  });

  it('looks a node carrying data-i18n-key up by that key, not its text', () => {
    const svg = '<svg><text data-i18n-key="red General">General</text><text>General</text></svg>';
    expect(svgTextLabels(svg)).toEqual(['red General', 'General']);
    expect(substituteSvgText(svg, { 'red General': '帥', General: '將' })).toBe(
      '<svg><text data-i18n-key="red General">帥</text><text>將</text></svg>',
    );
  });

  it('treats coordinates, sample sizes, identifiers and the domain as language-neutral', () => {
    for (const t of ['a', 'n=33', 'only-mate', 'mistboard.com', '车吃马']) {
      expect(isLanguageNeutralLabel(t), t).toBe(true);
    }
    for (const t of ['CAPTURE', 'farm', 'RED’S VIEW']) expect(isLanguageNeutralLabel(t), t).toBe(false);
  });
});

// End to end through the real renderers: the zh path swaps labels in the DOM
// (localizeSvgMarkup), the Vietnamese derived page swaps them in its thunk.
describe('rendered figures carry translated labels', () => {
  const figureText = (page: HTMLElement) =>
    [...page.querySelectorAll('.article-figure svg text')].map((n) => n.textContent?.trim());

  it('zh-Hans jieqi rules page', () => {
    const labels = figureText(buildArticlePage('jieqi', 'zh-Hans'));
    expect(labels).toContain('你看到的');
    expect(labels).toContain('按马走');
    expect(labels).not.toContain('WHAT YOU SEE');
    expect(labels).not.toContain('MOVES AS A HORSE');
    expect(labels).not.toContain('CAPTURE');
  });

  it('zh-Hant xiangqi mahjong page names each tile by its colour', () => {
    const page = buildArticlePage('xiangqi-mahjong-32', 'zh-Hant');
    const tileNames = [...page.querySelectorAll('.article-figure svg .xmj-kind-label')].map((n) =>
      n.textContent?.trim(),
    );
    expect(tileNames).toEqual(['帥', '仕', '相', '俥', '傌', '炮', '兵', '將', '士', '象', '車', '馬', '砲', '卒']);
    expect(figureText(page)).not.toContain('General');
    const tiles = page.querySelector('.article-figure svg.xmj-article-tiles');
    expect(tiles?.getAttribute('aria-label')).toBe('全部 32 張牌：上排十六張紅牌，下排十六張黑牌');
  });

  it('Vietnamese jieqi openings page', () => {
    const labels = figureText(buildArticlePage('khai-cuoc-co-up'));
    expect(labels).toContain('THẾ BAN ĐẦU ĐÃ XÁO');
    expect(labels).not.toContain('FOUR OPENINGS, ONE MOVE EACH');
  });

  it.each([
    ['jieqi-platform', 'en', 'Very unlucky', 'No warning'],
    ['jieqi-platform', 'zh-Hans', '非常不幸', '无警示'],
    ['jieqi-platform', 'zh-Hant', '非常不幸', '無警示'],
    ['co-up', 'en', 'Rất không may', 'Không cảnh báo'],
    ['co-up', 'zh-Hant', 'Rất không may', 'Không cảnh báo'],
  ] as const)('keeps %s close-up labels in their article language under %s', (slug, lang, luck, grade) => {
    const page = buildArticlePage(slug, lang === 'en' ? undefined : lang);
    const titles = [...page.querySelectorAll('.article-piece-marks svg title')].map((n) => n.textContent);
    expect(titles).toContain(luck);
    expect(titles).toContain(grade);
  });
});

describe('index cards carry translated words', () => {
  const cardText = (el: HTMLElement) =>
    [...el.querySelectorAll('svg text')].map((n) => ({
      text: n.textContent?.trim(),
      keep: n.getAttribute('translate') === 'no',
    }));

  it('a card is in the page language, every line', () => {
    // The jqe card: a translated label over figures kept as written.
    const jqe = articles.find((a) => a.slug === 'jqe');
    if (!jqe?.thumbnail) throw new Error('jqe card missing');
    const zh = cardText(renderArticleThumbnail(jqe.thumbnail, 'zh-Hant'));
    expect(zh).toEqual([
      { text: 'jqe 對 AB-JChess', keep: false },
      { text: '+67Elo', keep: true },
      { text: '171', keep: true },
      { text: '114', keep: true },
    ]);
    const en = cardText(renderArticleThumbnail(jqe.thumbnail, 'en'));
    expect(en).toEqual([
      { text: 'jqe vs AB-JChess', keep: false },
      { text: '+67Elo', keep: true },
      { text: '171', keep: true },
      { text: '114', keep: true },
    ]);
  });

  it('a derived card swaps its words inside the SVG', () => {
    // The mechanism, on a jieqi text card: co-up itself draws a board now, and
    // so does jieqi-platform, so the fixture carries the text card.
    const source = {
      ...jieqiPlatformArticle,
      thumbnail: {
        kind: 'svg' as const,
        svg: (locale: Locale) =>
          textCard(
            { palette: 'xiangqi', eyebrow: 'XIANGQI', lead: 'JIEQI', tagline: 'HIDDEN PIECES, OPEN BOARD', ariaLabel: 'A Jieqi card' },
            locale,
          ),
      },
    };
    const derived = deriveTranslation(source, {
      slug: 'card-words-fixture',
      sourceLang: 'vi',
      dict: {
        XIANGQI: 'CỜ TƯỚNG',
        JIEQI: 'CỜ ÚP',
        'HIDDEN PIECES, OPEN BOARD': 'QUÂN ÚP, BÀN CỜ MỞ',
      },
    });
    const svg = derived.thumbnail?.kind === 'svg' ? derived.thumbnail.svg : '';
    // Whatever interface the reader saved: a zh one must not flip the layout.
    for (const locale of ['en', 'zh-Hant'] as const) {
      const markup = typeof svg === 'function' ? svg(locale) : svg;
      expect(svgTextLabels(markup), locale).toEqual(['CỜ TƯỚNG', 'CỜ ÚP', 'QUÂN ÚP, BÀN CỜ MỞ']);
    }
  });

  it('the two Vietnamese jieqi cards are boards with no words, and not the same board', () => {
    const draw = (article: typeof coUpArticle) => {
      const svg = article.thumbnail?.kind === 'svg' ? article.thumbnail.svg : '';
      return typeof svg === 'function' ? svg('en') : svg;
    };
    const guide = draw(coUpArticle);
    const rules = draw(luatCoUpArticle);
    // The only text is the board's own river inscription, which the crop hides.
    const words = (markup: string) => svgTextLabels(markup).filter((label) => !'楚河漢界'.includes(label));
    expect(words(guide)).toEqual([]);
    expect(words(rules)).toEqual([]);
    expect(guide).not.toBe(rules);
    // Both are the sample game on the rules page, as both players saw it after
    // Black's 5th move and after Red's 10th.
    const tree = JSON.parse(
      // Vitest runs from apps/web.
      readFileSync(
        resolve(process.cwd(), '../../scripts/variant-lab/rules-page-games/plans/jieqi.plan.json'),
        'utf8',
      ),
    ).create.chapter.tree as { rootFen: string; root: JieqiPlanNode };
    const parsed = parseJieqiFen(tree.rootFen);
    if (!parsed.ok) throw new Error(parsed.error);
    const letters = { general: 'k', advisor: 'a', elephant: 'b', horse: 'n', chariot: 'r', cannon: 'c', soldier: 'p' };
    const rowsAt: string[] = [];
    let state = parsed.state;
    for (let node = tree.root.children[0]; node; node = node.children[0]) {
      const [, from, to] = /^([a-i]\d+)([a-i]\d+)$/.exec(node.uci) ?? [];
      const next = applyJieqiMove(state, { from, to } as JieqiMove);
      expect(next, node.uci).not.toBe(state);
      state = next;
      const board = getJieqiPublicView(state).board;
      const rows: string[] = [];
      for (let rank = 10; rank >= 1; rank -= 1) {
        rows.push(
          [...'abcdefghi']
            .map((file) => {
              const cell = board[`${file}${rank}` as JieqiSquare];
              if (!cell) return '.';
              const char = cell.faceDown ? 'x' : letters[cell.role];
              return cell.color === 'red' ? char.toUpperCase() : char;
            })
            .join(''),
        );
      }
      rowsAt.push(rows.join('/'));
    }
    expect(JIEQI_GAME_MOVE_5_ROWS).toBe(rowsAt[9]);
    expect(JIEQI_GAME_MOVE_10_ROWS).toBe(rowsAt[18]);
    // Each card shows Black pieces in Red's half, and the guide shows more.
    const blackInRedHalf = (board: typeof JIEQI_SIX_FLIPS_BOARD) =>
      Object.entries(board).filter(([sq, cell]) => Number(sq.slice(1)) <= 5 && cell?.piece.color === 'black');
    expect(blackInRedHalf(JIEQI_FIRST_FLIP_BOARD)).toHaveLength(1);
    expect(blackInRedHalf(JIEQI_SIX_FLIPS_BOARD)).toHaveLength(3);
    // Neither card puts a piece under the list's date pill or star.
    expect(guide).not.toContain('data-tag-clash');
    expect(rules).not.toContain('data-tag-clash');
  });
});
