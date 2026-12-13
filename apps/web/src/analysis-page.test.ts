import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ANALYSIS_VARIANTS, analysisVariantFromPath } from './analysis-catalog.js';
import {
  buildVariantPicker,
  mountAnalysisPage,
  pickerColumnMove,
  pickerRowsPerColumn,
} from './analysis-page.js';
import { setResolvedAdmin, writeAdminHint } from './signed-in-state.js';
import { variantPublicSurfaceEnabled } from './variant-public-surfaces.js';

// The variant picker (#1292): a button opening a listbox of variant links.
const pickerList = (root: ParentNode) =>
  root.querySelector<HTMLElement>('.analysis-variant-picker [role="listbox"]');
const offeredIds = (root: ParentNode): string[] =>
  [...root.querySelectorAll<HTMLAnchorElement>('.analysis-variant-picker [role="option"]')].map(
    (row) => row.dataset.variant ?? '',
  );
const selectedRow = (root: ParentNode) =>
  root.querySelector<HTMLAnchorElement>('.analysis-variant-picker [aria-selected="true"]');

beforeEach(() => {
  vi.stubEnv('VITE_GOMOKU_ENABLED', 'false');
  // Fanfanqi's board answers to its build flag, on wherever it is offered.
  vi.stubEnv('VITE_FFQ_BANQI_ENABLED', 'true');
  vi.stubEnv('VITE_CHINESE_CHECKERS_ENABLED', 'false');
  // Go is launched; its build flag is the kill switch (#1231).
  vi.stubEnv('VITE_GO_ENABLED', 'true');
  setResolvedAdmin(false);
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('{}', { status: 404 })),
  );
  const store = new Map<string, string>();
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
      removeItem: (key: string) => store.delete(key),
    },
  });
});

afterEach(() => {
  setResolvedAdmin(undefined);
  writeAdminHint(false);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
  window.history.replaceState(null, '', '/');
});

// Chinese checkers keeps its build flag as a kill switch after launch (#1232),
// as Gomoku does: the route parses, but with the flag off the board does not
// mount (no worker starts) and no picker offers it, not even its own page's; an
// admin gets nothing extra.
describe('Chinese checkers analysis gate', () => {
  it.each([false, true])('refuses the board with the flag off (admin=%s)', async (admin) => {
    setResolvedAdmin(admin);
    const worker = vi.fn();
    vi.stubGlobal('Worker', worker);
    expect(analysisVariantFromPath('/analysis/chinese-checkers')).toBe('chinese-checkers');
    const root = document.createElement('div');
    document.body.append(root);
    await mountAnalysisPage(root, 'chinese-checkers');
    expect(root.querySelector('h1')?.textContent).toMatch(/^Chinese checkers unavailable$/i);
    expect(root.querySelector('.review-shell')).toBeNull();
    expect(root.querySelector('.analysis-variant-picker')).toBeNull();
    expect(worker).not.toHaveBeenCalled();
    expect(
      buildVariantPicker('xiangqi').querySelector(
        '[role="option"][data-variant="chinese-checkers"]',
      ),
    ).toBeNull();
    expect(
      buildVariantPicker('xiangqi', '/editor').querySelector(
        '[role="option"][data-variant="chinese-checkers"]',
      ),
    ).toBeNull();
  });

  it('mounts the board and offers it in the picker with the flag on', async () => {
    vi.stubEnv('VITE_CHINESE_CHECKERS_ENABLED', 'true');
    const root = document.createElement('div');
    document.body.append(root);
    await mountAnalysisPage(root, 'chinese-checkers');
    expect(root.querySelector('.review-shell--analysis')).not.toBeNull();
    expect(root.querySelector('.cc-board, svg [data-hole]')).not.toBeNull();
    expect(selectedRow(root)?.dataset.variant).toBe('chinese-checkers');
    expect(
      buildVariantPicker('xiangqi').querySelector(
        '[role="option"][data-variant="chinese-checkers"]',
      ),
    ).not.toBeNull();
    // The editor has a Chinese checkers board too, under the same flag.
    expect(
      buildVariantPicker('xiangqi', '/editor')
        .querySelector('[role="option"][data-variant="chinese-checkers"]')
        ?.getAttribute('href'),
    ).toBe('/editor/chinese-checkers');
  });
});

