import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setCreateGameOpener } from './create-game-nav.js';
import {
  PIECE_SET_FIRST_PAINT_STYLE_ID,
  PIECE_SET_PENDING_ATTRIBUTE,
} from './piece-set-first-paint.js';
import { setResolvedAdmin } from './signed-in-state.js';
import {
  buildHomeFooter,
  buildNav,
  closeQuickPicker,
  closeSiteMenu,
  fitNavBrand,
  isQuickPickerOpen,
  isSiteMenuOpen,
  navPhoneMediaQuery,
  navTabletMediaQuery,
  openSiteMenu,
  placeNavAccount,
  registerMenuLocaleSelectHandler,
  syncAdminNavMenus,
  syncNavQuickPieces,
} from './site-shell.js';
import { buildStaticPageLayout } from './static-page-shell.js';
import {
  readStoredXiangqiPieceSet,
  setSiteThemePreference,
  setXiangqiPieceSetPreference,
} from './theme.js';
import { TRANSLATE_ICON_PATH } from './translate-icon.js';
import { xiangqiPieceTilePreview } from './xiangqi-piece-sets.js';

type Viewport = 'desktop' | 'tablet' | 'phone';
const PUZZLE_NAV_CASES = [
  ['/puzzles', '/puzzles'],
  ['/puzzles?theme=matein1', '/puzzles'],
  ['/puzzles?mode=unknown', '/puzzles'],
  ['/puzzles?mode=streak', '/puzzles?mode=streak'],
  ['/puzzles?mode=storm', '/puzzles?mode=storm'],
  ['/puzzles?mode=storm&review=some-puzzle', '/puzzles?mode=storm'],
  ['/puzzles?review=some-puzzle&mode=storm', '/puzzles?mode=storm'],
] as const;
const STORM_LABELS = [
  ['en', 'Puzzle Storm'],
  ['zh-Hans', '限时解题'],
  ['zh-Hant', '限時解題'],
] as const;
const originalMatchMedia = window.matchMedia;
function stubViewport(viewport: Viewport): void {
  window.matchMedia = ((query: string) =>
    ({
      matches:
        (query === navTabletMediaQuery && viewport === 'tablet') ||
        (query === navPhoneMediaQuery && viewport === 'phone'),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
    }) as unknown as MediaQueryList) as typeof window.matchMedia;
}

