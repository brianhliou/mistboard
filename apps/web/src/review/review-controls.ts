// The review pages' playback bar: the shared move-nav bar (move-nav-bar.ts,
// #523) under the move list, its ☰ menu opening UPWARD over the list
// (lichess). Every per-variant review, study, analysis board and finished
// broadcast board draws this one bar; only the menu rows differ.
//
// Every control here is live. Placeholder affordances were removed 2026-07-23
// (two disabled toolbar buttons + four muted menu rows); the bar advertises only
// what it can do, and a new entry arrives together with its implementation.

import { BookOpenText, createElement, Database, MoveUpRight } from 'lucide';
import { t } from '../i18n/catalog.js';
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
  return { el: bar.el, setBounds: bar.setBounds, menuItems, dockMenu };
}

function lucideMarkup(icon: Parameters<typeof createElement>[0]): string {
  if (typeof document === 'undefined') return '';
  const svg = createElement(icon);
  svg.setAttribute('width', '20');
  svg.setAttribute('height', '20');
  svg.setAttribute('aria-hidden', 'true');
  return svg.outerHTML;
}

/** Icon set for the menu items, so callers don't hand-write SVG. One entry per
 *  item that EXISTS — the editor/learn/continue/settings icons were dropped with
 *  their placeholder menu entries on 2026-07-23. */
export const REVIEW_MENU_ICONS = {
  // The opening book (Lucide BookOpenText, designer-drawn, MIT).
  get book(): string {
    return lucideMarkup(BookOpenText);
  },
  // An endgame tablebase, not an opening book (Lucide Database, MIT; #1288).
  get tablebase(): string {
    return lucideMarkup(Database);
  },
  // An arrow: the engine's best-move arrows on the board (Lucide MoveUpRight,
  // MIT; #1285).
  get arrows(): string {
    return lucideMarkup(MoveUpRight);
  },
  flip: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 0 1 15-6.7L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-15 6.7L3 16"/><path d="M3 21v-5h5"/></svg>',
  study:
    '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="8" height="8" rx="1"/><rect x="13" y="3" width="8" height="8" rx="1"/><rect x="3" y="13" width="8" height="8" rx="1"/><rect x="13" y="13" width="8" height="8" rx="1"/></svg>',
  clear:
    '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M6 6v14a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V6"/></svg>',
  // An eye: what the board is showing you, as against what was on it.
  reveal:
    '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>',
  // A magnifier: take this position somewhere it can be studied further.
  analyse:
    '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/></svg>',
  // A pencil: edit the position itself, not the moves.
  editor:
    '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>',
  // Crossed arrows: shuffle the hidden tiles into a new deal.
  newDeal:
    '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 3h5v5"/><path d="M4 20 21 3"/><path d="M21 16v5h-5"/><path d="m15 15 6 6"/><path d="m4 4 5 5"/></svg>',
  // An i in a circle: the phone review's Game info sheet (#619).
  info: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>',
  // A gauge: the phone review's Engine analysis row (#619), the analysis
  // board's engine mark (analysis-phone-bar.ts).
  engine:
    '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 17a8 8 0 1 1 16 0"/><path d="m12 17 4-5"/></svg>',
  // A pin: this facing stays put, as against the arrows of a one-off flip.
  pinView:
    '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 17v5"/><path d="M9 10.8V4h6v6.8l2 3.2H7Z"/></svg>',
} as const;