// Go's board answers to goOffered() (#1231): the build flag opens it to
// everyone; with the flag off (the kill switch) only an admin gets the board
// and the picker row, as with the Go table itself.
describe('Go analysis gate', () => {
  it('refuses the board and the picker row with the flag off for a non-admin', async () => {
    vi.stubEnv('VITE_GO_ENABLED', 'false');
    const worker = vi.fn();
    vi.stubGlobal('Worker', worker);
    expect(analysisVariantFromPath('/analysis/go')).toBe('go');
    const root = document.createElement('div');
    document.body.append(root);
    await mountAnalysisPage(root, 'go');
    expect(root.querySelector('h1')?.textContent).toMatch(/^Go unavailable$/i);
    expect(root.querySelector('.review-shell')).toBeNull();
    expect(worker).not.toHaveBeenCalled();
    expect(
      buildVariantPicker('xiangqi').querySelector('[role="option"][data-variant="go"]'),
    ).toBeNull();
  });

  it('mounts the board for an admin with the flag off, and for everyone with it on', async () => {
    for (const [flag, admin] of [
      ['false', true],
      ['true', false],
    ] as const) {
      vi.stubEnv('VITE_GO_ENABLED', flag);
      setResolvedAdmin(admin);
      const root = document.createElement('div');
      document.body.append(root);
      await mountAnalysisPage(root, 'go');
      expect(root.querySelector('.review-shell--analysis')).not.toBeNull();
      expect(root.querySelector('.go-board')).not.toBeNull();
      expect(selectedRow(root)?.dataset.variant).toBe('go');
      expect(
        buildVariantPicker('xiangqi', '/editor').querySelector(
          '[role="option"][data-variant="go"]',
        ),
      ).not.toBeNull();
      root.remove();
    }
  });
});

describe('Gomoku analysis admission and offerings', () => {
  it('recognizes the route independently of viewer admission', () => {
    expect(analysisVariantFromPath('/analysis/gomoku')).toBe('gomoku');
    expect(analysisVariantFromPath('/analysis/gomoku/extra')).toBeNull();
  });

  it.each([undefined, false])(
    'refuses a direct mount for admin=%s with the flag off',
    async (admin) => {
      setResolvedAdmin(admin);
      writeAdminHint(false);
      const worker = vi.fn();
      vi.stubGlobal('Worker', worker);
      const root = document.createElement('div');
      document.body.append(root);
      await mountAnalysisPage(root, 'gomoku');
      expect(root.querySelector('h1')?.textContent).toBe('Gomoku unavailable');
      expect(root.textContent).toContain('This route is not enabled in this build.');
      expect(root.querySelector('.review-shell')).toBeNull();
      expect(root.querySelector('.analysis-variant-picker')).toBeNull();
      expect(worker).not.toHaveBeenCalled();
    },
  );

  it('admits an admin to a dealt-opening tree board with local analysis off', async () => {
    setResolvedAdmin(true);
    const root = document.createElement('div');
    document.body.append(root);
    await mountAnalysisPage(root, 'gomoku');
    expect(root.querySelector('.gomoku-live-board')).not.toBeNull();
    // A bare route deals a live-game opening (#1298): two black, three white.
    expect(root.querySelectorAll('[data-piece-square]')).toHaveLength(5);
    expect(pickerList(root)?.getAttribute('aria-label')).toBe('Analysis variant');
    expect(selectedRow(root)?.dataset.variant).toBe('gomoku');
    expect(root.querySelector('.engine-panel__switch')?.getAttribute('aria-checked')).toBe('false');
    expect(root.querySelector('.review-eval-bar')).not.toBeNull();
    expect(root.querySelector('.review-move-list')).not.toBeNull();
    const menu = root.querySelector('.move-nav-menu');
    expect(menu?.textContent ?? '').toContain('Board editor');
    expect(menu?.textContent ?? '').not.toMatch(/Study|Flip board/);
    expect(root.querySelector('[data-analysis-bar="flip"]')).toBeNull();
    root
      .querySelector('[data-square="a1"] .gomoku-hit')!
      .dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(root.querySelector('[data-piece-square="a1"]')).not.toBeNull();
  });

  it.each([
    { flag: 'false', admin: false, offered: false },
    { flag: 'false', admin: true, offered: true },
    { flag: 'true', admin: false, offered: true },
  ])('offers Gomoku in the analysis picker only under its gate: %j', ({ flag, admin, offered }) => {
    vi.stubEnv('VITE_GOMOKU_ENABLED', flag);
    setResolvedAdmin(admin);
    const picker = buildVariantPicker('xiangqi');
    expect(!!picker.querySelector('[role="option"][data-variant="gomoku"]')).toBe(offered);
    // The current-variant exception must never advertise a denied Gomoku board.
    expect(
      !!buildVariantPicker('gomoku').querySelector('[role="option"][data-variant="gomoku"]'),
    ).toBe(offered);
    // The editor's picker asks the same gate (#1372).
    expect(
      !!buildVariantPicker('xiangqi', '/editor').querySelector(
        '[role="option"][data-variant="gomoku"]',
      ),
    ).toBe(offered);
  });

  it('does not let a stale admin hint offer Gomoku after player auth resolves', () => {
    writeAdminHint(true);
    setResolvedAdmin(false);
    expect(
      buildVariantPicker('xiangqi').querySelector('[role="option"][data-variant="gomoku"]'),
    ).toBeNull();
  });
});

