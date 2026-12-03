import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { JIEQI_GEO } from '../live-jieqi-render.js';
import { LIVE_BOARD_GEO } from '../xiangqi-board.js';
import { xiangqiBoardAspect } from '../xiangqi-board-aspect.js';
import { createReviewScaffold, oneScreenBoardWidth } from './review-layout.js';

// #619: on a phone the game review's board shrinks so the board, the arrow bar
// and the move strip share one screen. happy-dom has no layout, so the boxes are
// stubbed with what a 320x568 jieqi review measured before the fit.

function box(top: number, bottom: number): DOMRect {
  return {
    top,
    bottom,
    height: bottom - top,
    left: 0,
    right: 0,
    width: 0,
    x: 0,
    y: top,
  } as DOMRect;
}

function phoneReview(): HTMLElement {
  const shell = document.createElement('main');
  shell.className = 'review-shell';
  shell.style.paddingBottom = '24px';
  const stage = document.createElement('div');
  stage.className = 'review-stage';
  const rail = document.createElement('div');
  rail.className = 'review-rail-main';
  const moves = document.createElement('section');
  moves.className = 'review-move-list';
  rail.append(moves);
  shell.append(stage, rail);
  document.body.append(shell);
  // Board 300x333 at 90; seat row, bar, gaps and the strip end at 563.
  stage.getBoundingClientRect = () => box(90, 451);
  moves.getBoundingClientRect = () => box(517, 563);
  return stage;
}

function stubPhone(matches: boolean): void {
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({ matches, media: query }) as unknown as MediaQueryList),
  );
}

describe('oneScreenBoardWidth', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  it('caps the board so the stack ends inside a 568px phone screen', () => {
    stubPhone(true);
    vi.stubGlobal('innerHeight', 568);
    const stage = phoneReview();
    // 568 - 90 (board top) - 24 (shell padding) - 140 (under the board) - 2 = 312 tall.
    const width = oneScreenBoardWidth(stage, 333, 0.9);
    expect(width).toBe(280);
    // The board that width gives keeps the strip's bottom inside the screen.
    expect(90 + width / 0.9 + 140 + 24).toBeLessThanOrEqual(568);
  });

  it('leaves the board alone above the phone breakpoint', () => {
    stubPhone(false);
    vi.stubGlobal('innerHeight', 568);
    expect(oneScreenBoardWidth(phoneReview(), 333, 0.9)).toBe(Number.POSITIVE_INFINITY);
  });

  it.each([640, 844])(
    'fills the study note from the fitted board at %ipx without drift',
    (height) => {
      stubPhone(true);
      vi.stubGlobal('innerHeight', height);
      vi.useFakeTimers();
      vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
        callback(0);
        return 1;
      });
      const root = document.createElement('div');
      document.body.append(root);
      const note = document.createElement('section');
      note.className = 'review-comment-panel--study';
      const moves = document.createElement('section');
      moves.className = 'review-move-list';
      const board = document.createElement('div');
      const abort = new AbortController();
      const scaffold = createReviewScaffold(root, {
        signal: abort.signal,
        reviewSurface: 'study',
        ariaLabel: 'Study',
        title: 'Study',
        summary: '',
        boards: [{ key: 'board', tier: 'primary', el: board }],
        boardAspect: 1,
        moves,
        navigation: document.createElement('nav'),
        navigationNote: note,
        phoneOneScreen: true,
      });
      const stage = scaffold.stage.el;
      const fittedHeight = () =>
        Number.parseFloat(stage.style.getPropertyValue('--review-stage-primary-max')) || 333;
      const sizedBox = () => ({ ...box(90, 90 + fittedHeight()), width: fittedHeight() });
      stage.getBoundingClientRect = sizedBox;
      board.getBoundingClientRect = sizedBox;
      stage.querySelector<HTMLElement>('.review-stage__primary')!.getBoundingClientRect = sizedBox;
      stage.closest<HTMLElement>('.review-shell__center')!.style.display = 'contents';
      const cluster = stage.closest<HTMLElement>('.review-shell__cluster')!;
      cluster.style.rowGap = '4px';
      cluster.getBoundingClientRect = () => ({ ...box(90, 600), width: 350 });
      moves.getBoundingClientRect = () => box(90 + fittedHeight() + 100, 90 + fittedHeight() + 140);
      const dock = document.createElement('div');
      dock.className = 'study-phone-dock';
      dock.getBoundingClientRect = () => box(height - 60, height);
      root.append(dock);
      const shell = stage.closest<HTMLElement>('.review-shell')!;
      scaffold.refit();
      const first = shell.style.getPropertyValue('--study-note-height');
      expect(Number.parseFloat(first)).toBeGreaterThanOrEqual(30);
      expect(
        moves.getBoundingClientRect().bottom + 4 + Number.parseFloat(first),
      ).toBeLessThanOrEqual(height - 60);
      if (height === 844) expect(Number.parseFloat(first)).toBeGreaterThan(100);
      scaffold.refit();
      expect(shell.style.getPropertyValue('--study-note-height')).toBe(first);
      abort.abort();
    },
  );

  it.each([640, 667, 740, 844])('reserves a study note and its fixed dock at %ipx', (height) => {
    stubPhone(true);
    vi.stubGlobal('innerHeight', height);
    const stage = phoneReview();
    const shell = stage.closest<HTMLElement>('.review-shell')!;
    shell.classList.add('review-shell--study');
    const page = document.createElement('div');
    shell.before(page);
    page.append(shell);
    const dock = document.createElement('div');
    dock.className = 'study-phone-dock';
    dock.getBoundingClientRect = () => box(height - 60, height);
    const note = document.createElement('section');
    note.className = 'review-comment-panel--study';
    note.getBoundingClientRect = () => box(567, 597);
    shell.append(note);
    page.append(dock);
    const width = oneScreenBoardWidth(stage, 333, 0.9);
    expect(90 + width / 0.9 + 140 + 24 + 30).toBeLessThanOrEqual(height - 60);
    // A tall note left over from another viewport never steals board height.
    note.getBoundingClientRect = () => box(567, 767);
    expect(oneScreenBoardWidth(stage, 333, 0.9)).toBe(width);
    // A chapter without move notes gives the band back to the board.
    note.hidden = true;
    expect(oneScreenBoardWidth(stage, 333, 0.9)).toBeGreaterThan(width);
  });

  it.each([
    ['Banqi', 568 / 312],
    ['Three Kingdoms Banqi', 586 / 330],
    ['Flip Jungle', 1],
    ['Xiangqi', 552 / 612],
    ['Jungle', 336 / 432],
  ])(
    'uses the space above the dock to fit the %s board without shrinking on each refit',
    (_, aspect) => {
      stubPhone(true);
      vi.stubGlobal('innerHeight', 844);
      const stage = phoneReview();
      const spacer = document.createElement('div');
      spacer.className = 'review-phone-spacer';
      stage.after(spacer);
      // Docking adds 200px between the board and controls. That free space is
      // available to the board, rather than part of the fixed control chrome.
      spacer.getBoundingClientRect = () => box(451, 651);
      const moves = stage.parentElement!.querySelector<HTMLElement>('.review-move-list')!;
      moves.getBoundingClientRect = () => box(717, 763);
      const expected = Math.floor((844 - 90 - 24 - 140 - 2) * aspect);
      expect(oneScreenBoardWidth(stage, 333, aspect)).toBe(expected);
      // A resized board takes 100px from the spacer; the dock stays put.
      stage.getBoundingClientRect = () => box(90, 551);
      spacer.getBoundingClientRect = () => box(551, 651);
      expect(oneScreenBoardWidth(stage, 433, aspect)).toBe(expected);
    },
  );

  it('reserves the analysis toolbar and its page padding on a short phone', () => {
    stubPhone(true);
    vi.stubGlobal('innerHeight', 568);
    const stage = phoneReview();
    const shell = stage.closest<HTMLElement>('.review-shell')!;
    const root = document.createElement('div');
    root.className = 'has-analysis-phone-bar';
    root.style.paddingBottom = '68px';
    shell.before(root);
    root.append(shell);
    const bar = document.createElement('nav');
    bar.className = 'analysis-phone-bar';
    bar.getBoundingClientRect = () => box(508, 568);
    root.append(bar);
    const width = oneScreenBoardWidth(stage, 333, 1);
    expect(width).toBe(244);
    expect(90 + width + 140 + 24 + 68).toBeLessThanOrEqual(568);
  });
});

