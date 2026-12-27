import './game-shell.css';
// The table always carries a .hidden-pool slot; this is what hides an empty one.
import './hidden-pool-panel.css';
import { t } from './i18n/catalog.js';
import { createMoveNavBar, syncMoveNavMenu } from './move-nav-bar.js';
import {
  REPLAY_ICON_ANALYSIS,
  REPLAY_ICON_FLIP,
  REPLAY_ICON_INFO,
  REPLAY_ICON_NEW_GAME,
  REPLAY_ICON_REVEAL,
} from './replay-icons.js';

export type GameTableRefs = {
  actionSection: HTMLElement;
  actionStatus: HTMLDivElement;
  capturesBottom: HTMLDivElement;
  capturesTop: HTMLDivElement;
  clockBottom: HTMLDivElement;
  clockNote: HTMLParagraphElement;
  clockTop: HTMLDivElement;
  gameControls: HTMLDivElement;
  gameControlsSection: HTMLElement;
  /** The flip variants' "still face-down" pool (hidden-pool-panel.ts); empty elsewhere.
   *  It carries no label of its own: the panel's visible caption names it, and
   *  a fixed label put "Pieces still face-down" in every room (Go, chess). */
  hiddenPool: HTMLDivElement;
  moveList: HTMLOListElement;
  movesRoot: HTMLDivElement;
  playerBottom: HTMLDivElement;
  playerTop: HTMLDivElement;
  replayControls: NodeListOf<HTMLButtonElement>;
  replayControlsRoot: HTMLDivElement;
  replayMeta: HTMLParagraphElement;
  roomActions: HTMLDivElement;
};

export type GameTable = {
  el: HTMLElement;
  refs: GameTableRefs;
};

/**
 * The element that scrolls a move list: the room table's wrapper (it also holds
 * the result block that follows the list), else the list itself (replay and
 * review panels, where the list scrolls on its own).
 */
export function moveListScroller(list: HTMLElement): HTMLElement {
  const wrapper = list.parentElement;
  return wrapper?.classList.contains('game-table-moves') ? wrapper : list;
}

/**
 * Scroll offsets that centre `target` in `scroller` on both axes. The room's
 * move window scrolls vertically beside the board and, on a phone (600px and
 * under, live-review.css), sideways as a one-line strip under it; whichever axis
 * does not overflow is clamped back to 0 by the browser.
 */
export function centeredScrollOffsets(
  scroller: { scrollTop: number; scrollLeft: number; clientHeight: number; clientWidth: number },
  scrollerRect: Pick<DOMRect, 'top' | 'left'>,
  targetRect: Pick<DOMRect, 'top' | 'left' | 'height' | 'width'>,
): { top: number; left: number } {
  const dy = targetRect.top - scrollerRect.top - (scroller.clientHeight - targetRect.height) / 2;
  const dx = targetRect.left - scrollerRect.left - (scroller.clientWidth - targetRect.width) / 2;
  return {
    top: Math.max(0, scroller.scrollTop + dy),
    left: Math.max(0, scroller.scrollLeft + dx),
  };
}

/** Follow the latest move: the end of the list on both axes (see above). */
export function scrollMoveListToEnd(scroller: HTMLElement): void {
  scroller.scrollTop = scroller.scrollHeight;
  scroller.scrollLeft = scroller.scrollWidth;
}

/**
 * Points the bar menu's Analyse row at the review page, or hides it (null) while
 * the game is still being played. `anchor` is any element inside the console.
 */
export function setReplayAnalysisHref(
  anchor: HTMLElement,
  href: string | null,
  label?: string,
): void {
  const link = anchor
    .closest('.game-console')
    ?.querySelector<HTMLAnchorElement>('[data-replay-analysis]');
  if (!link) return;
  if (label) link.dataset.analysisLabel = label;
  else delete link.dataset.analysisLabel;
  const hidden = href === null;
  if (href !== null && link.getAttribute('href') !== href) link.href = href;
  if (link.hidden === hidden) return;
  link.hidden = hidden;
  syncMoveNavMenu(link);
}

/**
 * Shows the bar menu's Flip row and runs `onFlip` on press, or hides it (null)
 * for a room whose board cannot flip. `anchor` is any element in the console.
 */
