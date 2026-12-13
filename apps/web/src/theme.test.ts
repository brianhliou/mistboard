import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetPieceArtWarmForTest } from './piece-art-warm.js';
import {
  boardThemes,
  buildAppearanceMenu,
  fogThemes,
  initializeThemeSettings,
  pieceSets,
  readStoredFogTheme,
  readStoredPieceSet,
  readStoredSiteTheme,
  readStoredTheme,
  setSiteThemePreference,
  siteThemeOptions,
  xiangqiAppearanceChangedEvent,
} from './theme.js';
import { VIEWER_COUNTRY_ARRIVED_EVENT } from './viewer-geo.js';

// The chess board and piece pickers are GONE (board 2026-07-31, pieces
// 2026-07-26): each family ships one, and the wood board carries the
// accessibility floor itself rather than deferring to a High contrast tile. Fog
// still HAS options but no longer offers them (hidden 2026-08-27). These lock
// that shape so tiles cannot drift back in without a deliberate edit, and so any
// stored preference resolves to a shipping value.
describe('appearance option floor', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: memoryStorage(),
    });
  });

  it('ships exactly one chess board, with no picker to choose it', () => {
    expect(boardThemes.map((theme) => theme.id)).toEqual(['standard']);
  });

  it('ships exactly one chess piece set, with no picker to choose it', () => {
    expect(pieceSets.map((set) => set.id)).toEqual(['cburnett']);
  });

  it('keeps three fog shading styles', () => {
    expect(fogThemes.map((theme) => theme.id)).toEqual(['solid', 'veil', 'invisible']);
  });

  // With one board there is no "nearest survivor" left to map onto: a player who
  // had picked High contrast or Tournament lands on the wood board like everyone
  // else. Covered explicitly because those two were shipping options, not just
  // legacy ids.
  it('resolves every retired board preference to the single board', () => {
    for (const retired of ['mono', 'blue', 'green', 'contrast', 'colorblind']) {
      window.localStorage.setItem('mistboard.boardTheme', retired);
      expect(readStoredTheme()).toBe('standard');
    }
  });

  it('maps a retired piece set and fog style to their survivors', () => {
    window.localStorage.setItem('mistboard.pieceSet', 'merida');
    expect(readStoredPieceSet()).toBe('cburnett');
    window.localStorage.setItem('mistboard.pieceSet', 'letter');
    expect(readStoredPieceSet()).toBe('cburnett');
    window.localStorage.setItem('mistboard.fogTheme', 'mistveil');
    expect(readStoredFogTheme()).toBe('veil');
    window.localStorage.setItem('mistboard.fogTheme', 'void');
    expect(readStoredFogTheme()).toBe('solid');
  });

  it('still falls back to the default for an unknown value', () => {
    window.localStorage.setItem('mistboard.boardTheme', 'not-a-theme');
    expect(readStoredTheme()).toBe('standard');
  });
});

describe('site appearance preference', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: memoryStorage(),
    });
    document.documentElement.removeAttribute('data-site-theme');
    document.documentElement.removeAttribute('data-effective-theme');
    document.documentElement.removeAttribute('data-xiangqi-board-layout');
    document.documentElement.removeAttribute('style');
    document.head.innerHTML = '<meta name="theme-color" content="#1f2521">';
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('defaults to system mode', () => {
    expect(readStoredSiteTheme()).toBe('system');
    expect(siteThemeOptions.map((option) => option.id)).toEqual(['system', 'light', 'dark']);
  });

  it('stores explicit dark mode and applies it to the root', () => {
    setSiteThemePreference('dark');

    expect(window.localStorage.getItem('mistboard.siteTheme')).toBe('dark');
    expect(document.documentElement.dataset.siteTheme).toBe('dark');
    expect(document.documentElement.dataset.effectiveTheme).toBe('dark');
    expect(document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.content).toBe(
      '#121615',
    );
  });

  it('normalizes invalid stored values back to system', () => {
    window.localStorage.setItem('mistboard.siteTheme', 'sepia');

    expect(readStoredSiteTheme()).toBe('system');
  });

  it('resolves system mode from prefers-color-scheme', () => {
    stubPrefersDark(true);

    setSiteThemePreference('system');

    expect(document.documentElement.dataset.siteTheme).toBe('system');
    expect(document.documentElement.dataset.effectiveTheme).toBe('dark');
  });

  // The fog picker is hidden, so a choice made while it was visible must not keep
  // shading one player's boards differently from everyone else's. Storage is left
  // alone on purpose: this asserts the value is IGNORED, not deleted.
  it('ignores a stored fog style while the picker is hidden', () => {
    window.localStorage.setItem('mistboard.fogTheme', 'invisible');

    initializeThemeSettings();

    expect(document.documentElement.dataset.fogTheme).toBe('solid');
    expect(window.localStorage.getItem('mistboard.fogTheme')).toBe('invisible');
  });

  it('exposes the stored xiangqi layout to shared CSS sizing', () => {
    window.localStorage.setItem('mistboard.xiangqiBoardLayout', 'cell');
    window.localStorage.setItem('mistboard.xiangqiBoardLayoutVersion', '1');

    initializeThemeSettings();

    expect(document.documentElement.dataset.xiangqiBoardLayout).toBe('cell');
  });
});