// End-to-end wiring (jsdom): every catalog variant mounts a working analysis
// board — the variant dropdown (with the current variant selected), the meta
// card, and the tree review's move list. This is the registry-driven
// conformance test for the /analysis surface: a catalog entry whose loader or
// review mount breaks fails here, not in prod.

describe('analysis page', () => {
  for (const variant of ANALYSIS_VARIANTS) {
    it(`mounts the ${variant.id} analysis board with the variant picker`, async () => {
      // Capability coverage includes the hidden boards, under their real gates:
      // Gomoku's and Xiangqi Mahjong's open for an admin; Chinese Checkers
      // opens under its build flag.
      const admin = variant.id === 'gomoku' || variant.id === 'xiangqi-mahjong';
      setResolvedAdmin(admin);
      if (variant.id === 'chinese-checkers') vi.stubEnv('VITE_CHINESE_CHECKERS_ENABLED', 'true');
      const root = document.createElement('div');
      document.body.append(root);
      try {
        await mountAnalysisPage(root, variant.id);

        expect(pickerList(root), 'variant dropdown').not.toBeNull();
        expect(selectedRow(root)?.dataset.variant).toBe(variant.id);
        // Every LAUNCHED variant, plus this board's own even when it is not
        // launched yet. The dropdown stopped being "one option per catalog
        // entry" when unlaunched boards became reachable but unadvertised.
        const expected = ANALYSIS_VARIANTS.filter((entry) =>
          entry.id === 'gomoku' || entry.id === 'xiangqi-mahjong'
            ? admin
            : entry.id === 'chinese-checkers'
              ? variant.id === 'chinese-checkers'
              : entry.id === variant.id || variantPublicSurfaceEnabled(entry.id),
        );
        expect(offeredIds(root)).toHaveLength(expected.length);

        // The selected row and the button carry the site label.
        expect(selectedRow(root)?.textContent).toBe(variant.label);
        expect(root.querySelector('.analysis-variant-picker__label')?.textContent).toBe(
          variant.label,
        );

        // The tree review mounted: a move list ready for branching.
        expect(root.querySelector('.review-move-list'), 'move list').not.toBeNull();
        // All analysis variants share one board-perimeter contract, including
        // fog variants that do not yet mount an eval gauge.
        expect(root.classList.contains('analysis-route')).toBe(true);
        expect(root.querySelector('.review-shell--analysis')).not.toBeNull();
        expect(root.querySelector('.review-shell--game')).toBeNull();
        // Lichess minimalism: the dropdown IS the left rail — no meta card.
        expect(root.querySelector('.game-meta-card')).toBeNull();
        // Gomoku imports its JSON export, with no FEN importer/editor.
        if (variant.id === 'xiangqi-mahjong') {
          // One hand from a fresh deal; its import is a later slice.
          expect(root.querySelector('.review-import')).toBeNull();
          expect(root.querySelector('.xmj-table')).not.toBeNull();
        } else if (variant.id === 'gomoku') {
          expect(root.querySelector('.review-import textarea')).not.toBeNull();
          expect(root.querySelector('.review-import input')).toBeNull();
        } else if (variant.id === 'chinese-checkers') {
          // One start position and no position format to paste yet.
          expect(root.querySelector('.review-import')).toBeNull();
        } else {
          expect(root.querySelector('.review-import'), 'import block').not.toBeNull();
          expect(root.querySelector<HTMLInputElement>('.review-import input')?.readOnly).toBe(
            false,
          );
        }
      } finally {
        root.remove();
      }
    });
  }
});

