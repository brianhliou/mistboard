import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createMoveNavBar,
  installMoveNavKeyboard,
  moveNavActionForKey,
  moveNavKeyAction,
  syncMoveNavMenu,
} from './move-nav-bar.js';

afterEach(() => {
  document.body.replaceChildren();
});

function key(init: KeyboardEventInit & { key: string }, target: EventTarget = document.body) {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

describe('move-nav bar', () => {
  it('draws five equal columns: first, prev, next, last, menu', () => {
    const bar = createMoveNavBar({ menuItems: [{ label: 'Flip board', icon: '<svg></svg>' }] });
    const columns = [...bar.el.querySelectorAll<HTMLButtonElement>(':scope > button')];
    expect(columns.map((b) => b.dataset.replay ?? 'menu')).toEqual([
      'first',
      'prev',
      'next',
      'latest',
      'menu',
    ]);
    expect(columns.map((b) => b.getAttribute('aria-label'))).toEqual([
      'First move',
      'Previous move',
      'Next move',
      'Last move',
      'Menu',
    ]);
  });

  it('marks only live bars for the glow', () => {
    expect(createMoveNavBar().el.hasAttribute('data-live-glow')).toBe(false);
    expect(createMoveNavBar({ liveGlow: true }).el.hasAttribute('data-live-glow')).toBe(true);
  });

  it('setBounds disables the ends it has reached', () => {
    const bar = createMoveNavBar();
    bar.setBounds({ atStart: true, atEnd: false });
    expect(bar.buttons.first.disabled).toBe(true);
    expect(bar.buttons.prev.disabled).toBe(true);
    expect(bar.buttons.next.disabled).toBe(false);
    expect(bar.buttons.latest.disabled).toBe(false);
    bar.setBounds({ atStart: false, atEnd: true });
    expect(bar.buttons.prev.disabled).toBe(false);
    expect(bar.buttons.latest.disabled).toBe(true);
  });

  it('runs the step handlers', () => {
    const onPrev = vi.fn();
    const onLast = vi.fn();
    const bar = createMoveNavBar({ onPrev, onLast });
    bar.buttons.prev.click();
    bar.buttons.latest.click();
    expect(onPrev).toHaveBeenCalledTimes(1);
    expect(onLast).toHaveBeenCalledTimes(1);
  });

  it('opens and closes the menu; a row runs and closes it; Escape and an outside click close it', () => {
    const onClick = vi.fn();
    const bar = createMoveNavBar({
      menuItems: [{ label: 'Flip board', icon: '<svg></svg>', onClick }],
    });
    document.body.append(bar.el);
    bar.menuButton?.click();
    expect(bar.isMenuOpen()).toBe(true);
    expect(bar.menuButton?.getAttribute('aria-expanded')).toBe('true');
    bar.menu?.querySelector<HTMLButtonElement>('.move-nav-menu__item')?.click();
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(bar.isMenuOpen()).toBe(false);

    bar.openMenu();
    key({ key: 'Escape' });
    expect(bar.isMenuOpen()).toBe(false);

    bar.openMenu();
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(bar.isMenuOpen()).toBe(false);
  });

  it('shows a toggle row pressed, and re-reads labels on open', () => {
    let on = true;
    const bar = createMoveNavBar({
      menuItems: [
        {
          label: () => (on ? 'Hide' : 'Show'),
          icon: '<svg></svg>',
          pressed: () => on,
          onClick: () => {
            on = !on;
          },
        },
      ],
    });
    const row = bar.menu?.querySelector<HTMLButtonElement>('.move-nav-menu__item');
    bar.openMenu();
    expect(row?.getAttribute('aria-pressed')).toBe('true');
    expect(row?.textContent).toBe('Hide');
    row?.click();
    bar.openMenu();
    expect(row?.getAttribute('aria-pressed')).toBe('false');
    expect(row?.textContent).toBe('Show');
  });

  it('disables the menu button while every row is hidden, and re-enables on sync', () => {
    const bar = createMoveNavBar({
      menuItems: [
        {
          label: 'Analyse',
          icon: '<svg></svg>',
          href: '',
          dataset: { replayAnalysis: '' },
          hidden: true,
        },
      ],
    });
    document.body.append(bar.el);
    expect(bar.menuButton?.disabled).toBe(true);
    const link = bar.el.querySelector<HTMLAnchorElement>('a[data-replay-analysis]');
    expect(link).not.toBeNull();
    if (link) link.hidden = false;
    syncMoveNavMenu(link);
    expect(bar.menuButton?.disabled).toBe(false);
  });

  it('lays a lone visible row across the whole panel, and two rows in two columns', () => {
    const bar = createMoveNavBar({
      menuItems: [
        { label: 'Flip board', icon: '<svg></svg>', dataset: { replayFlip: '' }, hidden: true },
        {
          label: 'Review from this move',
          icon: '<svg></svg>',
          href: '',
          dataset: { replayAnalysis: '' },
          hidden: true,
        },
      ],
    });
    const grid = bar.menu?.querySelector<HTMLElement>('.move-nav-menu__grid');
    const flip = bar.el.querySelector<HTMLElement>('[data-replay-flip]');
    const review = bar.el.querySelector<HTMLElement>('[data-replay-analysis]');
    expect(grid?.classList.contains('move-nav-menu__grid--single')).toBe(false);
    if (review) review.hidden = false;
    syncMoveNavMenu(review);
    expect(grid?.classList.contains('move-nav-menu__grid--single')).toBe(true);
    if (flip) flip.hidden = false;
    syncMoveNavMenu(flip);
    expect(grid?.classList.contains('move-nav-menu__grid--single')).toBe(false);

    const css = readFileSync('src/move-nav-bar.css', 'utf8');
    expect(css).toMatch(
      /\.move-nav-menu__grid--single \{\s*grid-template-columns: minmax\(0, 1fr\);/,
    );
  });

  it('drops the menu column when asked (TV)', () => {
    const bar = createMoveNavBar({ menu: false });
    expect(bar.menuButton).toBeNull();
    expect(bar.el.querySelectorAll(':scope > button')).toHaveLength(4);
    expect(bar.el.classList.contains('move-nav-bar--no-menu')).toBe(true);
  });
});

describe('move-nav keyboard map', () => {
  it('maps arrows plus Home and End', () => {
    expect(moveNavActionForKey('ArrowLeft')).toBe('prev');
    expect(moveNavActionForKey('ArrowRight')).toBe('next');
    expect(moveNavActionForKey('ArrowUp')).toBe('first');
    expect(moveNavActionForKey('Home')).toBe('first');
    expect(moveNavActionForKey('ArrowDown')).toBe('latest');
    expect(moveNavActionForKey('End')).toBe('latest');
    expect(moveNavActionForKey('x')).toBeNull();
  });

  it('stands down for modifiers, typing targets and a handled key', () => {
    const input = document.createElement('input');
    document.body.append(input);
    const actions: Array<string | null> = [];
    const controller = new AbortController();
    document.addEventListener('keydown', (event) => actions.push(moveNavKeyAction(event)), {
      signal: controller.signal,
    });
    key({ key: 'ArrowLeft' });
    key({ key: 'ArrowLeft', shiftKey: true });
    key({ key: 'ArrowLeft', metaKey: true });
    key({ key: 'ArrowLeft' }, input);
    expect(actions).toEqual(['prev', null, null, null]);
    controller.abort();
  });

  it('never double-steps when two steppers share a page', () => {
    const controller = new AbortController();
    const first = { stepBack: vi.fn(), stepForward: vi.fn(), toStart: vi.fn(), toEnd: vi.fn() };
    const second = { stepBack: vi.fn(), stepForward: vi.fn(), toStart: vi.fn(), toEnd: vi.fn() };
    installMoveNavKeyboard(first, controller.signal);
    installMoveNavKeyboard(second, controller.signal);
    key({ key: 'ArrowRight' });
    key({ key: 'End' });
    expect(first.stepForward).toHaveBeenCalledTimes(1);
    expect(first.toEnd).toHaveBeenCalledTimes(1);
    expect(second.stepForward).not.toHaveBeenCalled();
    expect(second.toEnd).not.toHaveBeenCalled();
    controller.abort();
  });

  it('x toggles threat mode where the surface has one (#1284)', () => {
    const input = document.createElement('input');
    document.body.append(input);
    const controller = new AbortController();
    const toggleThreat = vi.fn();
    const steps = { stepBack: vi.fn(), stepForward: vi.fn(), toStart: vi.fn(), toEnd: vi.fn() };
    installMoveNavKeyboard({ ...steps, toggleThreat }, controller.signal);
    key({ key: 'x' });
    key({ key: 'X' });
    key({ key: 'x', metaKey: true });
    key({ key: 'x' }, input);
    expect(toggleThreat).toHaveBeenCalledTimes(2);
    controller.abort();
    input.remove();
  });
});

describe('move-nav bar review styling', () => {
  const css = readFileSync('src/review/review-shell.css', 'utf8');
  const block = (selector: string) => {
    const start = css.indexOf(`${selector} {`);
    expect(start, selector).toBeGreaterThanOrEqual(0);
    return css.slice(start, css.indexOf('}', start));
  };

  it('draws the detached review bar as a plain row, with no card or band (#1288)', () => {
    // Detached below the analyse table (game review, analysis), the bar is a row
    // of buttons on the page: no border, no radius, no band fill.
    const row = block('.review-rail-mainwrap + .review-controls');
    expect(row).toContain('border: 0');
    expect(row).toContain('background: transparent');
    expect(row).not.toContain('border-radius');
  });

  it('hangs the detached bar under the table with rounded tabs on desktop', () => {
    // Decided 2026-12-03: a rounded tab on hover, and a pressed toggle or open
    // menu that joins the table above with a flat top. Decided 2026-12-16: the
    // row is 32px, the player strip's height, so the card below it starts
    // level with the underboard.
    const button = '.review-rail-mainwrap + .review-controls > .move-nav-bar__button';
    expect(css).toMatch(/\.review-rail-mainwrap \+ \.review-controls \{\s*margin-top: -12px;/);
    expect(css).toContain(`${button} {\n    height: 32px;\n    border-radius: 0 0 10px 10px;`);
    expect(css).toMatch(/:hover:not\(:disabled\),[^{]*:focus-visible \{\s*border-radius: 10px;/);
    // The pressed states come after the hover rule, so a hovered open toggle
    // keeps its flat top.
    expect(css.indexOf(`${button}:hover:not(:disabled)`)).toBeLessThan(
      css.indexOf('.review-rail-mainwrap + .review-controls > .move-nav-bar__toggle--on,'),
    );
  });
});

// #1290: the review docks the ☰ menu as a section of the move-list column.
describe('move-nav bar docked menu', () => {
  const pointerdown = (target: EventTarget) =>
    target.dispatchEvent(new Event('pointerdown', { bubbles: true }));

  it('puts a header action after the title', () => {
    const action = document.createElement('button');
    const bar = createMoveNavBar({
      menuTitle: 'Analysis board',
      menuHeaderAction: action,
      menuItems: [{ label: 'Flip board', icon: '<svg></svg>' }],
    });
    const header = bar.menu?.querySelector('.move-nav-menu__header');
    expect(header?.textContent).toBe('Analysis board');
    expect(header?.lastElementChild).toBe(action);
    expect(action.classList.contains('move-nav-menu__header-action')).toBe(true);
  });

  it('moves the menu into its host, marks the host while open, and moves it back', () => {
    const bar = createMoveNavBar({ menuItems: [{ label: 'Flip board', icon: '<svg></svg>' }] });
    const host = document.createElement('div');
    document.body.append(host, bar.el);

    bar.dockMenu(host);
    expect(bar.menu?.parentElement).toBe(host);
    expect(bar.menu?.classList.contains('move-nav-menu--panel')).toBe(true);
    expect(host.classList.contains('move-nav-menu-host--open')).toBe(false);

    bar.menuButton?.click();
    expect(bar.isMenuOpen()).toBe(true);
    expect(host.classList.contains('move-nav-menu-host--open')).toBe(true);
    bar.menuButton?.click();
    expect(host.classList.contains('move-nav-menu-host--open')).toBe(false);

    bar.openMenu();
    bar.dockMenu(null);
    expect(bar.menu?.parentElement).toBe(bar.el);
    expect(bar.menu?.classList.contains('move-nav-menu--panel')).toBe(false);
    expect(host.classList.contains('move-nav-menu-host--open')).toBe(false);
  });

  it('stays open on a click elsewhere while docked, and closes on one as a popup', () => {
    const bar = createMoveNavBar({ menuItems: [{ label: 'Flip board', icon: '<svg></svg>' }] });
    const host = document.createElement('div');
    const elsewhere = document.createElement('div');
    document.body.append(host, bar.el, elsewhere);

    bar.dockMenu(host);
    bar.openMenu();
    pointerdown(elsewhere);
    expect(bar.isMenuOpen()).toBe(true);
    key({ key: 'Escape' });
    expect(bar.isMenuOpen()).toBe(false);

    bar.dockMenu(null);
    bar.openMenu();
    pointerdown(bar.menu as HTMLElement);
    expect(bar.isMenuOpen()).toBe(true);
    pointerdown(elsewhere);
    expect(bar.isMenuOpen()).toBe(false);
  });

  it('closes after a row runs while docked', () => {
    const onClick = vi.fn();
    const bar = createMoveNavBar({
      menuItems: [{ label: 'Flip board', icon: '<svg></svg>', onClick }],
    });
    const host = document.createElement('div');
    document.body.append(host, bar.el);
    bar.dockMenu(host);
    bar.openMenu();
    host.querySelector<HTMLButtonElement>('.move-nav-menu__item')?.click();
    expect(onClick).toHaveBeenCalledOnce();
    expect(bar.isMenuOpen()).toBe(false);
    expect(host.classList.contains('move-nav-menu-host--open')).toBe(false);
  });

  it('styles the docked menu as the moves box section, above the retro footer', () => {
    const css = readFileSync('src/review/review-shell.css', 'utf8');
    // The last block for a selector: the footer's positioning rule follows an
    // earlier one that only lays out its children.
    const block = (selector: string) => {
      const start = css.lastIndexOf(`${selector} {`);
      expect(start, selector).toBeGreaterThan(-1);
      return css.slice(start, css.indexOf('}', start));
    };
    const panel = block('.review-rail-mainwrap > .move-nav-menu.move-nav-menu--panel');
    expect(panel).toContain('position: relative');
    expect(panel).toContain('inset: auto');
    expect(panel).toContain('z-index: 8');
    expect(panel).toContain('box-shadow: none');
    // The explorer's 40% cap would cut the menu to two rows on a short board.
    expect(
      block('.review-shell__right .review-rail-mainwrap > .move-nav-menu.move-nav-menu--panel'),
    ).toContain('max-height: 100%');
    expect(block('.review-rail-footer')).toContain('z-index: 7');
    expect(
      block(
        '.review-rail-mainwrap.move-nav-menu-host--open > .review-rail-overlay:not(.move-nav-menu)',
      ),
    ).toContain('display: none');
  });
});
