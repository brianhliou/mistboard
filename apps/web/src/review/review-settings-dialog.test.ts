// #1290: the board menu opens in the move-list column on wide screens, and its
// settings open in a centred dialog from a gear in the menu header.

import type { XiangqiMove } from '@mistboard/game';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { boardCoordinatesEnabled } from '../display-preferences.js';
import { setBoardCoordinatesPreference } from '../theme.js';
import { createReviewControls } from './review-controls.js';
import {
  hasReviewSettings,
  openReviewSettingsDialog,
  type ReviewSettingsSection,
} from './review-settings-dialog.js';
import { mountXiangqiReview } from './xiangqi-review.js';

// happy-dom here has no window.localStorage; preferences are written through it.
function installMemoryLocalStorage(): void {
  const values = new Map<string, string>();
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      get length() {
        return values.size;
      },
      clear: () => values.clear(),
      getItem: (key: string) => values.get(key) ?? null,
      key: (index: number) => Array.from(values.keys())[index] ?? null,
      removeItem: (key: string) => {
        values.delete(key);
      },
      setItem: (key: string, value: string) => {
        values.set(key, String(value));
      },
    } as Storage,
  });
}

beforeEach(() => {
  installMemoryLocalStorage();
});

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
  setBoardCoordinatesPreference(true);
});

const PLAYED: XiangqiMove[] = [
  { from: 'b3', to: 'e3' },
  { from: 'h8', to: 'e8' },
];

function sections(onArrows = vi.fn()): ReviewSettingsSection[] {
  return [
    {
      title: 'Engine display',
      settings: [
        { id: 'engine-arrows', label: 'Best move arrows', checked: () => true, onChange: onArrows },
      ],
    },
    { title: 'Move list', settings: [] },
    {
      title: 'Board',
      settings: [
        { id: 'coordinates', label: 'Coordinates', checked: () => false, onChange: vi.fn() },
      ],
    },
  ];
}

const dialog = () => document.querySelector<HTMLDialogElement>('dialog[data-review-settings]');

describe('review settings dialog', () => {
  it('shows one group per section that has settings, each checkbox at its current value', () => {
    openReviewSettingsDialog(sections());
    const open = dialog();
    expect(open?.open).toBe(true);
    expect(open?.querySelector('h2')?.textContent).toBe('Settings');
    const legends = [...(open?.querySelectorAll('legend') ?? [])].map((el) => el.textContent);
    expect(legends).toEqual(['Engine display', 'Board']);
    const rows = [...(open?.querySelectorAll<HTMLElement>('[data-review-setting]') ?? [])];
    expect(rows.map((row) => [row.dataset.reviewSetting, row.textContent])).toEqual([
      ['engine-arrows', 'Best move arrows'],
      ['coordinates', 'Coordinates'],
    ]);
    expect(rows.map((row) => row.querySelector('input')?.checked)).toEqual([true, false]);
  });

  it('applies a change at once and is gone after Done', () => {
    const onArrows = vi.fn();
    openReviewSettingsDialog(sections(onArrows));
    const input = dialog()?.querySelector<HTMLInputElement>(
      '[data-review-setting="engine-arrows"] input',
    );
    input?.click();
    expect(onArrows).toHaveBeenCalledWith(false);
    dialog()?.querySelector<HTMLButtonElement>('.confirm-dialog-confirm')?.click();
    expect(dialog()).toBeNull();
  });

  it('keeps one dialog when opened twice', () => {
    openReviewSettingsDialog(sections());
    openReviewSettingsDialog(sections());
    expect(document.querySelectorAll('dialog[data-review-settings]')).toHaveLength(1);
  });

  it('has nothing to show when every section is empty', () => {
    expect(hasReviewSettings([{ title: 'Move list', settings: [] }])).toBe(false);
    expect(hasReviewSettings(sections())).toBe(true);
  });
});