describe('site shell nav', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    window.history.replaceState(null, '', '/');
  });

  it.each(PUZZLE_NAV_CASES)('marks only the puzzle destination current on %s', (path, href) => {
    window.history.replaceState(null, '', path);
    const nav = buildNav();
    document.body.append(nav);
    const current = [...nav.querySelectorAll<HTMLAnchorElement>('[aria-current="page"]')];
    expect(current.map((a) => a.getAttribute('href'))).toEqual([href]);
    expect(
      nav.querySelector('.site-nav-menu-toggle[href="/puzzles"]')?.classList.contains('active'),
    ).toBe(true);
  });

  it.each(STORM_LABELS)('exposes Puzzle Storm in the desktop menu in %s', (locale, label) => {
    const nav = buildNav(locale);
    expect(
      nav.querySelector('.site-nav-menu-panel a[href="/puzzles?mode=storm"]')?.textContent,
    ).toBe(label);
  });

  it.each(['/puzzles/themes', '/puzzles/dashboard'])(
    'marks only the destination current on %s',
    (path) => {
      window.history.replaceState(null, '', path);
      const nav = buildNav();
      document.body.append(nav);
      const current = [...nav.querySelectorAll<HTMLAnchorElement>('[aria-current="page"]')];
      expect(current.map((a) => a.getAttribute('href'))).toEqual([path]);
      expect(
        nav.querySelector('.site-nav-menu-toggle[href="/puzzles"]')?.classList.contains('active'),
      ).toBe(true);
    },
  );

  it('links to Puzzles from the primary nav and marks puzzle detail routes active', () => {
    window.history.replaceState(null, '', '/puzzles/xq-mined-hxq_4a41e15e9d8a17414cf249ee-41');

    const nav = buildNav();
    document.body.append(nav);

    const primaryLabels = [
      ...nav.querySelectorAll<HTMLElement>(
        '.site-nav-links > .site-nav-link:not([data-admin-only]), .site-nav-links > .site-nav-menu:not([data-admin-only]) > .site-nav-menu-toggle',
      ),
    ].map((link) => link.textContent);
    expect(primaryLabels).toEqual([
      'Play',
      'Puzzles',
      'Learn',
      'Watch',
      'Community',
      'Tools',
      'Support',
    ]);
    expect(
      [
        ...nav.querySelectorAll(
          '.site-nav-links > .site-nav-menu > .site-nav-menu-toggle, .site-nav-links > .site-nav-link-donate',
        ),
      ].map((link) => link.getAttribute('href')),
    ).toEqual(['/', '/puzzles', '/rules', '/watch', '/player', '/analysis/xiangqi', '/patron']);
    const donate = nav.querySelector<HTMLAnchorElement>('.site-nav-link-donate');
    expect(donate?.getAttribute('href')).toBe('/patron');
    expect(donate?.querySelector('.site-nav-donate-icon')?.getAttribute('aria-hidden')).toBe(
      'true',
    );

    // No admin hint in a fresh test DOM, so the admin menu is not in the DOM at
    // all: a hidden menu still put its labels in the prerendered HTML.
    expect(nav.querySelector('[data-admin-only]')).toBeNull();

    // Puzzles is a split menu (lichess parity): the title goes to the trainer,
    // the panel repeats it and adds the puzzle destinations.
    const puzzleToggle = nav.querySelector<HTMLAnchorElement>(
      '.site-nav-menu-toggle[href="/puzzles"]',
    );
    expect(puzzleToggle?.textContent).toBe('Puzzles');
    expect(puzzleToggle?.classList.contains('active')).toBe(true);
    const puzzlePanel = puzzleToggle?.parentElement?.querySelector('.site-nav-menu-panel');
    expect(
      [...(puzzlePanel?.querySelectorAll<HTMLAnchorElement>('a') ?? [])].map((a) => [
        a.getAttribute('href'),
        a.textContent,
      ]),
    ).toEqual([
      ['/puzzles', 'Puzzles'],
      ['/puzzles/themes', 'Puzzle Themes'],
      ['/puzzles?mode=streak', 'Puzzle Streak'],
      ['/puzzles?mode=storm', 'Puzzle Storm'],
      ['/puzzles/dashboard', 'Puzzle Dashboard'],
    ]);
    const puzzleLink = puzzlePanel?.querySelector<HTMLAnchorElement>('a[href="/puzzles"]');
    expect(puzzleLink?.classList.contains('active')).toBe(true);
    expect(puzzleLink?.getAttribute('aria-current')).toBe('page');
    // Identify the Learn toggle by its href, not by being the first toggle in
    // the DOM: Play became a dropdown too, and a positional selector silently
    // starts asserting against a different menu.
    expect(
      nav.querySelector<HTMLAnchorElement>('.site-nav-menu-toggle[href="/rules"]')?.textContent,
    ).toBe('Learn');
    // Play is a split menu now: the title navigates to the lobby, the panel
    // carries Correspondence, shown to everyone (signed out lands on its explainer).
    const playMenu = [...nav.querySelectorAll<HTMLElement>('.site-nav-menu')].find(
      (menu) => menu.querySelector('.site-nav-menu-toggle')?.textContent === 'Play',
    );
    const correspondence = playMenu?.querySelector<HTMLAnchorElement>('a[href="/correspondence"]');
    expect(correspondence?.textContent).toBe('Correspondence');
    expect(correspondence?.hidden).toBe(false);
    expect(nav.querySelector<HTMLAnchorElement>('a[href="/forum"]')?.textContent).toBe('Forum');
    // Community dropdown: Leaderboard, Pro players, Bots, Friends, Forum.
    // The title also links to /player, so scope item lookups to the panel.
    const communityMenu = [...nav.querySelectorAll<HTMLElement>('.site-nav-menu')].find(
      (menu) => menu.querySelector('.site-nav-menu-toggle')?.textContent === 'Community',
    );
    const communityPanel = communityMenu?.querySelector<HTMLElement>('.site-nav-menu-panel');
    // Friends is signed-in only, so it renders hidden here but stays in the DOM.
    expect(
      [...(communityPanel?.querySelectorAll<HTMLAnchorElement>('a') ?? [])].map((link) => [
        link.getAttribute('href'),
        link.textContent,
      ]),
    ).toEqual([
      ['/player', 'Leaderboard'],
      ['/players', 'Pro players'],
      ['/bots', 'Bots'],
      ['/following', 'Friends'],
      ['/forum', 'Forum'],
    ]);
    // The Discord invite was pulled from this dropdown on 2026-08-28. It is
    // still in the footer, so the assertion moves rather than disappearing.
    expect(communityPanel?.querySelector('a[href^="https://discord.gg/"]')).toBeNull();
    // The Community title is a link to the leaderboard, not just a toggle.
    const communityToggle = [
      ...nav.querySelectorAll<HTMLElement>('.site-nav-menu > .site-nav-menu-toggle'),
    ].find((el) => el.textContent === 'Community');
    expect(communityToggle?.tagName).toBe('A');
    expect((communityToggle as HTMLAnchorElement).getAttribute('href')).toBe('/player');
    // Rating stats is unlisted (2026-11-25): reachable by URL, linked from nowhere.
    expect(nav.querySelector('a[href="/player/rating-stats"]')).toBeNull();

    // Watch is a split menu: the title links to Mistboard TV (/watch) and the
    // panel lists Broadcasts first, then Mistboard TV explicitly.
    const watchMenu = [...nav.querySelectorAll<HTMLElement>('.site-nav-menu')].find(
      (menu) => menu.querySelector('.site-nav-menu-toggle')?.textContent === 'Watch',
    );
    const watchToggle = watchMenu?.querySelector<HTMLAnchorElement>('.site-nav-menu-toggle');
    expect(watchToggle?.tagName).toBe('A');
    expect(watchToggle?.getAttribute('href')).toBe('/watch');
    const watchPanel = watchMenu?.querySelector<HTMLElement>('.site-nav-menu-panel');
    expect(watchPanel?.querySelector<HTMLAnchorElement>('a[href="/watch"]')?.textContent).toBe(
      'Mistboard TV',
    );
    expect(
      watchPanel?.querySelector<HTMLAnchorElement>('a[href="/broadcast/xiangqi"]')?.textContent,
    ).toBe('Broadcasts');
    expect(
      [...(watchPanel?.querySelectorAll<HTMLAnchorElement>('a') ?? [])].map(
        (link) => link.textContent,
      ),
    ).toEqual(['Broadcasts', 'Mistboard TV', 'Current games', 'Video library']);
    expect(watchPanel?.querySelector<HTMLAnchorElement>('a[href="/games"]')?.textContent).toBe(
      'Current games',
    );

    // Tools dropdown surfaces the analysis board, and the games database, which
    // moved here out of Watch (and to /games/search once /games became the
    // current-games page). It is reachable only by typing its URL if this entry
    // goes missing, so assert the rendered link, not just the item list.
    const toolsMenu = [...nav.querySelectorAll<HTMLElement>('.site-nav-menu')].find(
      (menu) => menu.querySelector('.site-nav-menu-toggle')?.textContent === 'Tools',
    );
    const toolsPanel = toolsMenu?.querySelector<HTMLElement>('.site-nav-menu-panel');
    expect(
      toolsPanel?.querySelector<HTMLAnchorElement>('a[href="/analysis/xiangqi"]')?.textContent,
    ).toBe('Analysis board');
    expect(
      toolsPanel?.querySelector<HTMLAnchorElement>('a[href="/games/search"]')?.textContent,
    ).toBe('Advanced search');
    expect(toolsPanel?.querySelector<HTMLAnchorElement>('a[href="/games"]')).toBeNull();

    const learnMenu = [...nav.querySelectorAll<HTMLElement>('.site-nav-menu')].find(
      (menu) => menu.querySelector('.site-nav-menu-toggle')?.textContent === 'Learn',
    );
    expect(
      [...(learnMenu?.querySelectorAll<HTMLAnchorElement>('.site-nav-menu-panel a') ?? [])].map(
        (link) => link.textContent,
      ),
    ).toEqual(['Rules', 'Xiangqi Basics', 'Practice', 'Study', 'Coaches', 'Blog']);
    expect(
      learnMenu?.querySelector<HTMLAnchorElement>('.site-nav-menu-toggle')?.getAttribute('href'),
    ).toBe('/rules');
  });

  // Each Community entry lights up on its own page and on the pages beneath it,
  // and lights the Community title with it. /player and /players share a
  // prefix, so each must light only its own entry.
  it.each([
    ['/player', '/player'],
    ['/leaderboard', '/player'],
    ['/player/rating-stats', '/player'],
    ['/players', '/players'],
    ['/players/teams', '/players'],
    ['/players/wang-tianyi', '/players'],
    ['/bots', '/bots'],
    ['/bot/misty', '/bots'],
  ])('marks the Community entry active on %s', (path, activeHref) => {
    window.history.replaceState(null, '', path);
    const nav = buildNav();
    document.body.append(nav);
    const communityMenu = [...nav.querySelectorAll<HTMLElement>('.site-nav-menu')].find(
      (menu) => menu.querySelector('.site-nav-menu-toggle')?.textContent === 'Community',
    );
    const active = [
      ...(communityMenu?.querySelectorAll<HTMLAnchorElement>('.site-nav-menu-panel a.active') ??
        []),
    ].map((link) => link.getAttribute('href'));
    expect(active).toEqual([activeHref]);
    expect(
      communityMenu?.querySelector('.site-nav-menu-panel a.active')?.getAttribute('aria-current'),
    ).toBe('page');
    expect(
      communityMenu?.querySelector('.site-nav-menu-toggle')?.classList.contains('active'),
    ).toBe(true);
  });

  it('labels the new Community entries in both Chinese scripts', () => {
    for (const [locale, labels] of [
      ['zh-Hans', ['排行榜', '职业棋手', '机器人']],
      ['zh-Hant', ['排行榜', '職業棋手', '機器人']],
    ] as const) {
      const nav = buildNav(locale);
      const panel = [...nav.querySelectorAll<HTMLElement>('.site-nav-menu')]
        .find((menu) => menu.querySelector('.site-nav-menu-toggle[href$="/player"]'))
        ?.querySelector('.site-nav-menu-panel');
      expect(
        [...(panel?.querySelectorAll<HTMLAnchorElement>('a') ?? [])]
          .slice(0, 3)
          .map((link) => link.textContent),
        locale,
      ).toEqual(labels);
    }
  });

  it('renders the admin menu only for a likely admin, and syncs it in and out', () => {
    setResolvedAdmin(true);
    try {
      const nav = buildNav();
      document.body.append(nav);
      const adminMenu = () => nav.querySelector<HTMLElement>('.site-nav-menu[data-admin-only]');
      expect(adminMenu()?.querySelector('.site-nav-menu-toggle')?.textContent).toBe('Admin');
      expect(
        [...(adminMenu()?.querySelectorAll<HTMLAnchorElement>('.site-nav-menu-panel a') ?? [])].map(
          (link) => link.textContent,
        ),
      ).toEqual(['Database', 'Engines', 'Accounts', 'Titles', 'Ops', 'Broadcast ops']);
      // Last on the bar, right after Donate.
      expect(adminMenu()?.previousElementSibling?.classList.contains('site-nav-link-donate')).toBe(
        true,
      );

      syncAdminNavMenus(false);
      expect(adminMenu()).toBeNull();
      syncAdminNavMenus(true);
      syncAdminNavMenus(true);
      expect(nav.querySelectorAll('[data-admin-only]')).toHaveLength(1);
      expect(adminMenu()?.previousElementSibling?.classList.contains('site-nav-link-donate')).toBe(
        true,
      );
    } finally {
      setResolvedAdmin(undefined);
    }
  });

  it('keeps admin labels out of a signed-out zh nav entirely', () => {
    window.history.replaceState(null, '', '/zh-hans');
    const nav = buildNav('zh-Hans');
    document.body.append(nav);
    const html = nav.outerHTML;
    for (const label of [
      '管理',
      '数据库',
      '运营简报',
      '转播运维',
      '/database',
      '/readouts',
      '/ops',
    ]) {
      expect(html, label).not.toContain(label);
    }
  });

  it('localizes launch nav labels and translated content links', () => {
    window.history.replaceState(null, '', '/zh-hant/rules/banqi');

    const nav = buildNav('zh-Hant');
    document.body.append(nav);

    const primaryLabels = [
      ...nav.querySelectorAll<HTMLElement>(
        '.site-nav-links > .site-nav-link:not([data-admin-only]), .site-nav-links > .site-nav-menu:not([data-admin-only]) > .site-nav-menu-toggle',
      ),
    ].map((link) => link.textContent);

    expect(primaryLabels).toEqual(['對弈', '題目', '學習', '觀看', '社群', '工具', '支持']);
    expect(nav.getAttribute('aria-label')).toBe('主導覽');
    expect(nav.querySelector('.site-nav-language')).toBeNull();
    // The Learn dropdown's Rules item is the localized content link (規則).
    expect(
      nav.querySelector<HTMLAnchorElement>('.site-nav-menu-panel a[href="/zh-hant/rules"]')
        ?.textContent,
    ).toBe('規則');
    expect(
      nav
        .querySelector<HTMLAnchorElement>('.site-nav-menu-panel a[href="/zh-hant/rules"]')
        ?.classList.contains('active'),
    ).toBe(true);
    // The Learn title links to Rules, which also leads the dropdown. The toggle
    // stays active on a /rules route via that child.
    const learnToggle = nav.querySelector<HTMLAnchorElement>(
      '.site-nav-menu-toggle[href="/zh-hant/rules"]',
    );
    expect(learnToggle?.textContent).toBe('學習');
    expect(learnToggle?.classList.contains('active')).toBe(true);
    // Articles surface as "Blog" (網誌) in the Learn dropdown.
    expect(nav.querySelector<HTMLAnchorElement>('a[href="/zh-hant/blog"]')?.textContent).toBe(
      '網誌',
    );
    expect(nav.querySelector<HTMLAnchorElement>('a[href="/account?tab=login"]')?.textContent).toBe(
      '登入',
    );
    expect(
      nav.querySelector<HTMLAnchorElement>('a[href="/account?tab=register"]')?.textContent,
    ).toBe('註冊');
  });

  it('localizes homepage footer labels and content links', () => {
    const footer = buildHomeFooter('zh-Hant');

    expect(footer.querySelector<HTMLAnchorElement>('a[href="/zh-hant/rules"]')).toBeNull();
    expect(footer.querySelector<HTMLAnchorElement>('a[href="/zh-hant/blog"]')).toBeNull();
    expect(footer.querySelector<HTMLAnchorElement>('a[href="/zh-hant/about"]')?.textContent).toBe(
      '關於',
    );
    expect(footer.querySelector<HTMLAnchorElement>('a[href="/contact"]')?.textContent).toBe('聯絡');
    // The Discord invite left the footer on 2026-08-31 (see nav-items.ts): the
    // room is not ready to be promoted.
    expect(footer.querySelector('a[href^="https://discord.gg/"]')).toBeNull();
    expect(footer.querySelector<HTMLAnchorElement>('a[href="/zh-hant/privacy"]')?.textContent).toBe(
      '隱私',
    );
  });
});

