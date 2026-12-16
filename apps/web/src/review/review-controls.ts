// The review pages' playback bar: the shared move-nav bar (move-nav-bar.ts,
// #523) under the move list, its ☰ menu opening UPWARD over the list
// (lichess). Every per-variant review, study, analysis board and finished
// broadcast board draws this one bar; only the menu rows differ.
//
// Every control here is live. Placeholder affordances were removed 2026-07-23
// (two disabled toolbar buttons + four muted menu rows); the bar advertises only
// what it can do, and a new entry arrives together with its implementation.

import { t } from '../i18n/catalog.js';
import { menuGlyphMarkup } from '../menu-glyph.js';
import { createMoveNavBar, type MoveNavMenuItem } from '../move-nav-bar.js';
import { gearIconSvg } from '../theme.js';
import { explorerOpenPreferred, setExplorerOpenPreferred } from './explorer-pref.js';
import {
  hasReviewSettings,
  openReviewSettingsDialog,
  type ReviewSettingsSection,
} from './review-settings-dialog.js';

export type ReviewMenuItem = MoveNavMenuItem;

export type ReviewControlsOptions = {
  /** Removes the page-wide listeners (Escape, outside click) on teardown. */
  signal?: AbortSignal;
  onFirst(): void;
  onPrevious(): void;
  onNext(): void;
  onLast(): void;
  /** Menu rows (2-col grid). Flip leads. */
  menuItems: ReviewMenuItem[];
  /** The opening book, its own toggle button at the left of the bar (#1288).
   *  Omitted on surfaces with no corpus behind them, which then show no book
   *  button. The book starts CLOSED unless the reader left it open last time
   *  (#534, explorer-pref.ts); this is called with that remembered state while
   *  the bar is built. */
  onToggleExplorer?(open: boolean): void;
  /** The label of a pane that is not an opening book (banqi's tablebase).
   *  Setting it drops the bar button: the pane is a ☰ row instead, on desktop
   *  and in the phone Tools sheet. Unset, the pane is "Opening explorer". */
  explorerLabel?: string;
  /** The settings dialog's sections (#1290): engine display, move list, board.
   *  With any setting in them, a gear in the ☰ header opens the dialog; with
   *  none, there is no gear. */
  settings?: ReviewSettingsSection[];
  /** A block under the ☰ rows (the Replay mode buttons, review-autoplay.ts). */
  menuContent?: HTMLElement;
  /** Fires when the ☰ menu opens or closes, by any route. */
  onMenuToggle?(open: boolean): void;
};

export type ReviewControls = {
  el: HTMLElement;
  setBounds(state: { atStart: boolean; atEnd: boolean }): void;
  /** The page's tools: the ☰ rows plus the book or tablebase toggle (the
   *  bar shows an opening book as its own button rather than a row; the
   *  phone Tools sheet lists them all). */
  menuItems: readonly ReviewMenuItem[];
  /** Moves the ☰ menu into `host` as a panel section, or back into the bar as
   *  a popup with null (createReviewScaffold docks it in the move-list column
   *  on wide screens, #1290). */
  dockMenu(host: HTMLElement | null): void;
  closeMenu(): void;
};