// The dropdown is a public surface. An unlaunched variant keeps a working board
// at its own URL but is not OFFERED, so nothing advertises it before it
// launches.
//
// The retired variants pin the hidden half by name: Fortress and Atomic
// Xiangqi (retired 2026-10-11) are absent from the picker on any other board
// and present on their own, so a finished game's analysis link still opens.
describe('analysis variant picker', () => {
  it('offers public variants without the retired or gated ones', async () => {
    const root = document.createElement('div');
    document.body.append(root);
    try {
      await mountAnalysisPage(root, 'xiangqi');
      const offered = offeredIds(root);
      const hidden = [
        'fortress-xiangqi',
        'atomic-xiangqi',
        'gomoku',
        'xiangqi-mahjong',
        'chinese-checkers',
      ];
      for (const id of hidden) expect(offered).not.toContain(id);
      expect(offered).toEqual(
        ANALYSIS_VARIANTS.map((variant) => variant.id).filter((id) => !hidden.includes(id)),
      );
    } finally {
      root.remove();
    }
  });

  it('drops Fanfanqi from the picker while its build flag is off', async () => {
    vi.stubEnv('VITE_FFQ_BANQI_ENABLED', 'false');
    const root = document.createElement('div');
    document.body.append(root);
    try {
      await mountAnalysisPage(root, 'xiangqi');
      expect(offeredIds(root)).not.toContain('ffq-banqi');
    } finally {
      root.remove();
    }
  });

  it('keeps a retired variant selected on its own board', async () => {
    for (const id of ['fortress-xiangqi', 'atomic-xiangqi'] as const) {
      const root = document.createElement('div');
      document.body.append(root);
      try {
        await mountAnalysisPage(root, id);
        expect(selectedRow(root)?.dataset.variant).toBe(id);
      } finally {
        root.remove();
      }
    }
  });

  it('keeps the zh prefix when switching boards, and drops it for a retired one', () => {
    const href = (picker: HTMLElement, id: string) =>
      picker.querySelector<HTMLAnchorElement>(`a[data-variant="${id}"]`)?.getAttribute('href');
    window.history.replaceState(null, '', '/zh-hans/analysis/xiangqi');
    const fromXiangqi = buildVariantPicker('xiangqi');
    expect(href(fromXiangqi, 'banqi')).toBe('/zh-hans/analysis/banqi');
    expect(href(fromXiangqi, 'three-kingdoms-banqi')).toBe(
      '/zh-hans/analysis/three-kingdoms-banqi',
    );
    window.history.replaceState(null, '', '/zh-hant/analysis/dark-chess');
    expect(href(buildVariantPicker('dark-chess'), 'jungle-flip')).toBe(
      '/zh-hant/analysis/jungle-flip',
    );
    // A retired board has no zh URL: the reader lands on its English one.
    expect(href(buildVariantPicker('fortress-xiangqi'), 'fortress-xiangqi')).toBe(
      '/analysis/fortress-xiangqi',
    );
  });

  it('lists and selects the variant being viewed', async () => {
    const root = document.createElement('div');
    document.body.append(root);
    try {
      await mountAnalysisPage(root, 'duck-xiangqi');
      expect(offeredIds(root)).toContain('duck-xiangqi');
      expect(selectedRow(root)?.dataset.variant).toBe('duck-xiangqi');
    } finally {
      root.remove();
    }
  });
});