// The stylesheet is not applied under jsdom, so phone rules are asserted as CSS text.
const siteShellCss = readFileSync(
  ['src/site-shell.css', 'apps/web/src/site-shell.css']
    .map((candidate) => resolve(process.cwd(), candidate))
    .find((candidate) => existsSync(candidate)) as string,
  'utf8',
);

describe('site shell nav dropdowns open one at a time', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  const withProp = <E extends Event>(event: E, key: string, value: unknown): E => {
    Object.defineProperty(event, key, { value });
    return event;
  };
  const setup = () => {
    const nav = buildNav();
    document.body.append(nav);
    const menus = [...nav.querySelectorAll<HTMLElement>('.site-nav-links > .site-nav-menu')];
    const [first, second] = menus;
    const item = first!.querySelector<HTMLAnchorElement>('.site-nav-menu-panel a')!;
    item.focus();
    expect(document.activeElement).toBe(item);
    return { first: first!, second: second!, item };
  };

  it('closes a menu left open by a focused item when the page comes back from the cache', () => {
    const { first } = setup();
    first.classList.add('site-nav-menu-open');
    window.dispatchEvent(withProp(new Event('pageshow'), 'persisted', true));
    expect(first.contains(document.activeElement)).toBe(false);
    expect(document.querySelectorAll('.site-nav-menu-open')).toHaveLength(0);
  });

  it('leaves focus alone on a fresh page load', () => {
    const { item } = setup();
    window.dispatchEvent(withProp(new Event('pageshow'), 'persisted', false));
    expect(document.activeElement).toBe(item);
  });

  it('moving the mouse into another menu closes the one holding focus', () => {
    const { first, second } = setup();
    first.classList.add('site-nav-menu-open');
    second.dispatchEvent(withProp(new Event('pointerenter'), 'pointerType', 'mouse'));
    expect(first.contains(document.activeElement)).toBe(false);
    expect(first.classList.contains('site-nav-menu-open')).toBe(false);
  });

  it('a touch entering another menu does not drop keyboard focus', () => {
    const { second, item } = setup();
    second.dispatchEvent(withProp(new Event('pointerenter'), 'pointerType', 'touch'));
    expect(document.activeElement).toBe(item);
  });

  it('the mouse entering the focused menu keeps its focus', () => {
    const { first, item } = setup();
    first.dispatchEvent(withProp(new Event('pointerenter'), 'pointerType', 'mouse'));
    expect(document.activeElement).toBe(item);
  });
});