export function createReviewControls(opts: ReviewControlsOptions): ReviewControls {
  const menuItems = [...opts.menuItems];
  const onToggleExplorer = opts.onToggleExplorer;
  let explorerOpen = explorerOpenPreferred();
  // A pane that is not an opening book (banqi's tablebase) gets no bar
  // button: that column is for opening books only (decided 2026-12-02). It
  // is a ☰ row instead, after Flip, on desktop and in the phone Tools sheet.
  const bookButton = onToggleExplorer !== undefined && opts.explorerLabel === undefined;
  const label = opts.explorerLabel ?? t('underboard.explorer');
  let syncButton = () => {};
  const toggle = () => {
    explorerOpen = !explorerOpen;
    setExplorerOpenPreferred(explorerOpen);
    syncButton();
    onToggleExplorer?.(explorerOpen);
  };
  const explorerRow: ReviewMenuItem | null = onToggleExplorer
    ? {
        label,
        icon: bookButton ? REVIEW_MENU_ICONS.book : REVIEW_MENU_ICONS.tablebase,
        pressed: () => explorerOpen,
        onClick: toggle,
      }
    : null;
  const barMenuItems = [...opts.menuItems];
  if (explorerRow && !bookButton)
    barMenuItems.splice(Math.min(1, barMenuItems.length), 0, explorerRow);
  const settings = opts.settings ?? [];
  let closeMenu = () => {};
  const gear = hasReviewSettings(settings) ? document.createElement('button') : null;
  if (gear) {
    gear.type = 'button';
    gear.dataset.reviewSettingsOpen = '';
    gear.title = t('review.settingsTitle');
    gear.setAttribute('aria-label', t('review.settingsTitle'));
    gear.setAttribute('aria-haspopup', 'dialog');
    gear.innerHTML = gearIconSvg(18);
    gear.addEventListener('click', () => {
      closeMenu();
      openReviewSettingsDialog(settings);
    });
  }
  const bar = createMoveNavBar({
    className: 'review-controls',
    menuPlacement: 'up',
    menuTitle: t('review.analysisBoard'),
    ...(gear ? { menuHeaderAction: gear } : {}),
    menuItems: barMenuItems,
    ...(opts.menuContent ? { menuContent: opts.menuContent } : {}),
    ...(opts.onMenuToggle ? { onMenuToggle: opts.onMenuToggle } : {}),
    onFirst: opts.onFirst,
    onPrev: opts.onPrevious,
    onNext: opts.onNext,
    onLast: opts.onLast,
    ...(opts.signal ? { signal: opts.signal } : {}),
  });
  closeMenu = bar.closeMenu;
  if (bookButton) {
    // Its own column at the left of the bar, not a ☰ row: the book is the
    // tool a reader reaches for most, so it is one tap away.
    const book = document.createElement('button');
    book.type = 'button';
    book.className = 'move-nav-bar__button move-nav-bar__toggle';
    book.dataset.reviewExplorer = '';
    book.title = label;
    book.setAttribute('aria-label', label);
    book.innerHTML = REVIEW_MENU_ICONS.book;
    syncButton = () => {
      book.setAttribute('aria-pressed', String(explorerOpen));
      book.classList.toggle('move-nav-bar__toggle--on', explorerOpen);
    };
    book.addEventListener('click', toggle);
    bar.el.prepend(book);
    bar.el.classList.add('move-nav-bar--with-toggle');
    syncButton();
  }
  if (explorerRow) {
    // The phone Tools sheet has no bar column, so it lists the pane as a row
    // right after Flip, sharing the button's state.
    menuItems.splice(Math.min(1, menuItems.length), 0, explorerRow);
    onToggleExplorer?.(explorerOpen);
  }
  const dockMenu = (host: HTMLElement | null) => {
    // Docked, the menu is a section of the moves box under the explorer's
    // rules (review-shell.css .review-rail-overlay): capped, scrolling, and
    // the list flexes into the rest.
    bar.menu?.classList.toggle('review-rail-overlay', host !== null);
    bar.dockMenu(host);
  };
  return {
    el: bar.el,
    setBounds: bar.setBounds,
    menuItems,
    dockMenu,
    closeMenu: () => bar.closeMenu(),
  };
}

/** Icon set for the menu items, so callers don't hand-write SVG. One entry per
 *  item that EXISTS — the editor/learn/continue/settings icons were dropped with
 *  their placeholder menu entries on 2026-07-23. */
export const REVIEW_MENU_ICONS = {
  // The opening book: a generated open book (menu-glyph.ts).
  get book(): string {
    return menuGlyphMarkup('explorer');
  },
  // An endgame tablebase, not an opening book (#1288).
  get tablebase(): string {
    return menuGlyphMarkup('tablebase');
  },
  // An arrow: the engine's best-move arrows on the board (#1285).
  get arrows(): string {
    return menuGlyphMarkup('arrows');
  },
  get flip(): string {
    return menuGlyphMarkup('flip');
  },
  get study(): string {
    return menuGlyphMarkup('study');
  },
  get clear(): string {
    return menuGlyphMarkup('clear');
  },
  // An eye: what the board is showing you, as against what was on it.
  get reveal(): string {
    return menuGlyphMarkup('reveal');
  },
  // A magnifier: take this position somewhere it can be studied further.
  get analyse(): string {
    return menuGlyphMarkup('analyse');
  },
  // A pencil: edit the position itself, not the moves.
  get editor(): string {
    return menuGlyphMarkup('editor');
  },
  // Crossed arrows: shuffle the hidden tiles into a new deal.
  get newDeal(): string {
    return menuGlyphMarkup('deal');
  },
  // An i in a circle: the phone review's Game info sheet (#619).
  get info(): string {
    return menuGlyphMarkup('info');
  },
  // A gauge: the phone review's Engine analysis row (#619), the analysis
  // board's engine mark (analysis-phone-bar.ts).
  get engine(): string {
    return menuGlyphMarkup('gauge');
  },
  // A bullseye: play this position out against the computer, as against
  // the gauge, which reads the engine's verdict on it.
  get practice(): string {
    return menuGlyphMarkup('practice');
  },
  // A pin: this facing stays put, as against the arrows of a one-off flip.
  get pinView(): string {
    return menuGlyphMarkup('pin');
  },
} as const;