// #1292: the picker is a button and a styled listbox of variant links.
describe('analysis variant dropdown', () => {
  function mountPicker(id: Parameters<typeof buildVariantPicker>[0] = 'xiangqi') {
    const picker = buildVariantPicker(id);
    document.body.append(picker);
    const button = picker.querySelector<HTMLButtonElement>('.analysis-variant-picker__button')!;
    const list = picker.querySelector<HTMLElement>('[role="listbox"]')!;
    const dimmer = picker.querySelector<HTMLElement>('.analysis-variant-picker__dimmer')!;
    const rows = [...picker.querySelectorAll<HTMLAnchorElement>('[role="option"]')];
    return { picker, button, list, dimmer, rows };
  }
  const key = (el: Element, k: string): KeyboardEvent => {
    const event = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true });
    el.dispatchEvent(event);
    return event;
  };

  it('names the current variant on a listbox button, closed', () => {
    const { button, list, dimmer } = mountPicker('xiangqi');
    expect(button.getAttribute('aria-haspopup')).toBe('listbox');
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(button.getAttribute('aria-controls')).toBe(list.id);
    expect(button.getAttribute('aria-label')).toBe('Analysis variant: Xiangqi');
    expect(button.querySelector('.analysis-variant-picker__caret')).not.toBeNull();
    expect(list.hidden).toBe(true);
    expect(dimmer.hidden).toBe(true);
  });

  it('rows are links to each variant board, the current one selected', () => {
    const { rows } = mountPicker('jungle');
    expect(rows.length).toBeGreaterThan(1);
    for (const row of rows) {
      expect(row.tagName).toBe('A');
      expect(row.getAttribute('href')).toBe(`/analysis/${row.dataset.variant}`);
    }
    const selected = rows.filter((row) => row.getAttribute('aria-selected') === 'true');
    expect(selected.map((row) => row.dataset.variant)).toEqual(['jungle']);
  });

  it('keeps the locale prefix on xiangqi for a Chinese reader', () => {
    window.history.replaceState(null, '', '/zh-hans/analysis/jungle');
    const { rows } = mountPicker('jungle');
    expect(rows.find((row) => row.dataset.variant === 'xiangqi')?.getAttribute('href')).toBe(
      '/zh-hans/analysis/xiangqi',
    );
  });

  it('opens on click, focuses the current row, and closes on the dimmer', () => {
    const { button, list, dimmer, rows } = mountPicker('jungle');
    button.click();
    expect(list.hidden).toBe(false);
    expect(dimmer.hidden).toBe(false);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(rows.find((row) => row.dataset.variant === 'jungle'));
    dimmer.click();
    expect(list.hidden).toBe(true);
    expect(dimmer.hidden).toBe(true);
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(button);
  });

  it('opens on ArrowDown, moves with arrows, Home and End, and Escape returns focus', () => {
    const { button, list, rows } = mountPicker('xiangqi');
    button.focus();
    expect(key(button, 'ArrowDown').defaultPrevented).toBe(true);
    expect(list.hidden).toBe(false);
    expect(document.activeElement).toBe(rows[0]);
    key(rows[0]!, 'ArrowDown');
    expect(document.activeElement).toBe(rows[1]);
    key(rows[1]!, 'ArrowUp');
    expect(document.activeElement).toBe(rows[0]);
    key(rows[0]!, 'ArrowUp');
    expect(document.activeElement).toBe(rows[0]);
    key(rows[0]!, 'End');
    expect(document.activeElement).toBe(rows.at(-1));
    key(rows.at(-1)!, 'Home');
    expect(document.activeElement).toBe(rows[0]);
    key(rows[0]!, 'Escape');
    expect(list.hidden).toBe(true);
    expect(document.activeElement).toBe(button);
  });

  it('Enter on a row goes to its board; on the current row it only closes', () => {
    const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {});
    const { button, list, rows } = mountPicker('xiangqi');
    button.click();
    key(rows[0]!, 'Enter');
    expect(assign).not.toHaveBeenCalled();
    expect(list.hidden).toBe(true);
    button.click();
    key(rows[0]!, 'ArrowDown');
    key(rows[1]!, 'Enter');
    expect(assign).toHaveBeenCalledWith(rows[1]!.href);
    assign.mockRestore();
  });

  it('Tab out of the list closes it', () => {
    const { button, list, rows } = mountPicker('xiangqi');
    button.click();
    key(rows[0]!, 'Tab');
    expect(list.hidden).toBe(true);
    expect(button.getAttribute('aria-expanded')).toBe('false');
  });

  it('the analysis and editor lists fill two columns top to bottom', () => {
    const { picker, list, rows } = mountPicker('xiangqi');
    expect(picker.classList.contains('analysis-variant-picker--columns')).toBe(true);
    expect(list.style.getPropertyValue('--picker-rows')).toBe(String(Math.ceil(rows.length / 2)));
    const editor = buildVariantPicker('xiangqi', '/editor');
    expect(editor.classList.contains('analysis-variant-picker--columns')).toBe(true);
  });

  it('ArrowRight and ArrowLeft cross columns in the two-column list', () => {
    const { button, rows } = mountPicker('xiangqi');
    const perColumn = Math.ceil(rows.length / 2);
    button.click();
    expect(document.activeElement).toBe(rows[0]);
    expect(key(rows[0]!, 'ArrowRight').defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(rows[perColumn]);
    key(rows[perColumn]!, 'ArrowRight');
    expect(document.activeElement).toBe(rows[perColumn]);
    key(rows[perColumn]!, 'ArrowLeft');
    expect(document.activeElement).toBe(rows[0]);
    key(rows[0]!, 'ArrowLeft');
    expect(document.activeElement).toBe(rows[0]);
  });

  it('ArrowRight crosses columns in the editor list too', () => {
    const editor = buildVariantPicker('xiangqi', '/editor');
    document.body.append(editor);
    const rows = [...editor.querySelectorAll<HTMLAnchorElement>('[role="option"]')];
    editor.querySelector<HTMLButtonElement>('.analysis-variant-picker__button')!.click();
    key(rows[0]!, 'ArrowRight');
    expect(document.activeElement).toBe(rows[Math.ceil(rows.length / 2)]);
  });

  it('hovering a row moves the one highlight to it', () => {
    const { button, rows } = mountPicker('xiangqi');
    button.click();
    rows[2]!.dispatchEvent(new Event('pointermove', { bubbles: true }));
    expect(document.activeElement).toBe(rows[2]);
  });
});

describe('picker column layout', () => {
  it('splits the rows over the columns, the first column the longer', () => {
    expect(pickerRowsPerColumn(13, 2)).toBe(7);
    expect(pickerRowsPerColumn(16, 2)).toBe(8);
    expect(pickerRowsPerColumn(12, 1)).toBe(12);
    expect(pickerRowsPerColumn(0, 2)).toBe(1);
  });

  it('moves to the same row of the next column, clamped into a short last column', () => {
    // 13 rows in two columns: 0-6 and 7-12.
    expect(pickerColumnMove(2, 'right', 13, 7)).toBe(9);
    expect(pickerColumnMove(6, 'right', 13, 7)).toBe(12);
    expect(pickerColumnMove(9, 'right', 13, 7)).toBe(9);
    expect(pickerColumnMove(9, 'left', 13, 7)).toBe(2);
    expect(pickerColumnMove(2, 'left', 13, 7)).toBe(2);
    expect(pickerColumnMove(-1, 'right', 13, 7)).toBe(-1);
  });
});