// Create a game links to /?play=lobby; on the homepage it must open the
// dialog in place instead of reloading the page to open it (create-game-nav.ts).
describe('site shell Create a game in place', () => {
  let release: (() => void) | null = null;
  afterEach(() => {
    release?.();
    release = null;
    closeSiteMenu({ restoreFocus: false });
    document.body.innerHTML = '';
    window.matchMedia = originalMatchMedia;
    window.history.replaceState(null, '', '/');
  });

  function registerOpener(result = true) {
    const opener = vi.fn(() => result);
    release = setCreateGameOpener(opener);
    return opener;
  }
  function createGameLink(): HTMLAnchorElement {
    const nav = buildNav();
    document.body.append(nav);
    const link = nav.querySelector<HTMLAnchorElement>(
      '.site-nav-menu-panel a[href$="?play=lobby"]',
    );
    if (!link) throw new Error('missing Create a game');
    return link;
  }
  function click(link: HTMLElement, init: MouseEventInit = {}): MouseEvent {
    const event = new MouseEvent('click', { bubbles: true, cancelable: true, ...init });
    link.dispatchEvent(event);
    return event;
  }

  it.each(['/', '/zh-hans', '/zh-hant/'])('opens the dialog with no navigation on %s', (path) => {
    window.history.replaceState(null, '', path);
    const opener = registerOpener();
    const link = createGameLink();
    const event = click(link);
    expect(event.defaultPrevented).toBe(true);
    expect(opener).toHaveBeenCalledTimes(1);
    // Still a real link, so middle-click and open-in-new-tab work.
    expect(link.getAttribute('href')).toMatch(/\/\?play=lobby$/);
  });

  it('follows the link on any other page', () => {
    window.history.replaceState(null, '', '/puzzles');
    const opener = registerOpener();
    const event = click(createGameLink());
    expect(event.defaultPrevented).toBe(false);
    expect(opener).not.toHaveBeenCalled();
  });

  it.each([
    ['ctrl', { ctrlKey: true }],
    ['meta', { metaKey: true }],
    ['shift', { shiftKey: true }],
    ['middle', { button: 1 }],
  ] as const)('leaves a %s click to the browser', (_name, init) => {
    const opener = registerOpener();
    const event = click(createGameLink(), init);
    expect(event.defaultPrevented).toBe(false);
    expect(opener).not.toHaveBeenCalled();
  });

  it('follows the link when no homepage opener is registered, or it is gone', () => {
    expect(click(createGameLink()).defaultPrevented).toBe(false);
    document.body.innerHTML = '';
    const opener = registerOpener(false);
    expect(click(createGameLink()).defaultPrevented).toBe(false);
    expect(opener).toHaveBeenCalledTimes(1);
    // A stale opener is dropped after it declines once.
    expect(click(createGameLink()).defaultPrevented).toBe(false);
    expect(opener).toHaveBeenCalledTimes(1);
  });

  it('only touches the Create a game item', () => {
    const opener = registerOpener();
    const nav = buildNav();
    document.body.append(nav);
    const correspondence = nav.querySelector<HTMLAnchorElement>(
      '.site-nav-menu-panel a[href="/correspondence"]',
    );
    expect(correspondence).not.toBeNull();
    expect(click(correspondence as HTMLAnchorElement).defaultPrevented).toBe(false);
    expect(opener).not.toHaveBeenCalled();
  });

  it('closes the phone menu and opens the dialog in place', () => {
    stubViewport('phone');
    const opener = registerOpener();
    const nav = buildNav();
    document.body.append(nav);
    nav.querySelector<HTMLButtonElement>('.site-nav-toggle')?.click();
    expect(isSiteMenuOpen()).toBe(true);
    const link = document.querySelector<HTMLAnchorElement>(
      '.site-menu-section a.site-menu-link[href$="?play=lobby"]',
    );
    if (!link) throw new Error('missing phone Create a game');
    const event = click(link);
    expect(event.defaultPrevented).toBe(true);
    expect(opener).toHaveBeenCalledTimes(1);
    expect(isSiteMenuOpen()).toBe(false);
  });
});

// The analysis/review bar and the study dock are fixed to the foot of a phone
// screen above the top bar's dropdowns; a dropdown that runs under one hides
// its last rows (the Pieces sheet's Settings row on /analysis/jungle).
describe('phone dropdowns stop above a fixed bottom bar', () => {
  const accountNavCss = readFileSync(
    ['src/account-nav.css', 'apps/web/src/account-nav.css']
      .map((candidate) => resolve(process.cwd(), candidate))
      .find((candidate) => existsSync(candidate)) as string,
    'utf8',
  );

  it('publishes the bar clearance for every fixed bottom bar', () => {
    const rule = siteShellCss.match(/html:has\(([^)]*)\)\s*\{([^}]*)\}/);
    expect(rule?.[1]).toContain('.analysis-phone-bar');
    expect(rule?.[1]).toContain('.study-phone-dock');
    expect(rule?.[2]).toContain('--site-bottom-bar-clearance');
  });

  it('caps the quick panel and the account menu by the clearance', () => {
    const quick = siteShellCss.match(/\.site-nav-quick-panel \{([^}]*)\}/)?.[1] ?? '';
    expect(quick).toMatch(/max-height:[^;]*var\(--site-bottom-bar-clearance/);
    const account = accountNavCss.match(/\.site-nav \.account-nav-panel \{([^}]*)\}/)?.[1] ?? '';
    expect(account).toMatch(/max-height:[^;]*var\(--site-bottom-bar-clearance/);
  });
});

