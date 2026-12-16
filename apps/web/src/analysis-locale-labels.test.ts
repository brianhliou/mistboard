import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { analysisPageTitle } from './analysis-page.js';
import { attachBoardResizeGrip } from './board-resize.js';
import { ensureLocaleCatalog } from './i18n/catalog.js';
import { relabelThemeControls } from './theme.js';
import { xiangqiPieceAriaLabel, xiangqiPieceGhostSvg } from './xiangqi-board.js';

// The analysis board in a zh locale: its tab title and its screen-reader
// labels are in the same language as the board.

beforeAll(async () => {
  await Promise.all([ensureLocaleCatalog('zh-Hans'), ensureLocaleCatalog('zh-Hant')]);
});

afterEach(() => {
  window.history.replaceState({}, '', '/');
  document.body.replaceChildren();
});

describe('analysis tab title', () => {
  it('is built after the locale chunk, never by t() at route time', () => {
    // A title built synchronously in main.ts runs before a zh catalog loads, so
    // it comes out English under a Chinese board (stored zh-Hant locale on the
    // unprefixed /analysis/xiangqi). setTitleKey's t(key) waits for the chunk.
    const main = readFileSync(resolve(__dirname, 'main.ts'), 'utf8');
    expect(main).not.toMatch(/setTitle\(t\('/);
  });

  it('names the variant in the interface language', () => {
    window.history.replaceState({}, '', '/zh-hant/analysis/xiangqi');
    expect(analysisPageTitle('xiangqi')).toBe('象棋分析');
    window.history.replaceState({}, '', '/analysis/xiangqi');
    expect(analysisPageTitle('xiangqi')).toBe('Xiangqi analysis');
  });
});

describe('analysis board labels', () => {
  it('names pieces in the interface language, English unchanged', () => {
    window.history.replaceState({}, '', '/zh-hant/analysis/xiangqi');
    expect(xiangqiPieceAriaLabel({ color: 'red', role: 'chariot' })).toBe('紅車');
    expect(xiangqiPieceGhostSvg({ color: 'black', role: 'horse' })).toContain('aria-label="黑馬"');
    window.history.replaceState({}, '', '/zh-hans/analysis/xiangqi');
    expect(xiangqiPieceAriaLabel({ color: 'red', role: 'chariot' })).toBe('红车');
    window.history.replaceState({}, '', '/analysis/xiangqi');
    expect(xiangqiPieceAriaLabel({ color: 'red', role: 'chariot' })).toBe('red chariot');
  });

  it('labels the resize grip in the interface language', () => {
    window.history.replaceState({}, '', '/zh-hant/analysis/xiangqi');
    const host = document.createElement('div');
    const board = document.createElement('div');
    host.append(board);
    document.body.append(host);
    const grip = attachBoardResizeGrip(host, board);
    expect(grip.getAttribute('aria-label')).toBe('調整棋盤大小');
    expect(grip.title).not.toMatch(/[A-Za-z]/);
  });

  it('relabels the boot-time settings gear once the locale has loaded', () => {
    window.history.replaceState({}, '', '/zh-hans/analysis/xiangqi');
    const control = document.createElement('div');
    control.dataset.themeControl = '';
    control.setAttribute('aria-label', 'Display and sound settings');
    const trigger = document.createElement('button');
    trigger.className = 'theme-control-trigger';
    trigger.setAttribute('aria-label', 'Settings');
    trigger.title = 'Settings';
    const panel = document.createElement('div');
    panel.className = 'theme-control-panel';
    panel.setAttribute('aria-label', 'Display and sound settings');
    control.append(trigger, panel);
    document.body.append(control);
    relabelThemeControls();
    expect(control.getAttribute('aria-label')).toBe('显示与音效设置');
    expect(trigger.getAttribute('aria-label')).toBe('设置');
    expect(trigger.title).toBe('设置');
    expect(panel.getAttribute('aria-label')).toBe('显示与音效设置');
  });
});