function stubPrefersDark(matches: boolean): void {
  vi.stubGlobal(
    'matchMedia',
    (query: string) =>
      ({
        matches,
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }) satisfies MediaQueryList,
  );
}

function memoryStorage(): Storage {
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

describe('appearance family gating', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'localStorage', { configurable: true, value: memoryStorage() });
    document.body.innerHTML = '<nav class="site-nav"><div class="site-nav-utilities"></div></nav>';
    document.documentElement.removeAttribute('data-board-family');
    window.history.replaceState(null, '', '/');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
    window.history.replaceState(null, '', '/');
  });

  it('puts signed-out language choices inside the gear menu', async () => {
    window.history.replaceState(null, '', '/zh-hant/rules/banqi');

    await rebuildThemePanel();

    expect(document.querySelector('.site-nav-language')).toBeNull();
    expect(
      document.querySelector<HTMLElement>(
        '[data-theme-control] [data-appearance-target="language"]',
      )?.textContent,
    ).toBe('語言');
    expect(
      [...document.querySelectorAll<HTMLElement>('.appearance-language-option')].map(
        (option) => option.textContent,
      ),
    ).toEqual(['English', '简体中文', '繁體中文']);
    expect(
      document
        .querySelector<HTMLElement>('.appearance-language-option.selected')
        ?.getAttribute('data-locale'),
    ).toBe('zh-Hant');
  });

  it('marks the language row with a glyph, and only that row', async () => {
    await rebuildThemePanel();

    const rows = [...document.querySelectorAll<HTMLElement>('[data-appearance-target]')];
    const withIcon = rows
      .filter((row) => row.querySelector('.appearance-menu-row-icon'))
      .map((row) => row.dataset.appearanceTarget);

    expect(rows.length).toBeGreaterThan(1);
    expect(withIcon).toEqual(['language']);
  });

  it('renders signed-out sound, appearance, and connection controls in the gear menu', async () => {
    await rebuildThemePanel();

    expect(document.querySelector('[data-theme-control] .account-nav-status')).not.toBeNull();

    document.querySelector<HTMLButtonElement>('[data-appearance-target="sound"]')?.click();
    expect(
      document.querySelector<HTMLElement>('[data-theme-control]')?.dataset.themeControlView,
    ).toBe('submenu');
    expect(
      [...document.querySelectorAll<HTMLButtonElement>('button[data-sound-option]')].map(
        (option) => option.textContent,
      ),
    ).toEqual(['Wood', 'Mist', 'Piano', 'SFX', 'Futuristic', 'NES', 'Silent']);
    expect(
      document
        .querySelector<HTMLButtonElement>('button[data-sound-option="wood"]')
        ?.getAttribute('aria-checked'),
    ).toBe('true');

    document.querySelector<HTMLButtonElement>('button[data-sound-option="silent"]')?.click();
    expect(window.localStorage.getItem('mistboard.soundMuted')).toBe('true');
    expect(
      document
        .querySelector<HTMLButtonElement>('button[data-sound-option="silent"]')
        ?.getAttribute('aria-checked'),
    ).toBe('true');

    document.querySelector<HTMLButtonElement>('button[data-sound-option="mist"]')?.click();
    expect(window.localStorage.getItem('mistboard.soundMuted')).toBe('false');
    expect(window.localStorage.getItem('mistboard.soundSet')).toBe('mist');

    document.querySelector<HTMLButtonElement>('.appearance-submenu-back')?.click();
    expect(
      document.querySelector<HTMLElement>('[data-theme-control]')?.dataset.themeControlView,
    ).toBe('root');
    document.querySelector<HTMLButtonElement>('[data-appearance-target="theme"]')?.click();
    expect(
      [...document.querySelectorAll<HTMLButtonElement>('button[data-site-theme-option]')].map(
        (option) => option.textContent,
      ),
    ).toEqual(['Device theme', 'Light', 'Dark']);
  });

  it('surfaces current xiangqi and chess settings', async () => {
    vi.stubEnv('DEV', false);
    vi.stubEnv('VITE_DARK_XIANGQI_ENABLED', 'false');

    await rebuildThemePanel();

    // Chess ships one board and one piece set, so both chess pickers are gone —
    // and with nothing left to scope, so is the Game selector.
    expect(document.querySelector('[data-board-family-select]')).toBeNull();
    expect(document.querySelector('[data-theme-tile="board"]')).toBeNull();
    expect(document.querySelector('[data-theme-tile="piece"]')).toBeNull();
    // Fog is hidden for now too, so the panel is xiangqi-only below the shared
    // Sound/Appearance rows.
    expect(document.querySelector('[data-theme-tile="fog"]')).toBeNull();
    expect(document.querySelector('[data-appearance-target="fog"]')).toBeNull();
    expect(document.querySelector('[data-theme-tile="xqlayout"]')).toBeNull();
    expect(document.querySelector('[data-theme-tile="xqboard"]')).not.toBeNull();
    expect(document.querySelector('[data-theme-tile="xqpiece"]')).not.toBeNull();
    expect(
      [...document.querySelectorAll<HTMLButtonElement>('[data-theme-tile="xqboard"]')].map((tile) =>
        tile.getAttribute('aria-label'),
      ),
    ).toEqual(['Lined', 'Square grid']);

    document
      .querySelector<HTMLButtonElement>('[data-theme-tile="xqboard"][data-id="cell"]')
      ?.click();
    expect(window.localStorage.getItem('mistboard.xiangqiBoardLayout')).toBe('cell');
    expect(document.documentElement.dataset.xiangqiBoardLayout).toBe('cell');

    document
      .querySelector<HTMLButtonElement>('[data-theme-tile="xqboard"][data-id="lined"]')
      ?.click();
    expect(window.localStorage.getItem('mistboard.xiangqiBoardLayout')).toBe('intersection');
    expect(document.documentElement.dataset.xiangqiBoardLayout).toBe('intersection');
  });

  // Jungle was a third board tile until 2026-10-08 (Brian: "really just a reskin
  // of the second one"). It is now the square grid's last colour swatch.
  it('offers Jungle as a square-grid colour that turns on the Jungle theme', async () => {
    await rebuildThemePanel();
    const tile = (id: string) =>
      document.querySelector<HTMLButtonElement>(`[data-theme-tile="xqboard"][data-id="${id}"]`);
    const swatch = (id: string) =>
      document.querySelector<HTMLButtonElement>(`[data-xq-board-color="${id}"]`);
    expect(tile('jungle')).toBeNull();
    expect(swatch('jungle')?.getAttribute('aria-label')).toBe('Jungle');

    tile('cell')?.click();
    swatch('jungle')?.click();
    expect(document.documentElement.dataset.xiangqiBoardTheme).toBe('jungle');
    expect(document.documentElement.dataset.xiangqiBoardColor).toBeUndefined();
    expect(window.localStorage.getItem('mistboard.xiangqiBoardColor')).toBe('jungle');
    expect(swatch('jungle')?.getAttribute('aria-checked')).toBe('true');
    expect(tile('cell')?.getAttribute('aria-checked')).toBe('true');

    // Another colour leaves Jungle and stays on the square grid.
    swatch('oak')?.click();
    expect(document.documentElement.dataset.xiangqiBoardTheme).toBe('international');
    expect(document.documentElement.dataset.xiangqiBoardColor).toBe('oak');
    expect(document.documentElement.dataset.xiangqiBoardLayout).toBe('cell');

    // Lined while Jungle is the colour falls back to the default colour.
    swatch('jungle')?.click();
    tile('lined')?.click();
    expect(document.documentElement.dataset.xiangqiBoardTheme).toBe('international');
    expect(window.localStorage.getItem('mistboard.xiangqiBoardColor')).toBe('international');
    expect(swatch('international')?.getAttribute('aria-checked')).toBe('true');
    expect(swatch('jungle')?.getAttribute('aria-checked')).toBe('false');
  });

  // Brian's 2026-10-08 review: on a ?xqRiver= preview link the board followed a
  // click but the selected option stayed on the previewed one, because the
  // preview outranked the stored pick. A pick now ends the preview.
  it('moves the river-text selection to each option clicked, even on a preview link', async () => {
    window.history.replaceState(null, '', '/?xqRiver=brand&xqBoardColor=slate');
    await rebuildThemePanel();
    const options = [...document.querySelectorAll<HTMLButtonElement>('[data-xq-river-text]')];
    const selected = () =>
      options
        .filter((option) => option.getAttribute('aria-checked') === 'true')
        .map((option) => option.dataset.xqRiverText);
    expect(selected()).toEqual(['brand']);

    for (const id of ['classic', 'off', 'brand', 'classic']) {
      options.find((option) => option.dataset.xqRiverText === id)?.click();
      expect(selected()).toEqual([id]);
      expect(
        options
          .filter((option) => option.classList.contains('selected'))
          .map((o) => o.dataset.xqRiverText),
      ).toEqual([id]);
      expect(document.documentElement.dataset.xiangqiRiverText).toBe(id);
    }
    expect(new URLSearchParams(window.location.search).has('xqRiver')).toBe(false);
    // The other preview is untouched until its own row is used.
    expect(new URLSearchParams(window.location.search).get('xqBoardColor')).toBe('slate');
    document.querySelector<HTMLButtonElement>('[data-xq-board-color="paper"]')?.click();
    expect(
      document.querySelector('[data-xq-board-color="paper"]')?.getAttribute('aria-checked'),
    ).toBe('true');
    expect(window.location.search).toBe('');
  });

  it('surfaces the xiangqi pickers, with no Game toggle, without xiangqi env flags', async () => {
    await rebuildThemePanel();

    expect(document.querySelector('[data-board-family-select]')).toBeNull();
    expect(document.querySelector('[data-theme-tile="xqlayout"]')).toBeNull();
    expect(document.querySelector('[data-theme-tile="xqboard"]')).not.toBeNull();
    expect(document.querySelector('[data-theme-tile="xqpiece"]')).not.toBeNull();
  });

  // Board colour and river text are their own rows (2026-10-08): a fixed swatch
  // row with no free colour picker, and a three-way river caption switch.
  // Green and Pine (2026-11-24) are drawn boards, so they sit on a row of their
  // own under the flat colours, one radio group across both rows.
  it('offers board colour as seven swatches plus Jungle, then Green and Pine, and river text as its own switch', async () => {
    await rebuildThemePanel();
    document.querySelector<HTMLButtonElement>('[data-appearance-target="board"]')?.click();
    const submenu = document.querySelector<HTMLElement>('.appearance-submenu[data-key="board"]');

    expect(submenu?.querySelector('input[type="color"]')).toBeNull();
    expect(
      [...(submenu?.querySelectorAll<HTMLButtonElement>('[data-xq-board-color]') ?? [])].map(
        (swatch) => swatch.dataset.xqBoardColor,
      ),
    ).toEqual([
      'international',
      'traditional',
      'paper',
      'birch',
      'oak',
      'grey',
      'slate',
      'jungle',
      'green',
      'pine',
    ]);
    const group = submenu?.querySelector<HTMLElement>('.xq-board-color-group');
    expect(group?.getAttribute('role')).toBe('radiogroup');
    // One grid holds every swatch, so the rows line up (no short second row).
    expect(group?.querySelectorAll('.xq-board-color-row')).toHaveLength(1);
    expect(group?.querySelectorAll('.xq-board-color-row > [data-xq-board-color]')).toHaveLength(10);
    submenu?.querySelector<HTMLButtonElement>('[data-xq-board-color="pine"]')?.click();
    expect(document.documentElement.dataset.xiangqiBoardColor).toBe('pine');
    expect(window.localStorage.getItem('mistboard.xiangqiBoardColor')).toBe('pine');

    submenu?.querySelector<HTMLButtonElement>('[data-xq-river-text="brand"]')?.click();
    expect(document.documentElement.dataset.xiangqiRiverText).toBe('brand');
    expect(window.localStorage.getItem('mistboard.xiangqiRiverText')).toBe('brand');

    submenu?.querySelector<HTMLButtonElement>('[data-xq-board-color="slate"]')?.click();
    expect(document.documentElement.dataset.xiangqiBoardColor).toBe('slate');
    expect(window.localStorage.getItem('mistboard.xiangqiBoardColor')).toBe('slate');
  });

  // Board and Pieces both drop straight into the xiangqi tiles now. This is the
  // empty-panel guard: while a Game selector was still in the panel, choosing
  // 'chess' gated away the only remaining field and left the sub-panel blank.
  it('opens Board and Pieces straight onto xiangqi tiles, never an empty panel', async () => {
    await rebuildThemePanel();

    for (const [key, tile] of [
      ['board', 'xqboard'],
      ['pieces', 'xqpiece'],
    ]) {
      document.querySelector<HTMLButtonElement>(`[data-appearance-target="${key}"]`)?.click();
      const submenu = document.querySelector<HTMLElement>(`.appearance-submenu[data-key="${key}"]`);

      expect(submenu?.querySelector('[data-board-family-select]')).toBeNull();
      expect(submenu?.querySelector(`[data-theme-tile="${tile}"]`)).not.toBeNull();
      // Nothing inside is family-gated, so no CSS rule can empty the panel.
      expect(submenu?.querySelector('[data-appearance-family]')).toBeNull();

      submenu?.querySelector<HTMLButtonElement>('.appearance-submenu-back')?.click();
    }
  });

  // One heading per family with a choice of set, the current game's family
  // first, and no family dropdown (2026-12-03).
  it('groups the Pieces panel by family, the current family first', async () => {
    const families = () =>
      [
        ...document.querySelectorAll<HTMLElement>(
          '[data-theme-control] .appearance-submenu[data-key="pieces"] [data-piece-family]',
        ),
      ].map((section) => section.dataset.pieceFamily);
    const open = () =>
      document
        .querySelector<HTMLButtonElement>('[data-theme-control] [data-appearance-target="pieces"]')
        ?.click();

    window.history.replaceState(null, '', '/xiangqi/game/abc');
    await rebuildThemePanel();
    open();
    expect(families()).toEqual(['xiangqi', 'jungle']);
    expect(document.querySelector('[data-theme-control] select')).toBeNull();
    const headings = [
      ...document.querySelectorAll<HTMLElement>('[data-theme-control] .piece-family-heading'),
    ].map((h) => h.textContent);
    expect(headings).toEqual(['Xiangqi', 'Jungle']);

    // Even on Jungle routes, Xiangqi stays above Jungle in the Pieces menu.
    window.history.replaceState(null, '', '/jungle-flip/game/abc');
    document
      .querySelector<HTMLButtonElement>('[data-theme-control] .appearance-submenu-back')
      ?.click();
    open();
    expect(families()).toEqual(['xiangqi', 'jungle']);

    // Picking Character stores the Jungle set only.
    window.localStorage.setItem('mistboard.xiangqiPieceSet', 'wood');
    document
      .querySelector<HTMLButtonElement>(
        '[data-theme-control] [data-theme-tile="junglepiece"][data-id="character"]',
      )
      ?.click();
    expect(window.localStorage.getItem('mistboard.junglePieceSet')).toBe('character');
    expect(window.localStorage.getItem('mistboard.xiangqiPieceSet')).toBe('wood');
    expect(
      document
        .querySelector<HTMLElement>(
          '[data-theme-control] [data-theme-tile="junglepiece"][data-id="character"]',
        )
        ?.getAttribute('aria-checked'),
    ).toBe('true');

    // Jungle rank numbers toggle sits in the Jungle section, defaults on, and
    // repaints the Jungle tile previews live.
    const rankOn = () =>
      document.querySelector<HTMLButtonElement>(
        '[data-theme-control] [data-piece-family="jungle"] [data-jungle-rank-numbers="on"]',
      );
    const rankOff = () =>
      document.querySelector<HTMLButtonElement>(
        '[data-theme-control] [data-piece-family="jungle"] [data-jungle-rank-numbers="off"]',
      );
    const previewRankCount = () =>
      document.querySelectorAll(
        '[data-theme-control] .theme-tile-preview-junglepiece [data-jungle-rank]',
      ).length;

    expect(rankOn()?.getAttribute('aria-checked')).toBe('true');
    expect(rankOff()?.getAttribute('aria-checked')).toBe('false');
    expect(previewRankCount()).toBe(2);

    let appearanceEvents = 0;
    const onAppearance = () => {
      appearanceEvents += 1;
    };
    window.addEventListener('mistboard:xiangqi-appearance-changed', onAppearance);
    try {
      rankOff()?.click();
      expect(window.localStorage.getItem('mistboard.jungleRankNumbers')).toBe('off');
      expect(document.documentElement.dataset.jungleRankNumbers).toBe('off');
      expect(rankOn()?.getAttribute('aria-checked')).toBe('false');
      expect(rankOff()?.getAttribute('aria-checked')).toBe('true');
      expect(previewRankCount()).toBe(0);
      expect(appearanceEvents).toBe(1);

      rankOn()?.click();
      expect(window.localStorage.getItem('mistboard.jungleRankNumbers')).toBeNull();
      expect(document.documentElement.dataset.jungleRankNumbers).toBe('on');
      expect(rankOn()?.getAttribute('aria-checked')).toBe('true');
      expect(rankOff()?.getAttribute('aria-checked')).toBe('false');
      expect(previewRankCount()).toBe(2);
      expect(appearanceEvents).toBe(2);

      // Cross-tab storage sync updates controls and previews.
      window.localStorage.setItem('mistboard.jungleRankNumbers', 'off');
      window.dispatchEvent(
        new StorageEvent('storage', { key: 'mistboard.jungleRankNumbers', newValue: 'off' }),
      );
      expect(document.documentElement.dataset.jungleRankNumbers).toBe('off');
      expect(rankOff()?.getAttribute('aria-checked')).toBe('true');
      expect(previewRankCount()).toBe(0);
    } finally {
      window.removeEventListener('mistboard:xiangqi-appearance-changed', onAppearance);
    }
  });

  // A set the browser has not loaded used to swap in at once, so every board
  // showed blank pieces until each file arrived (about 1.4 s for the Dobutsu set
  // on Fast 4G). The pick now marks its tile at once and keeps the old pieces on
  // the board until the new set's files have decoded; a later pick wins.
  it('keeps the old piece set on the board until the picked set has decoded', async () => {
    resetPieceArtWarmForTest();
    const pending = new Map<string, () => void>();
    vi.stubGlobal(
      'Image',
      class {
        decoding = '';
        src = '';
        decode(): Promise<void> {
          return new Promise((resolve) => pending.set(this.src, resolve));
        }
      },
    );
    let appearanceEvents = 0;
    const onAppearance = () => {
      appearanceEvents += 1;
    };
    window.addEventListener('mistboard:xiangqi-appearance-changed', onAppearance);
    try {
      await rebuildThemePanel();
      const tile = (id: string) =>
        document.querySelector<HTMLButtonElement>(
          `[data-theme-control] [data-theme-tile="xqpiece"][data-id="${id}"]`,
        );
      const before = document.documentElement.dataset.xiangqiPieceSet;
      expect(before).not.toBe('wood');

      tile('animal-dobutsu')?.click();
      tile('wood')?.click();
      // The picked tile and the stored choice move at once; the boards do not.
      expect(tile('wood')?.getAttribute('aria-checked')).toBe('true');
      expect(tile('animal-dobutsu')?.getAttribute('aria-checked')).toBe('false');
      expect(window.localStorage.getItem('mistboard.xiangqiPieceSet')).toBe('wood');
      expect(document.documentElement.dataset.xiangqiPieceSet).toBe(before);
      expect(appearanceEvents).toBe(0);
      expect([...pending.keys()].some((href) => href.includes('/piece-sets/xiangqi/wood/'))).toBe(
        true,
      );

      for (const resolve of pending.values()) resolve();
      await vi.waitFor(() => {
        expect(document.documentElement.dataset.xiangqiPieceSet).toBe('wood');
      });
      // The superseded Dobutsu pick never lands on the board.
      expect(appearanceEvents).toBe(1);
    } finally {
      window.removeEventListener('mistboard:xiangqi-appearance-changed', onAppearance);
      resetPieceArtWarmForTest();
    }
  });

  it('offers board coordinates in the gear, off by default, for a guest too', async () => {
    // They were only on the account page, so a signed-out reader could not
    // turn them on at all (2026-10-17).
    await rebuildThemePanel();
    const toggle = document.querySelector<HTMLInputElement>(
      '[data-theme-control] .appearance-submenu[data-key="board"] [data-board-coordinates-toggle]',
    );
    expect(toggle?.checked).toBe(false);
    toggle?.click();
    expect(document.documentElement.dataset.boardCoordinates).toBe('on');
    expect(
      JSON.parse(localStorage.getItem('mistboard.displayPreferences.v1') ?? '{}').boardCoordinates,
    ).toBe(true);
  });

  // The Board panel's checkbox rows get their side padding from one rule in
  // theme.css that names each row's class; a row left out of it sat flush with
  // the panel edge (touch confirmation, until 2026-11-11).
  it('pads every Board panel checkbox row like the others', async () => {
    await rebuildThemePanel();
    const css = readFileSync(resolve(__dirname, 'theme.css'), 'utf8');
    const padded = [
      ...css.matchAll(/\.appearance-submenu\[data-key="board"\] \.([\w-]+)[,\s{]/g),
    ].map((match) => match[1]);
    const rows = [
      ...document.querySelectorAll<HTMLLabelElement>(
        '[data-theme-control] .appearance-submenu[data-key="board"] label.theme-control-check-field',
      ),
    ];
    expect(rows.length).toBeGreaterThanOrEqual(2);
    const unpadded = rows
      .filter((row) => ![...row.classList].some((name) => padded.includes(name)))
      .map((row) => row.textContent);
    expect(unpadded).toEqual([]);
  });

  it('offers touch move confirmation to guests and stores the disabled preference', async () => {
    await rebuildThemePanel();
    const toggle = document.querySelector<HTMLInputElement>(
      '[data-theme-control] .appearance-submenu[data-key="board"] [data-confirm-moves-on-touch-toggle]',
    );
    expect(toggle).not.toBeNull();
    expect(toggle?.checked).toBe(true);
    expect(toggle?.closest('label')?.textContent).toBe('Confirm touch moves');
    toggle!.click();
    expect(
      JSON.parse(localStorage.getItem('mistboard.displayPreferences.v1') ?? '{}')
        .confirmMovesOnTouch,
    ).toBe(false);
    await rebuildThemePanel();
    expect(
      document.querySelector<HTMLInputElement>('[data-confirm-moves-on-touch-toggle]')?.checked,
    ).toBe(false);
  });

  it('has no Flip row: the reveal turn follows the 3D look', async () => {
    // Brian, 2026-10-29: the flip is "tied to 3d".
    await rebuildThemePanel();
    const pieces = '[data-theme-control] .appearance-submenu[data-key="pieces"]';
    expect(document.querySelector(`${pieces} [data-piece-segment="flip"]`)).toBeNull();
    expect(document.querySelector(`${pieces} [data-piece-segment="speed"]`)).not.toBeNull();
  });
  it('shows Edge only with 3D pieces', async () => {
    await rebuildThemePanel();
    const pieces = '[data-theme-control] .appearance-submenu[data-key="pieces"]';
    const row = (segment: string) =>
      document.querySelector<HTMLElement>(`${pieces} [data-piece-segment-field="${segment}"]`);
    const click = (segment: string, value: string) =>
      document
        .querySelector<HTMLButtonElement>(
          `${pieces} [data-piece-segment="${segment}"][data-value="${value}"]`,
        )
        ?.click();

    expect(row('edge')?.hidden).toBe(true);
    click('look', '3d');
    expect(row('edge')?.hidden).toBe(false);
    click('look', 'flat');
    expect(row('edge')?.hidden).toBe(true);
  });

  it('lets a guest set the animation speed without an account save', async () => {
    // The speed was on the account page only, out of a guest's reach (Brian,
    // 2026-10-29).
    const fetchSpy = vi.fn(() => Promise.resolve(new Response('{}')));
    vi.stubGlobal('fetch', fetchSpy);
    try {
      await rebuildThemePanel();
      document
        .querySelector<HTMLButtonElement>(
          '[data-theme-control] .appearance-submenu[data-key="pieces"] [data-piece-segment="speed"][data-value="fast"]',
        )
        ?.click();
      expect(
        JSON.parse(localStorage.getItem('mistboard.displayPreferences.v1') ?? '{}').pieceAnimation,
      ).toBe('fast');
      expect(fetchSpy).not.toHaveBeenCalledWith(
        '/api/account/display-preferences',
        expect.anything(),
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('swaps the real appearance menu into the buildAppearanceMenu facade placeholder', async () => {
    // account-nav embeds the menu synchronously; the facade returns an empty
    // .appearance-menu holder and replaces it once the lazy settings chunk
    // lands, so the embed contract stays synchronous without the panel code
    // riding in the entry chunk.
    const host = document.createElement('div');
    document.body.append(host);
    const holder = buildAppearanceMenu();
    host.append(holder);

    expect(holder.classList.contains('appearance-menu')).toBe(true);
    expect(holder.querySelector('[data-appearance-target]')).toBeNull();

    await vi.waitFor(() => {
      if (!host.querySelector('[data-appearance-target="sound"]')) {
        throw new Error('appearance menu not swapped in yet');
      }
    });
    // The placeholder was replaced, not nested: still exactly one menu element.
    expect(host.querySelectorAll('.appearance-menu')).toHaveLength(1);
  });
});

// A first visit to an edge-cached home (#1336) gets its country cookie after
// the app booted; the inferred board defaults must follow it without a reload.
describe('country arriving after boot', () => {
  afterEach(() => {
    document.cookie = 'mb_cc=; Max-Age=0; Path=/';
  });

  it('re-reads the inferred xiangqi defaults and tells the boards', () => {
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: memoryStorage(),
    });
    initializeThemeSettings();
    expect(document.documentElement.dataset.xiangqiPieceSet).toBe('international');

    document.cookie = 'mb_cc=CN; Path=/';
    expect(document.documentElement.dataset.xiangqiPieceSet).toBe('international');
    let told = 0;
    const listen = () => {
      told += 1;
    };
    window.addEventListener(xiangqiAppearanceChangedEvent, listen);
    window.dispatchEvent(new Event(VIEWER_COUNTRY_ARRIVED_EVENT));
    window.removeEventListener(xiangqiAppearanceChangedEvent, listen);

    expect(document.documentElement.dataset.xiangqiPieceSet).toBe('traditional');
    expect(told).toBeGreaterThan(0);
    expect(window.localStorage.getItem('mistboard.xiangqiPieceSet')).toBeNull();
  });
});

// Drop any panel the persistent nav observer mounted before the flag stub, then
// rebuild from scratch so the panel reflects the env stubbed in this test. The
// panel body lives in the lazily loaded theme-settings-panel chunk and is built
// on first gear open, so exercise that real path: click the trigger and wait
// for the menu rows to land.
async function rebuildThemePanel(): Promise<void> {
  for (const control of document.querySelectorAll('[data-theme-control]')) control.remove();
  initializeThemeSettings();
  document.querySelector<HTMLButtonElement>('.theme-control-trigger')?.click();
  await vi.waitFor(() => {
    if (!document.querySelector('[data-theme-control] [data-appearance-target]')) {
      throw new Error('settings panel not populated yet');
    }
  });
}