describe('site shell footer', () => {
  // The footer is the way into the /about rail: four links and the identity
  // line, the same on every width, so no phone-only hide rule.
  it('carries About, Contact, Terms, Privacy and the identity line on every width', () => {
    const footer = buildHomeFooter();
    expect([...footer.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual([
      '/about',
      '/contact',
      '/terms',
      '/privacy',
    ]);
    expect(footer.querySelector('.landing-footer-identity')?.textContent).toBe(
      '© 2026 Mistboard · AGPL-3.0',
    );
    expect(siteShellCss).not.toContain('[data-phone-menu]');
  });
});

describe('site shell geo-blocked links', () => {
  afterEach(() => {
    document.cookie = 'mb_cc=; Max-Age=0; Path=/';
    document.body.innerHTML = '';
  });

  // Nothing on the site carries the Discord invite any more, so there is no
  // country-gated link left to observe anywhere. The gate primitive stays
  // covered by viewer-geo.test.ts, ready for the next off-site link.
  it('offers no off-site invite from the shell, in China or anywhere else', () => {
    for (const country of ['CN', 'US']) {
      document.cookie = `mb_cc=${country}; Path=/`;
      expect(buildNav().querySelector('a[href="/forum"]')).not.toBeNull();
      expect(buildNav().querySelector('a[href^="https://discord.gg/"]')).toBeNull();
      expect(buildHomeFooter().querySelector('a[href^="https://discord.gg/"]')).toBeNull();
    }
  });
});

describe('site shell nav account placement', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    window.matchMedia = originalMatchMedia;
  });

  it('keeps the account slot inside the utilities on desktop', () => {
    stubViewport('desktop');
    const nav = buildNav();
    const account = nav.querySelector<HTMLElement>('.site-nav-account');
    expect(account?.parentElement?.classList.contains('site-nav-utilities')).toBe(true);
    expect(account?.querySelector('[data-account-slot]')).not.toBeNull();
  });

  it('moves the account slot onto the bar beside the hamburger on tablets, and back', () => {
    stubViewport('tablet');
    const nav = buildNav();
    const account = nav.querySelector<HTMLElement>('.site-nav-account');
    expect(account?.parentElement).toBe(nav);
    expect(account?.nextElementSibling?.classList.contains('site-nav-toggle')).toBe(true);
    // The drawer no longer holds it, so the sign-in link is reachable without
    // opening the menu.
    expect(nav.querySelector('.site-nav-collapse .site-nav-auth')).toBeNull();

    stubViewport('desktop');
    placeNavAccount(nav);
    expect(account?.parentElement?.classList.contains('site-nav-utilities')).toBe(true);
    expect(nav.querySelector('.site-nav-utilities')?.firstElementChild).toBe(account);
  });

  it('puts the account slot last on the phone bar, out of the folded links, and back', () => {
    stubViewport('phone');
    const nav = buildNav();
    const account = nav.querySelector<HTMLElement>('.site-nav-account');
    expect(account?.parentElement).toBe(nav);
    expect(nav.lastElementChild).toBe(account);
    expect(nav.querySelector('.site-nav-collapse .site-nav-auth')).toBeNull();
    expect(account?.querySelector('.site-nav-link-signin')).not.toBeNull();

    stubViewport('desktop');
    placeNavAccount(nav);
    expect(account?.parentElement?.classList.contains('site-nav-utilities')).toBe(true);
  });
});