// #619 round 3 (Brian, 2026-10-28: "I don't really love that the board has been
// shrunk so much"): the xiangqi and jieqi board is at least 340px wide on a
// 390x664 phone in the chart state, engine off or on. The chrome heights come
// from the phone stylesheets themselves, so loosening any of them fails here;
// the rest are the seat rows and borders the browser measured (52px site nav,
// 28px top seat room, 28px bottom seat room, the arrow bar's two 1px borders
// and the move strip's top one; the function measures to the list's foot).
describe('phone game review board size', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  const read = (name: string) =>
    readFileSync(resolve(__dirname, name), 'utf-8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\s+/g, ' ');
  const sheetCss = read('review-info-sheet.css');
  const stripCss = read('review-phone-analysis.css');
  const phoneOnly = (css: string) => css.slice(css.indexOf('@media (max-width: 600px)'));

  /** The first px number of `prop` in the rule whose selector ends with `selectorEnd`. */
  function px(css: string, selectorEnd: string, prop: string): number {
    const at = css.indexOf(`${selectorEnd} {`);
    expect(at, selectorEnd).toBeGreaterThanOrEqual(0);
    const body = css.slice(at + selectorEnd.length + 2, css.indexOf('}', at));
    // A bare 0 counts too: the edge-to-edge rows write `row-gap: 0`.
    const match = new RegExp(`(?:^|;|\\s)${prop}: [^;]*?(-?\\d+(?:\\.\\d+)?)(?:px|;|\\s|$)`).exec(
      body,
    );
    expect(match, `${selectorEnd} ${prop}`).not.toBeNull();
    return Number(match?.[1]);
  }

  /** Top and bottom of the phone shell's `padding` shorthand (edge to edge
   *  since 2026-11-06); the safe-area inset counts as 0 on the test phone. */
  function shellPadding(css: string): { shellTop: number; shellBottom: number } {
    const selector = '.has-review-info-sheet main.review-shell';
    const at = css.indexOf(`${selector} {`);
    expect(at, selector).toBeGreaterThanOrEqual(0);
    const body = css.slice(at + selector.length + 2, css.indexOf('}', at));
    const match = /(?:^|;|\s)padding: ([^;]+)/.exec(body);
    expect(match, `${selector} padding`).not.toBeNull();
    const sides = match![1]!
      .replace(/env\([^)]*\)/g, '0')
      .trim()
      .split(' ')
      .map((v) => Number.parseFloat(v));
    return { shellTop: sides[0]!, shellBottom: sides[2] ?? sides[0]! };
  }

  function chrome() {
    const sheet = phoneOnly(sheetCss);
    const strip = phoneOnly(stripCss);
    return {
      ...shellPadding(sheet),
      gap: px(sheet, '.review-shell__cluster.review-shell__cluster--col1-stack', 'row-gap'),
      chart:
        px(strip, '.review-phone-analysis .advantage-chart__svg', 'height') +
        2 * px(strip, '.review-phone-analysis', 'padding'),
      bar: px(sheet, '.move-nav-bar.review-controls > .move-nav-bar__button', 'height') + 2,
      strip: px(sheet, '.review-move-list .review-move-list__rows', 'height') + 1,
      // The engine row under the strip and its top border (#1312), reserved
      // while the engine is off.
      engineRow: px(sheet, '.review-shell__cluster .analysis-engine-bar', 'height') + 1,
    };
  }

  function boardWidth(
    viewportHeight: number,
    engineOn: boolean,
    aspect = xiangqiBoardAspect(LIVE_BOARD_GEO),
  ): number {
    const c = chrome();
    const boardTop = 52 + c.shellTop + 28;
    // Seat room, gap, chart strip, gap, arrow bar, gap, move strip.
    const under = 28 + c.gap + c.chart + c.gap + c.bar + c.gap + c.strip;
    stubPhone(true);
    vi.stubGlobal('innerHeight', viewportHeight);
    const stage = phoneReview();
    stage.closest<HTMLElement>('.review-shell')!.style.paddingBottom = `${c.shellBottom}px`;
    const boardHeight = 300;
    stage.getBoundingClientRect = () => box(boardTop, boardTop + boardHeight);
    const rail = stage.parentElement!.querySelector<HTMLElement>('.review-rail-main')!;
    rail.querySelector<HTMLElement>('.review-move-list')!.getBoundingClientRect = () =>
      box(boardTop, boardTop + boardHeight + under);
    // The engine row is the rail's last row, the same height whether the engine
    // runs or not, so engineOn changes nothing the fit can see.
    const engineRow = document.createElement('div');
    engineRow.className = 'analysis-engine-bar';
    engineRow.hidden = !engineOn;
    rail.append(engineRow);
    const rowTop = boardTop + boardHeight + under;
    engineRow.getBoundingClientRect = () => box(rowTop, rowTop + c.engineRow);
    return oneScreenBoardWidth(stage, boardHeight, aspect);
  }

  it('gives the xiangqi and jieqi boards at least 340px on a 390x664 phone, engine off and on', () => {
    const jieqi = xiangqiBoardAspect(JIEQI_GEO);
    expect(boardWidth(664, false)).toBeGreaterThanOrEqual(340);
    expect(boardWidth(664, true)).toBeGreaterThanOrEqual(340);
    expect(boardWidth(664, false, jieqi)).toBeGreaterThanOrEqual(340);
    expect(boardWidth(664, true, jieqi)).toBeGreaterThanOrEqual(340);
    // Switching the engine on moves nothing (#1312): the board keeps its size.
    expect(boardWidth(664, true)).toBe(boardWidth(664, false));
  });

  it('counts the engine row under the strip against the board', () => {
    stubPhone(true);
    vi.stubGlobal('innerHeight', 568);
    const stage = phoneReview();
    const without = oneScreenBoardWidth(stage, 333, 0.9);
    const row = document.createElement('div');
    row.className = 'analysis-engine-bar';
    stage.parentElement!.querySelector('.review-rail-main')!.append(row);
    row.getBoundingClientRect = () => box(563, 596);
    // 33px more under the board: 33 * 0.9 = 29.7px narrower, floored.
    expect(oneScreenBoardWidth(stage, 333, 0.9)).toBe(Math.floor((568 - 90 - 24 - 173 - 2) * 0.9));
    expect(oneScreenBoardWidth(stage, 333, 0.9)).toBeLessThan(without);
  });

  it('keeps the arrows at a 40px tap floor while packing the chrome', () => {
    const c = chrome();
    expect(c.gap).toBeLessThanOrEqual(4);
    expect(c.chart).toBeLessThanOrEqual(40);
    // Tap floor for the arrows.
    expect(c.bar - 2).toBeGreaterThanOrEqual(40);
    expect(c.gap * 3 + c.chart + c.bar + c.strip + c.shellBottom).toBeLessThanOrEqual(143);
  });
});