describe('review controls settings gear', () => {
  const controls = (settings?: ReviewSettingsSection[]) =>
    createReviewControls({
      onFirst: vi.fn(),
      onPrevious: vi.fn(),
      onNext: vi.fn(),
      onLast: vi.fn(),
      menuItems: [{ label: 'Flip board', icon: '<svg></svg>', onClick: vi.fn() }],
      ...(settings ? { settings } : {}),
    });

  it('sits in the menu header only when there are settings', () => {
    expect(controls().el.querySelector('[data-review-settings-open]')).toBeNull();
    expect(
      controls([{ title: 'Move list', settings: [] }]).el.querySelector(
        '[data-review-settings-open]',
      ),
    ).toBeNull();
    const gear = controls(sections()).el.querySelector<HTMLButtonElement>(
      '.move-nav-menu__header [data-review-settings-open]',
    );
    expect(gear?.getAttribute('aria-label')).toBe('Settings');
    expect(gear?.querySelector('svg')).not.toBeNull();
  });

  it('closes the menu and opens the dialog', () => {
    const c = controls(sections());
    document.body.append(c.el);
    c.el.querySelector<HTMLButtonElement>('.move-nav-bar__menu-button')?.click();
    const menu = c.el.querySelector<HTMLElement>('.move-nav-menu');
    expect(menu?.hidden).toBe(false);
    c.el.querySelector<HTMLButtonElement>('[data-review-settings-open]')?.click();
    expect(menu?.hidden).toBe(true);
    expect(dialog()?.open).toBe(true);
  });

  it('docks the menu as a moves box section', () => {
    const c = controls(sections());
    const host = document.createElement('div');
    document.body.append(host, c.el);
    const menu = c.el.querySelector<HTMLElement>('.move-nav-menu');
    c.dockMenu(host);
    expect(menu?.parentElement).toBe(host);
    expect(menu?.classList.contains('review-rail-overlay')).toBe(true);
    c.dockMenu(null);
    expect(menu?.parentElement).toBe(c.el);
    expect(menu?.classList.contains('review-rail-overlay')).toBe(false);
  });
});

describe('review board menu placement', () => {
  function stubWide(wide: boolean): void {
    vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => {
      const media = new EventTarget() as MediaQueryList;
      const matches = query.includes('min-width') ? wide : !wide;
      Object.defineProperty(media, 'matches', { value: matches, writable: true });
      return media;
    });
  }

  function mount(): HTMLElement {
    const root = document.createElement('div');
    document.body.append(root);
    mountXiangqiReview(root, {
      ariaLabel: 'Review',
      title: 'Review',
      summary: '',
      moves: PLAYED,
      analysis: null,
    });
    return root;
  }

  it('opens in the move-list column beside the board', () => {
    stubWide(true);
    const root = mount();
    const wrap = root.querySelector<HTMLElement>('.review-rail-mainwrap');
    const menu = root.querySelector<HTMLElement>('.move-nav-menu');
    expect(menu?.parentElement).toBe(wrap);
    expect(menu?.classList.contains('move-nav-menu--panel')).toBe(true);
    expect(root.querySelector('.review-controls .move-nav-menu')).toBeNull();
    root.querySelector<HTMLButtonElement>('.move-nav-bar__menu-button')?.click();
    expect(wrap?.classList.contains('move-nav-menu-host--open')).toBe(true);
  });

  it('stays the bar popup on a phone', () => {
    stubWide(false);
    const root = mount();
    expect(root.querySelector('.review-controls > .move-nav-menu')).not.toBeNull();
    expect(root.querySelector('.review-rail-mainwrap > .move-nav-menu')).toBeNull();
  });

  it('sets board coordinates from the dialog', () => {
    stubWide(true);
    setBoardCoordinatesPreference(true);
    const root = mount();
    root.querySelector<HTMLButtonElement>('[data-review-settings-open]')?.click();
    const input = dialog()?.querySelector<HTMLInputElement>(
      '[data-review-setting="coordinates"] input',
    );
    expect(input?.checked).toBe(true);
    input?.click();
    expect(boardCoordinatesEnabled()).toBe(false);
  });
});