describe('site shell phone menu', () => {
  afterEach(() => {
    closeQuickPicker({ restoreFocus: false });
    closeSiteMenu({ restoreFocus: false });
    document.body.innerHTML = '';
    window.matchMedia = originalMatchMedia;
    window.history.replaceState(null, '', '/');
    try {
      window.localStorage.clear();
    } catch {}
  });

  function phoneNav(): { nav: HTMLElement; toggle: HTMLButtonElement } {
    stubViewport('phone');
    const nav = buildNav();
    document.body.append(nav);
    const toggle = nav.querySelector<HTMLButtonElement>('.site-nav-toggle');
    if (!toggle) throw new Error('missing toggle');
    return { nav, toggle };
  }

  const menuPanel = () => document.querySelector<HTMLElement>('.site-menu');

  it('draws the bar and menu logos from a small copy of the mark', () => {
    // 2026-11-25: both read the 512px logo-mark.png (140 KB) for a 28 to 36px
    // mark, which on a slow connection came in ahead of the board's pieces.
    const { nav, toggle } = phoneNav();
    toggle.click();
    const logos = [
      nav.querySelector<HTMLImageElement>('.site-nav-logo'),
      menuPanel()?.querySelector<HTMLImageElement>('.site-menu-brand img'),
    ];
    for (const logo of logos) expect(logo?.getAttribute('src')).toBe('/logo-mark-96.png');
    const bytes = readFileSync(resolve(__dirname, '..', 'public', 'logo-mark-96.png'));
    // 96px covers the 36px desktop mark at 2x and the 28px phone mark at 3x.
    expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([96, 96]);
    expect(bytes[25]).toBe(6);
  });

  it('opens and closes from the menu button, with aria-expanded, focus and scroll lock', () => {
    const { nav, toggle } = phoneNav();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(menuPanel()).toBeNull();

    toggle.click();
    const panel = menuPanel();
    expect(panel).not.toBeNull();
    expect(isSiteMenuOpen()).toBe(true);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(toggle.getAttribute('aria-controls')).toBe(panel?.id);
    expect(panel?.getAttribute('role')).toBe('dialog');
    expect(panel?.getAttribute('aria-modal')).toBe('true');
    // Outside the bar, so the bar's auto-hide transform never moves it.
    expect(panel?.parentElement).toBe(document.body);
    expect(nav.contains(panel)).toBe(false);
    // Phones never use the drawer.
    expect(nav.classList.contains('nav-open')).toBe(false);
    expect(document.activeElement).toBe(panel?.querySelector('.site-menu-close'));
    expect(document.documentElement.classList.contains('site-menu-open')).toBe(true);

    panel?.querySelector<HTMLButtonElement>('.site-menu-close')?.click();
    expect(menuPanel()).toBeNull();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(toggle);
    expect(document.documentElement.classList.contains('site-menu-open')).toBe(false);

    // The button itself toggles too.
    toggle.click();
    expect(menuPanel()).not.toBeNull();
    toggle.click();
    expect(menuPanel()).toBeNull();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
  });

  it('closes on Escape and returns focus to the menu button', () => {
    const { toggle } = phoneNav();
    toggle.click();
    expect(menuPanel()).not.toBeNull();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(menuPanel()).toBeNull();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(toggle);
    expect(document.documentElement.classList.contains('site-menu-open')).toBe(false);
  });

  it('keeps the tablet drawer on tablets', () => {
    stubViewport('tablet');
    const nav = buildNav();
    document.body.append(nav);
    nav.querySelector<HTMLButtonElement>('.site-nav-toggle')?.click();
    expect(nav.classList.contains('nav-open')).toBe(true);
    expect(menuPanel()).toBeNull();
  });

  // The source of truth is the desktop bar itself: every href it renders (menu
  // titles, panel items, Puzzles, Support, and the admin menu for an admin)
  // must be reachable from the phone menu.
  it('carries every destination on the desktop bar, admin included', () => {
    setResolvedAdmin(true);
    try {
      stubViewport('desktop');
      const desktop = buildNav();
      const barHrefs = new Set(
        [...desktop.querySelectorAll<HTMLAnchorElement>('.site-nav-links a[href]')].map((a) =>
          a.getAttribute('href'),
        ),
      );
      expect(barHrefs.size).toBeGreaterThan(20);
      expect(barHrefs.has('/database')).toBe(true);

      const { toggle } = phoneNav();
      toggle.click();
      const menuHrefs = new Set(
        [...(menuPanel()?.querySelectorAll<HTMLAnchorElement>('.site-menu-link') ?? [])].map((a) =>
          a.getAttribute('href'),
        ),
      );
      // The homepage is the Play title's href; on phones the logo carries it,
      // since the Play menu's first item opens the create-game dialog instead.
      const brandHref = document.querySelector('.site-nav-brand')?.getAttribute('href');
      expect(brandHref).toBe('/');
      const missing = [...barHrefs].filter((href) => !menuHrefs.has(href) && href !== brandHref);
      expect(missing).toEqual([]);
    } finally {
      setResolvedAdmin(undefined);
    }
  });

  it('groups destinations into Play, Puzzles, Learn, Watch, Community, Tools and Mistboard', () => {
    const { toggle } = phoneNav();
    toggle.click();
    const headings = [
      ...(menuPanel()?.querySelectorAll<HTMLElement>('.site-menu-heading') ?? []),
    ].map((h) => h.textContent);
    expect(headings).toEqual([
      'Play',
      'Puzzles',
      'Learn',
      'Watch',
      'Community',
      'Tools',
      'Mistboard',
    ]);
    const sections = [...(menuPanel()?.querySelectorAll('.site-menu-section') ?? [])];
    const play = sections[0];
    expect(
      [...(play?.querySelectorAll<HTMLAnchorElement>('.site-menu-link') ?? [])].map((a) =>
        a.getAttribute('href'),
      ),
    ).toEqual(['/?play=lobby', '/play', '/correspondence']);
    expect(
      [...(sections[1]?.querySelectorAll('a') ?? [])].map((link) => link.getAttribute('href')),
    ).toEqual([
      '/puzzles',
      '/puzzles/themes',
      '/puzzles?mode=streak',
      '/puzzles?mode=storm',
      '/puzzles/dashboard',
    ]);
    expect(menuPanel()?.querySelector('a[href="/patron"]')).not.toBeNull();
    expect(menuPanel()?.querySelector('a[href="/database"]')).toBeNull();
  });

  // The phone and rail must keep the same localized destinations and labels.
  // Admin slots in before Mistboard, which always closes the menu.
  it.each(['en', 'zh-Hans', 'zh-Hant'] as const)(
    'ends with the About rail destinations and labels in %s',
    (locale) => {
      for (const admin of [false, true]) {
        setResolvedAdmin(admin);
        try {
          const { toggle } = phoneNav();
          openSiteMenu(toggle, locale);
          const sections = [...(menuPanel()?.querySelectorAll('.site-menu-section') ?? [])];
          if (admin) {
            expect(sections.at(-2)?.querySelector('.site-menu-heading')?.textContent).toBe(
              locale === 'en' ? 'Admin' : '管理',
            );
          }
          const last = [...(menuPanel()?.querySelectorAll('.site-menu-section') ?? [])].at(-1);
          expect(last?.querySelector('.site-menu-heading')?.textContent).toBe('Mistboard');
          const rail = buildStaticPageLayout('about', document.createElement('div'), locale);
          expect(
            [...(last?.querySelectorAll('.site-menu-link') ?? [])].map((link) => [
              link.getAttribute('href'),
              link.textContent,
            ]),
          ).toEqual(
            // The rail's leading icon and trailing arrow (a page without the
            // rail) are rail-only, so compare the label text alone.
            [...rail.querySelectorAll('.static-page-rail-link')].map((link) => [
              link.getAttribute('href'),
              [...link.childNodes]
                .filter((node) => node.nodeType === Node.TEXT_NODE)
                .map((node) => node.textContent)
                .join(''),
            ]),
          );
          expect(menuPanel()?.querySelectorAll('a[href="/patron"]')).toHaveLength(1);
          if (admin) expect(menuPanel()?.querySelector('a[href="/database"]')).not.toBeNull();
          closeSiteMenu({ restoreFocus: false });
          document.body.innerHTML = '';
        } finally {
          setResolvedAdmin(undefined);
        }
      }
    },
  );

  it('marks the current page bold with a dot', () => {
    window.history.replaceState(null, '', '/puzzles/some-puzzle');
    const { toggle } = phoneNav();
    toggle.click();
    const current = menuPanel()?.querySelectorAll<HTMLAnchorElement>('[aria-current="page"]');
    expect([...(current ?? [])].map((a) => a.getAttribute('href'))).toEqual(['/puzzles']);
    expect(current?.[0]?.classList.contains('active')).toBe(true);
    expect(current?.[0]?.querySelector('.site-menu-dot')).not.toBeNull();
  });

  it.each(PUZZLE_NAV_CASES)(
    'marks only the phone puzzle destination current on %s',
    (path, href) => {
      window.history.replaceState(null, '', path);
      const { toggle } = phoneNav();
      toggle.click();
      const current = menuPanel()?.querySelectorAll<HTMLAnchorElement>('[aria-current="page"]');
      expect([...(current ?? [])].map((link) => link.getAttribute('href'))).toEqual([href]);
      expect(current?.[0]?.classList.contains('active')).toBe(true);
      expect(current?.[0]?.querySelector('.site-menu-dot')).not.toBeNull();
    },
  );

  it.each(STORM_LABELS)('exposes Puzzle Storm in the phone menu in %s', (locale, label) => {
    window.history.replaceState(null, '', '/puzzles?mode=storm');
    const { toggle } = phoneNav();
    openSiteMenu(toggle, locale);
    const link = menuPanel()?.querySelector<HTMLAnchorElement>('a[href="/puzzles?mode=storm"]');
    expect(link?.textContent).toBe(label);
    expect(link?.getAttribute('aria-current')).toBe('page');
  });

  it('ends with the link sections: no settings chip row at the bottom of the menu', () => {
    const { toggle } = phoneNav();
    toggle.click();
    expect(menuPanel()?.querySelector('.site-menu-footer')).toBeNull();
    expect(menuPanel()?.querySelector('[data-site-menu-chip]')).toBeNull();
    expect(menuPanel()?.lastElementChild?.classList.contains('site-menu-body')).toBe(true);
  });

  it('puts language, pieces and dark mode between the brand and the menu button', () => {
    const { nav } = phoneNav();
    const quick = nav.querySelector<HTMLElement>(':scope > .site-nav-quick');
    expect(quick?.previousElementSibling?.classList.contains('site-nav-brand')).toBe(true);
    const buttons = [...(quick?.querySelectorAll<HTMLButtonElement>('button') ?? [])];
    expect(buttons.map((b) => b.dataset.siteNavQuick)).toEqual(['language', 'pieces', 'dark']);
    expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual([
      'Language: English',
      'Pieces',
      'Dark mode',
    ]);
    // The account slot still ends the phone bar.
    expect(nav.lastElementChild?.classList.contains('site-nav-account')).toBe(true);
  });

  it('localizes the quick control labels from the existing strings', () => {
    stubViewport('phone');
    const nav = buildNav('zh-Hant');
    document.body.append(nav);
    const labels = [...nav.querySelectorAll<HTMLButtonElement>('.site-nav-quick button')].map((b) =>
      b.getAttribute('aria-label'),
    );
    expect(labels[0]?.startsWith('語言: ')).toBe(true);
    expect(labels.slice(1)).toEqual(['棋子', '深色模式']);
    expect(labels.join(' ')).not.toContain('\u2014');
  });

  it('opens the language list straight away in a dropdown under the bar; Escape closes it', async () => {
    const { nav } = phoneNav();
    const language = nav.querySelector<HTMLButtonElement>('[data-site-nav-quick="language"]');
    // The 文A mark, not a globe.
    expect(language?.querySelector('svg path')?.getAttribute('d')).toBe(TRANSLATE_ICON_PATH);
    expect(language?.querySelector('circle')).toBeNull();
    language?.click();
    const panel = nav.querySelector<HTMLElement>('.site-nav-quick-panel');
    expect(panel?.dataset.siteNavQuickPanel).toBe('language');
    expect(panel?.getAttribute('role')).toBe('dialog');
    expect(language?.getAttribute('aria-expanded')).toBe('true');
    expect(language?.getAttribute('aria-controls')).toBe(panel?.id);
    // No settings list and no site menu: the options themselves.
    expect(isSiteMenuOpen()).toBe(false);
    await vi.waitFor(() =>
      expect(panel?.querySelectorAll('.appearance-language-option').length).toBeGreaterThan(1),
    );
    expect(panel?.querySelector('.appearance-menu-root')).toBeNull();
    expect(document.activeElement?.getAttribute('aria-checked')).toBe('true');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(isQuickPickerOpen()).toBe(false);
    expect(nav.querySelector('.site-nav-quick-panel')).toBeNull();
    expect(language?.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(language);
  });

  // A signed-in pick from the phone bar must reach the account like the menu's
  // and the dropdown's: unsaved, the account's old locale won on the next page
  // without a locale prefix (/about), which loaded in the picked language and
  // then reloaded in the old one.
  it("hands a language picked from the bar to the account's locale handler", async () => {
    const picked: string[] = [];
    registerMenuLocaleSelectHandler((next) => picked.push(next));
    try {
      const { nav } = phoneNav();
      nav.querySelector<HTMLButtonElement>('[data-site-nav-quick="language"]')?.click();
      const panel = nav.querySelector<HTMLElement>('.site-nav-quick-panel');
      await vi.waitFor(() =>
        expect(panel?.querySelector('.appearance-language-option.selected')).not.toBeNull(),
      );
      // The selected option reloads in place rather than navigating away.
      panel?.querySelector<HTMLButtonElement>('.appearance-language-option.selected')?.click();
      expect(picked).toEqual(['en']);
    } finally {
      registerMenuLocaleSelectHandler(null);
    }
  });

  it('closes the dropdown on an outside tap and on a second tap of its button', async () => {
    const { nav } = phoneNav();
    const language = nav.querySelector<HTMLButtonElement>('[data-site-nav-quick="language"]');
    language?.click();
    expect(isQuickPickerOpen()).toBe(true);
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(isQuickPickerOpen()).toBe(false);
    language?.click();
    expect(isQuickPickerOpen()).toBe(true);
    language?.click();
    expect(isQuickPickerOpen()).toBe(false);
    // One dropdown at a time: opening Pieces replaces Language.
    language?.click();
    nav.querySelector<HTMLButtonElement>('[data-site-nav-quick="pieces"]')?.click();
    expect(nav.querySelectorAll('.site-nav-quick-panel').length).toBe(1);
    expect(nav.querySelector<HTMLElement>('.site-nav-quick-panel')?.dataset.siteNavQuickPanel).toBe(
      'pieces',
    );
    expect(language?.getAttribute('aria-expanded')).toBe('false');
    closeQuickPicker({ restoreFocus: false });
  });

  it('shows the piece-set tiles from the pieces button; a pick applies, closes and redraws the icon', async () => {
    stubMemoryStorage();
    setXiangqiPieceSetPreference('international');
    const { nav } = phoneNav();
    const pieces = nav.querySelector<HTMLButtonElement>('[data-site-nav-quick="pieces"]');
    pieces?.click();
    const panel = nav.querySelector<HTMLElement>('.site-nav-quick-panel');
    await vi.waitFor(() =>
      expect(panel?.querySelectorAll('[data-theme-tile="xqpiece"]').length).toBeGreaterThan(1),
    );
    expect(isSiteMenuOpen()).toBe(false);
    expect(panel?.querySelector('.appearance-menu-root')).toBeNull();
    expect(
      panel
        ?.querySelector('[data-theme-tile="xqpiece"][aria-checked="true"]')
        ?.getAttribute('data-id'),
    ).toBe('international');
    panel
      ?.querySelector<HTMLButtonElement>('[data-theme-tile="xqpiece"][data-id="traditional"]')
      ?.click();
    expect(readStoredXiangqiPieceSet()).toBe('traditional');
    expect(isQuickPickerOpen()).toBe(false);
    expect(nav.querySelector<HTMLElement>('.site-nav-quick-piece')?.dataset.pieceSet).toBe(
      'traditional',
    );
    expect(document.activeElement).toBe(pieces);
  });

  it('reaches the rest of the settings from the pieces dropdown', async () => {
    const { nav } = phoneNav();
    nav.querySelector<HTMLButtonElement>('[data-site-nav-quick="pieces"]')?.click();
    const panel = nav.querySelector<HTMLElement>('.site-nav-quick-panel');
    await vi.waitFor(() => expect(panel?.querySelector('.site-nav-quick-more')).not.toBeNull());
    expect(panel?.querySelector('.site-nav-quick-more')?.textContent).toBe('Settings');
    panel?.querySelector<HTMLButtonElement>('.site-nav-quick-more')?.click();
    expect(isQuickPickerOpen()).toBe(false);
    expect(isSiteMenuOpen()).toBe(true);
    expect(menuPanel()?.querySelector<HTMLElement>('.site-menu-sections')?.hidden).toBe(true);
    expect(menuPanel()?.querySelector<HTMLElement>('.site-menu-settings')?.hidden).toBe(false);
  });

  it("draws the reader's red general on the pieces button and follows a set change", () => {
    // Serialized through the DOM so both sides close their tags the same way.
    const tileMark = (set: 'international' | 'traditional') => {
      const holder = document.createElement('span');
      holder.innerHTML = xiangqiPieceTilePreview(set).markup;
      return holder.innerHTML;
    };
    stubMemoryStorage();
    setXiangqiPieceSetPreference('international');
    const { nav } = phoneNav();
    const slot = nav.querySelector<HTMLElement>('.site-nav-quick-piece');
    expect(slot?.dataset.pieceSet).toBe('international');
    expect(slot?.innerHTML).toBe(tileMark('international'));
    setXiangqiPieceSetPreference('traditional');
    expect(slot?.dataset.pieceSet).toBe('traditional');
    expect(slot?.innerHTML).toBe(tileMark('traditional'));
  });

  it("redraws a baked pieces button from the reader's stored set at boot, before any page mounts", () => {
    // The build baked the international set into the page; this reader's
    // storage holds traditional. main.ts calls the sync right after the theme
    // settings, long before the landing chunk rebuilds the nav.
    stubMemoryStorage();
    setXiangqiPieceSetPreference('international');
    const { nav } = phoneNav();
    const slot = nav.querySelector<HTMLElement>('.site-nav-quick-piece');
    expect(slot?.dataset.pieceSet).toBe('international');
    stubMemoryStorage();
    window.localStorage.setItem('mistboard.xiangqiPieceSet', 'traditional');
    window.localStorage.setItem('mistboard.xiangqiPieceSetVersion', '4');
    document.documentElement.setAttribute(PIECE_SET_PENDING_ATTRIBUTE, 'traditional');
    const hide = document.createElement('style');
    hide.id = PIECE_SET_FIRST_PAINT_STYLE_ID;
    document.head.append(hide);

    syncNavQuickPieces();

    const tile = document.createElement('span');
    tile.innerHTML = xiangqiPieceTilePreview('traditional').markup;
    expect(slot?.dataset.pieceSet).toBe('traditional');
    expect(slot?.innerHTML).toBe(tile.innerHTML);
    expect(document.documentElement.hasAttribute(PIECE_SET_PENDING_ATTRIBUTE)).toBe(false);
    expect(document.getElementById(PIECE_SET_FIRST_PAINT_STYLE_ID)).toBeNull();
    // The later full rebuild reads the same set, so it draws no second swap.
    const rebuilt = buildNav().querySelector<HTMLElement>('.site-nav-quick-piece');
    expect(rebuilt?.dataset.pieceSet).toBe('traditional');
  });

  it('toggles dark mode from the moon and shows the state', () => {
    setSiteThemePreference('light');
    const { nav } = phoneNav();
    const dark = nav.querySelector<HTMLButtonElement>('[data-site-nav-quick="dark"]');
    expect(dark?.getAttribute('aria-pressed')).toBe('false');
    dark?.click();
    expect(document.documentElement.dataset.effectiveTheme).toBe('dark');
    expect(dark?.getAttribute('aria-pressed')).toBe('true');
    // A theme set elsewhere (the settings view) re-syncs the bar's moon.
    setSiteThemePreference('light');
    expect(dark?.getAttribute('aria-pressed')).toBe('false');
    expect(isSiteMenuOpen()).toBe(false);
  });
});

describe('site shell nav wordmark fit', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  // jsdom has no layout, so pin the widths fitNavBrand reads: a 223px brand
  // with its wordmark, 524px of links, 255px of utilities, no padding or gap.
  function sizedNav(navWidth: number, linksShown = true): HTMLElement {
    const nav = buildNav();
    document.body.append(nav);
    const pin = (el: Element | null, prop: string, value: unknown) =>
      Object.defineProperty(el, prop, { configurable: true, get: () => value });
    pin(nav, 'clientWidth', navWidth);
    pin(nav.querySelector('.site-nav-brand'), 'offsetWidth', 223);
    const links = nav.querySelector('.site-nav-links');
    pin(links, 'scrollWidth', 524);
    pin(links, 'offsetParent', linksShown ? nav : null);
    pin(nav.querySelector('.site-nav-utilities'), 'scrollWidth', 255);
    return nav;
  }

  it('keeps the wordmark while the whole bar fits', () => {
    const nav = sizedNav(1002);
    fitNavBrand(nav);
    expect(nav.dataset.brand).toBeUndefined();
  });

  it('drops to the logo alone when the wordmark would not fit, and back', () => {
    const nav = sizedNav(1001);
    fitNavBrand(nav);
    expect(nav.dataset.brand).toBe('mark');
    Object.defineProperty(nav, 'clientWidth', { configurable: true, get: () => 1100 });
    fitNavBrand(nav);
    expect(nav.dataset.brand).toBeUndefined();
  });

  it('leaves the drawer bar alone (links folded away)', () => {
    const nav = sizedNav(400, false);
    fitNavBrand(nav);
    expect(nav.dataset.brand).toBeUndefined();
  });
});

// The test DOM has no working localStorage; the stored piece set needs one.
function stubMemoryStorage(): void {
  const values = new Map<string, string>();
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      get length() {
        return values.size;
      },
      clear: () => values.clear(),
      getItem: (key: string) => values.get(key) ?? null,
      key: (index: number) => [...values.keys()][index] ?? null,
      removeItem: (key: string) => values.delete(key),
      setItem: (key: string, value: string) => values.set(key, value),
    } satisfies Storage,
  });
}