export function setReplayFlipHandler(anchor: HTMLElement, onFlip: (() => void) | null): void {
  const button = anchor
    .closest('.game-console')
    ?.querySelector<HTMLButtonElement>('[data-replay-flip]');
  if (!button) return;
  button.hidden = onFlip === null;
  button.onclick = onFlip;
  syncMoveNavMenu(button);
}

/**
 * Shows the bar menu's New game row while a bot game is being played, and runs
 * `onNewGame` on press; null hides it.
 */
export function setNewGameHandler(anchor: HTMLElement, onNewGame: (() => void) | null): void {
  const button = anchor
    .closest('.game-console')
    ?.querySelector<HTMLButtonElement>('[data-new-game]');
  if (!button) return;
  button.onclick = onNewGame;
  if (button.hidden === (onNewGame === null)) return;
  button.hidden = onNewGame === null;
  syncMoveNavMenu(button);
}

/** Banqi-only opt-in final board. Other rooms leave this menu row hidden. */
export function setReplayRevealControl(
  anchor: HTMLElement,
  control: {
    label: string;
    disabled: boolean;
    pressed: boolean;
    onClick(): void;
  } | null,
): void {
  const button = anchor
    .closest('.game-console')
    ?.querySelector<HTMLButtonElement>('[data-replay-reveal]');
  if (!button) return;
  button.hidden = !control;
  button.disabled = control?.disabled ?? true;
  button.dataset.revealLabel = control?.label ?? '';
  button.dataset.revealPressed = String(control?.pressed ?? false);
  button.onclick = control?.onClick ?? null;
  syncMoveNavMenu(button);
}

/**
 * Shows the bar menu's game info and chat row and runs `onOpen` on press, or
 * hides it (null) where the card and chat sit on the page (wider screens).
 */
export function setRoomInfoHandler(anchor: HTMLElement, onOpen: (() => void) | null): void {
  const button = anchor
    .closest('.game-console')
    ?.querySelector<HTMLButtonElement>('[data-room-info]');
  if (!button) return;
  button.hidden = onOpen === null;
  button.onclick = onOpen;
  syncMoveNavMenu(button);
}

/** The flip shortcut: a bare `f` outside text inputs, as on the review pages. */
export function isFlipShortcut(event: KeyboardEvent): boolean {
  if (event.metaKey || event.ctrlKey || event.altKey) return false;
  if (event.key !== 'f' && event.key !== 'F') return false;
  const target = event.target;
  if (target instanceof HTMLElement) {
    if (target.isContentEditable) return false;
    if (target.closest('input, textarea, select, [contenteditable="true"]')) return false;
  }
  return true;
}

/**
 * The shared right-column game table used by live rooms and Mistboard TV.
 * Behavior stays route-owned, while the player rows, replay controls, move
 * region, actions, clocks, and captures keep one DOM contract and one CSS skin.
 */
export function createGameTable(opts: { navMenu?: boolean } = {}): GameTable {
  const el = document.createElement('section');
  el.className = 'panel-section game-console';
  el.innerHTML = `
    <div data-captures-top class="captures-strip captures-strip-top rail-material" aria-label="Pieces captured by the top side"></div>
    <div data-clock-top class="clocks clock-slot"></div>
    <div class="round-table__box">
      <div data-player-top class="round-table__player round-table__player--top"></div>
      <div class="replay-console">
        <div data-replay-controls></div>
        <div data-game-table-moves class="game-table-moves">
          <ol data-move-list class="move-list"></ol>
          <div data-game-result class="game-result" hidden></div>
        </div>
        <p data-replay-meta class="replay-meta" hidden>Live</p>
      </div>
      <div data-action-section class="round-table__row" hidden>
        <div data-action-status class="action-status"></div>
      </div>
      <div class="round-table__row">
        <div data-room-actions class="room-actions"></div>
      </div>
      <div data-game-controls-section class="round-table__row" hidden>
        <div data-game-controls class="game-controls"></div>
      </div>
      <div data-player-bottom class="round-table__player round-table__player--bottom"></div>
    </div>
    <div data-clock-bottom class="clocks clock-slot"></div>
    <div data-captures class="captures-strip captures-strip-bottom rail-material" aria-label="Pieces captured by the bottom side"></div>
    <div data-hidden-pool class="hidden-pool"></div>
    <p data-clocks-note class="clocks-pregame-note" hidden></p>
  `;

  // The shared move-nav bar (#523): first / prev / next / last / ☰, the last
  // glowing while scrubbed back from the live position. The ☰ holds Flip (shown
  // once a room that can flip its board wires it, setReplayFlipHandler) and
  // Analyse (shown once the game is finished, setReplayAnalysisHref: no analysis
  // while a game is being played). TV has neither, so it drops the ☰.
  const bar = createMoveNavBar({
    liveGlow: true,
    menuPlacement: 'down',
    menu: opts.navMenu !== false,
    menuItems: [
      {
        label: () =>
          el.querySelector<HTMLElement>('[data-replay-reveal]')?.dataset.revealLabel ?? '',
        icon: REPLAY_ICON_REVEAL,
        pressed: () =>
          el.querySelector<HTMLElement>('[data-replay-reveal]')?.dataset.revealPressed === 'true',
        dataset: { replayReveal: '' },
        hidden: true,
      },
      {
        label: t('review.flipBoard'),
        icon: REPLAY_ICON_FLIP,
        dataset: { replayFlip: '' },
        hidden: true,
      },
      {
        label: t('live.newGame'),
        icon: REPLAY_ICON_NEW_GAME,
        dataset: { newGame: '' },
        hidden: true,
      },
      {
        label: () =>
          el.querySelector<HTMLElement>('[data-replay-analysis]')?.dataset.analysisLabel ??
          t('live.reviewThisMove'),
        icon: REPLAY_ICON_ANALYSIS,
        href: '',
        dataset: { replayAnalysis: '' },
        hidden: true,
      },
      {
        // Phone room only (live-layout.ts): the game card and chat leave the
        // page for a sheet so the room fits one screen.
        label: t('live.roomInfo'),
        icon: REPLAY_ICON_INFO,
        dataset: { roomInfo: '' },
        hidden: true,
      },
    ],
  });
  bar.el.dataset.replayControls = '';
  el.querySelector('[data-replay-controls]')?.replaceWith(bar.el);

  const refs = {
    actionSection: el.querySelector<HTMLElement>('[data-action-section]'),
    actionStatus: el.querySelector<HTMLDivElement>('[data-action-status]'),
    capturesBottom: el.querySelector<HTMLDivElement>('[data-captures]'),
    capturesTop: el.querySelector<HTMLDivElement>('[data-captures-top]'),
    clockBottom: el.querySelector<HTMLDivElement>('[data-clock-bottom]'),
    clockNote: el.querySelector<HTMLParagraphElement>('[data-clocks-note]'),
    clockTop: el.querySelector<HTMLDivElement>('[data-clock-top]'),
    gameControls: el.querySelector<HTMLDivElement>('[data-game-controls]'),
    gameControlsSection: el.querySelector<HTMLElement>('[data-game-controls-section]'),
    hiddenPool: el.querySelector<HTMLDivElement>('[data-hidden-pool]'),
    moveList: el.querySelector<HTMLOListElement>('[data-move-list]'),
    movesRoot: el.querySelector<HTMLDivElement>('[data-game-table-moves]'),
    playerBottom: el.querySelector<HTMLDivElement>('[data-player-bottom]'),
    playerTop: el.querySelector<HTMLDivElement>('[data-player-top]'),
    replayControls: el.querySelectorAll<HTMLButtonElement>('[data-replay]'),
    replayControlsRoot: el.querySelector<HTMLDivElement>('[data-replay-controls]'),
    replayMeta: el.querySelector<HTMLParagraphElement>('[data-replay-meta]'),
    roomActions: el.querySelector<HTMLDivElement>('[data-room-actions]'),
  };

  for (const [name, node] of Object.entries(refs)) {
    if (!node || ('length' in node && node.length === 0)) {
      throw new Error(`missing game table region: ${name}`);
    }
  }

  return { el, refs: refs as GameTableRefs };
}
