// The finished-game end of the room's right column, shared by BOTH room stacks
// (the chess/fog shell: live-render.ts + live-room-actions.ts; the tenant shell:
// variant-tenant/room-chrome.ts) so the two cannot drift apart.
//
// Lichess round anatomy: the result (score + how it ended) sits at the END of
// the move list and scrolls with the moves, while the actions stay pinned below
// the list, full width, the rematch first and largest.
//
//   Rematch        seated players only: the same opponent again (a PvP rematch
//                  offer, or a fresh game against the same bot, sides swapped)
//   Review game    everyone; second, an accent outline under the filled
//                  rematch (#1235)
//   New opponent   seated players only: the play dialog, same variant, as
//   / New game     Find opponent after a PvP game ("New opponent") or as the
//                  bot picker after a bot game ("New game": the dialog offers
//                  the same bot and settings, so "opponent" read oddly; lichess
//                  labels its post-AI-game button the same way)
//   Challenge a friend
//                  seated players after a bot or PvP game, a row like the two
//                  above it: it is the one post-game action that brings a new
//                  human onto the site (postgame-invite.ts). Added after PvP
//                  games 2026-11-07: a player who just beat a stranger is as
//                  likely to want a friend next as one who beat the bot
//
// Every action reports a `postgame_action` event, so which of these earns its
// place is a PostHog read rather than a guess. "Play again by correspondence"
// (#606) sat between Review game and New opponent until it was removed on
// 2026-11-25.
//
// Ladder step split (#1432, ladder-step-split.ts): after a seated win with a
// stronger ladder rung above, the control arm shows "Challenge <next bot>"
// under the rematch on the phone sheet only (desktop shows none, decided
// 2026-12-07). The test arm puts it first, filled, on the phone sheet, with
// the rematch right under it as an outline; desktop stays as on main in both
// arms (decided 2026-12-14, #1433). Without a
// next-bot button (loss, draw, PvP, top rung) both arms are identical.
import { track } from './analytics.js';
import { t } from './i18n/catalog.js';
import { localizedHref } from './i18n/locale.js';
import { ladderStepArm } from './ladder-step-split.js';
import { landingPlayDeepLinkAccepts } from './landing-play.js';
import { PHONE_ROOM_QUERY } from './live-room-sheet.js';
import { postGameInviteButton } from './postgame-invite.js';
import {
  fetchRivalryScore,
  type RivalryScoreOnly,
  rivalryHref,
  rivalryViewerLine,
} from './rivalry-link.js';

export type GameResultLines = {
  /** '1-0' / '0-1' / '½-½' for two-seat games; null where a score means nothing. */
  score: string | null;
  summary: string;
  /** Hover text for the summary: detail kept off it so it stays one line. */
  title?: string | null;
  /** A second, quieter line under the summary (Go's point count). The phone
   *  move strip has no room for it; the post-game sheet shows it. */
  detail?: string | null;
  /** A seated player's account and the opponent's, after a PvP game between
   *  two accounts: the subtitle then reads "You lead Ana 13 : 9" and links to
   *  the rivalry page (#1428). Null or absent anywhere else. */
  rivalry?: { handle: string; other: string } | null;
};

// The score read once per pair and room, so the room's frequent re-renders and
// its rematch offers never refetch it. The wait lets the server write the game
// that just ended before the count is read.
const RIVALRY_READ_DELAY_MS = 1500;
const rivalryReads = new Map<string, Promise<RivalryScoreOnly | null>>();
let rivalryLoader: (handle: string, other: string) => Promise<RivalryScoreOnly | null> =
  fetchRivalryScore;
let rivalryDelayMs = RIVALRY_READ_DELAY_MS;

/** Tests only: swap the score read and its wait. */
export function setRivalryScoreLoaderForTest(
  loader: ((handle: string, other: string) => Promise<RivalryScoreOnly | null>) | null,
  delayMs = 0,
): void {
  rivalryReads.clear();
  rivalryLoader = loader ?? fetchRivalryScore;
  rivalryDelayMs = loader ? delayMs : RIVALRY_READ_DELAY_MS;
}

function readRivalry(handle: string, other: string, key: string): Promise<RivalryScoreOnly | null> {
  let read = rivalryReads.get(key);
  if (!read) {
    read = new Promise<void>((resolve) => setTimeout(resolve, rivalryDelayMs)).then(() =>
      rivalryLoader(handle, other),
    );
    rivalryReads.set(key, read);
  }
  return read;
}

// Adds the rivalry subtitle once its score lands, if the result on screen is
// still the one it was read for.
async function appendRivalryLine(
  anchor: HTMLElement,
  el: HTMLElement,
  key: string,
  pair: { handle: string; other: string },
): Promise<void> {
  const room = window.location.pathname;
  const rivalry = await readRivalry(
    pair.handle,
    pair.other,
    `${room}|${pair.handle}|${pair.other}`,
  );
  if (!rivalry || el.hidden || el.dataset.result !== key) return;
  const text = rivalryViewerLine(rivalry);
  if (!text || el.querySelector('.game-result__rivalry')) return;
  const link = document.createElement('a');
  link.className = 'game-result__rivalry';
  link.href = localizedHref(rivalryHref(pair.handle, pair.other, 'postgame'));
  link.textContent = text;
  el.append(link);
  syncSheetResult(anchor);
}

/** Two-seat score, first seat first (white or red), the way both games write it. */
export function resultScore(winnerSeatIndex: number | null): string {
  if (winnerSeatIndex === null) return '½-½';
  return winnerSeatIndex === 0 ? '1-0' : '0-1';
}

/**
 * Fills (or clears) the result block at the end of the move list. `anchor` is
 * any element inside the game console. The first time a result appears the
 * move list scrolls to it, so a game that just ended shows how.
 */
export function renderGameResult(anchor: HTMLElement, result: GameResultLines | null): void {
  const el = anchor.closest('.game-console')?.querySelector<HTMLElement>('[data-game-result]');
  if (!el) return;
  if (!result) {
    if (!el.hidden) {
      el.hidden = true;
      el.replaceChildren();
      delete el.dataset.result;
    }
    return;
  }
  const pair = result.rivalry ?? null;
  const key = `${result.score ?? ''}|${result.summary}|${result.title ?? ''}|${result.detail ?? ''}|${pair ? `${pair.handle}/${pair.other}` : ''}`;
  if (!el.hidden && el.dataset.result === key) return;
  const wasHidden = el.hidden;
  el.dataset.result = key;
  const parts: HTMLElement[] = [];
  if (result.score) {
    const score = document.createElement('strong');
    score.className = 'game-result__score';
    score.textContent = result.score;
    parts.push(score);
  }
  const summary = document.createElement('span');
  summary.className = 'game-result__summary';
  summary.textContent = result.summary;
  if (result.title) summary.title = result.title;
  parts.push(summary);
  if (result.detail) {
    const detail = document.createElement('span');
    detail.className = 'game-result__detail';
    detail.textContent = result.detail;
    parts.push(detail);
  }
  el.replaceChildren(...parts);
  el.hidden = false;
  syncSheetResult(anchor);
  if (pair) void appendRivalryLine(anchor, el, key, pair);
  const scroller = el.parentElement;
  if (wasHidden && scroller && typeof window.requestAnimationFrame === 'function') {
    window.requestAnimationFrame(() => {
      scroller.scrollTop = scroller.scrollHeight;
    });
  }
}

export type PostGameActionsInput = {
  variant: string | undefined;
  mode: string;
  seated: boolean;
  /** The caller's rematch control (PvP offer widget or PvE new-game button), seated only. */
  rematch: HTMLElement | null;
  reviewHref: string | null;
  /** Celebratory bot-ladder unlock strip (signed-in PvE win on a new highest rung). */
  botLadderBanner?: HTMLElement | null;
  /** One-click next-rung challenge button (PvE win when a stronger rung exists). */
  nextBotChallenge?: HTMLElement | null;
  /** Subtle guest sign-in prompt (signed-out PvE win on a ladder bot). */
  guestSignInNote?: HTMLElement | null;
};

type MobilePostGameExtras = {
  botLadderBanner: HTMLElement | null;
  nextBotChallenge: HTMLElement | null;
  guestSignInNote: HTMLElement | null;
};

type PostGameSheet = {
  update(actions: HTMLElement, extras: MobilePostGameExtras): void;
  dispose(): void;
};
const sheets = new WeakMap<HTMLElement, PostGameSheet>();

/** Move the same controls into a phone dialog. Keep its dismissal across the
 * room's snapshots, rematch offers, and retry renders. Desktop keeps the
 * original direct-child action grid untouched (no bot-ladder extras, preserving
 * the 400px right-column height floor) except the ladder step test arm's
 * leading next-bot challenge (#1432); mobile half-sheet carries the optional
 * bot-ladder congratulations, next-bot challenge, and guest sign-in note. */
export function renderPostGameActions(host: HTMLElement, input: PostGameActionsInput): void {
  const actions = postGameActions({
    ...input,
    botLadderBanner: null,
    nextBotChallenge: null,
    guestSignInNote: null,
  });
  if (!input.seated || !actions.childElementCount) {
    clearPostGameSheet(host);
    host.replaceChildren(actions);
    return;
  }
  actions.classList.remove('postgame-actions--solo');
  let sheet = sheets.get(host);
  if (!sheet) {
    sheet = createPostGameSheet(host);
    sheets.set(host, sheet);
  }
  sheet.update(actions, {
    botLadderBanner: input.botLadderBanner ?? null,
    nextBotChallenge: input.nextBotChallenge ?? null,
    guestSignInNote: input.guestSignInNote ?? null,
  });
}

export function clearPostGameSheet(host: HTMLElement): void {
  sheets.get(host)?.dispose();
  sheets.delete(host);
  delete host.dataset.postgameSheet;
}

function syncSheetResult(anchor: HTMLElement): void {
  const console = anchor.closest('.game-console');
  const source = console?.querySelector<HTMLElement>('[data-game-result]');
  const target = console?.querySelector<HTMLElement>('.postgame-sheet__result');
  if (!source || !target) return;
  target.replaceChildren(...[...source.childNodes].map((node) => node.cloneNode(true)));
  target.hidden = source.hidden;
}

function createPostGameSheet(host: HTMLElement): PostGameSheet {
  const media = window.matchMedia(PHONE_ROOM_QUERY);
  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'postgame-sheet-toggle';
  trigger.textContent = t('engine.gameOver');
  trigger.setAttribute('aria-haspopup', 'dialog');
  trigger.setAttribute('aria-expanded', 'false');
  const dialog = document.createElement('dialog');
  dialog.className = 'postgame-sheet';
  dialog.setAttribute('aria-label', t('engine.gameOver'));
  const header = document.createElement('div');
  header.className = 'postgame-sheet__header';
  const handle = document.createElement('span');
  handle.className = 'postgame-sheet__handle';
  handle.setAttribute('aria-hidden', 'true');
  const closeButton = document.createElement('button');
  closeButton.type = 'button';
  closeButton.className = 'postgame-sheet__close';
  closeButton.textContent = t('live.roomInfoClose');
  header.append(handle, closeButton);
  const result = document.createElement('div');
  result.className = 'game-result postgame-sheet__result';
  dialog.append(header, result);
  host.replaceChildren(trigger, dialog);
  let actions: HTMLElement | null = null;
  let extras: MobilePostGameExtras = {
    botLadderBanner: null,
    nextBotChallenge: null,
    guestSignInNote: null,
  };
  let presented = false;
  let disposed = false;

  function detachExtras(): void {
    extras.botLadderBanner?.remove();
    extras.nextBotChallenge?.remove();
    extras.guestSignInNote?.remove();
    // The rematch is an outline only while the challenge sits above it.
    actions
      ?.querySelector('.postgame-actions__rematch--secondary')
      ?.classList.remove('postgame-actions__rematch--secondary');
  }

  function attachExtras(target: HTMLElement): void {
    if (extras.botLadderBanner) {
      target.prepend(extras.botLadderBanner);
    }
    if (extras.nextBotChallenge) {
      const rematch = target.querySelector(':scope > .postgame-actions__rematch');
      if (ladderStepFirst()) {
        placeLadderStepFirst(target, extras.nextBotChallenge, rematch, extras.botLadderBanner);
      } else if (rematch) rematch.after(extras.nextBotChallenge);
      else if (extras.botLadderBanner) extras.botLadderBanner.after(extras.nextBotChallenge);
      else target.prepend(extras.nextBotChallenge);
    }
    if (extras.guestSignInNote) {
      target.append(extras.guestSignInNote);
    }
  }

  function open(): void {
    if (disposed || !media.matches || !host.isConnected || dialog.open) return;
    // Safari before 15.4 has no <dialog> methods; legacy-polyfills.ts adds
    // them, and these guards keep a finished game from throwing without it.
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    presented = true;
    trigger.setAttribute('aria-expanded', 'true');
  }
  function close(): void {
    if (typeof dialog.close === 'function') dialog.close();
    else dialog.removeAttribute('open');
    trigger.setAttribute('aria-expanded', 'false');
  }
  function sync(): void {
    if (!actions) return;
    trigger.hidden = !media.matches;
    dialog.hidden = !media.matches;
    detachExtras();
    if (media.matches) {
      host.dataset.postgameSheet = '';
      attachExtras(actions);
      dialog.append(actions);
      if (!presented) {
        open();
        // The first room render can run just before its table is mounted.
        if (!host.isConnected) queueMicrotask(open);
      }
    } else {
      close();
      delete host.dataset.postgameSheet;
      host.append(actions);
    }
  }
  trigger.addEventListener('click', open);
  closeButton.addEventListener('click', close);
  dialog.addEventListener('close', () =>
    trigger.setAttribute('aria-expanded', String(dialog.open)),
  );
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    close();
  });
  dialog.addEventListener('click', (event) => {
    if (event.target !== dialog) return;
    const rect = dialog.getBoundingClientRect();
    if (
      event.clientX < rect.left ||
      event.clientX > rect.right ||
      event.clientY < rect.top ||
      event.clientY > rect.bottom
    )
      close();
  });
  let swipe: { id: number; x: number; y: number } | null = null;
  header.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || (event.target as HTMLElement).closest('button')) return;
    swipe = { id: event.pointerId, x: event.clientX, y: event.clientY };
    header.setPointerCapture(event.pointerId);
  });
  header.addEventListener('pointerup', (event) => {
    if (!swipe || swipe.id !== event.pointerId) return;
    const dy = event.clientY - swipe.y;
    if (dy > 60 && dy > Math.abs(event.clientX - swipe.x)) close();
    swipe = null;
  });
  header.addEventListener('pointercancel', () => {
    swipe = null;
  });
  media.addEventListener('change', sync);
  return {
    update(next, nextExtras) {
      detachExtras();
      actions?.remove();
      actions = next;
      extras = nextExtras;
      syncSheetResult(host);
      sync();
    },
    dispose() {
      disposed = true;
      detachExtras();
      close();
      media.removeEventListener('change', sync);
    },
  };
}

export function postGameActions(input: PostGameActionsInput): HTMLDivElement {
  const box = document.createElement('div');
  box.className = 'postgame-actions';
  const report = (action: string) => () =>
    track('postgame_action', { action, variant: input.variant ?? null, mode: input.mode });

  if (input.seated && input.botLadderBanner) {
    box.append(input.botLadderBanner);
  }

  const nextBot = input.seated ? (input.nextBotChallenge ?? null) : null;
  const stepFirst = nextBot !== null && ladderStepFirst();

  if (input.seated && input.rematch) {
    input.rematch.classList.add('postgame-actions__rematch');
    input.rematch.addEventListener('click', report('rematch'));
    box.append(input.rematch);
  }

  // nextBot is set only for a seated player.
  if (nextBot && stepFirst) {
    placeLadderStepFirst(box, nextBot, input.rematch, input.botLadderBanner ?? null);
  } else if (nextBot) {
    box.append(nextBot);
  }

  // Review game rides second, right under the rematch, as an accent outline:
  // the one other action most finished games lead to (#1235). With no rematch
  // it is the first row.
  if (input.reviewHref) {
    const review = actionLink(t('live.reviewGame'), input.reviewHref, report('review'));
    review.classList.add('postgame-actions__review');
    box.append(review);
  }

  const opponentHref = input.seated ? newOpponentHref(input.variant, input.mode) : null;
  if (opponentHref) {
    const label = input.mode === 'pve' ? t('live.newGame') : t('live.newOpponent');
    box.append(actionLink(label, opponentHref, report('new_opponent')));
  }

  if (input.seated && (input.mode === 'pve' || input.mode === 'pvp')) {
    const invite = postGameInviteButton(input.variant);
    if (invite) {
      invite.classList.add('postgame-actions__invite');
      invite.addEventListener('click', report('challenge_friend'));
      box.append(invite);
    }
  }

  if (input.seated && input.guestSignInNote) {
    box.append(input.guestSignInNote);
  }
  // One action and nothing else (a spectator's or signed-out viewer's Review
  // game): the phone room puts it in the bottom bar beside the move arrows,
  // where Resign/Abort sat during play, and the board takes the band it would
  // have needed (live-review.css, #618).
  // A lone rematch offer block (note plus buttons) keeps the band.
  const only = box.childElementCount === 1 ? box.firstElementChild : null;
  if (only?.matches('a, button')) box.classList.add('postgame-actions--solo');
  return box;
}

/** #1432: whether this browser's post-game panel leads with the next-bot
 *  challenge. Asked only when a next-bot button exists, so the arm is drawn by
 *  the first panel that could differ (or earlier, when analytics loads). */
function ladderStepFirst(): boolean {
  return ladderStepArm() === 'test';
}

/** The test arm's order: the next-bot challenge first and filled, the rematch
 *  right under it as an outline. With no rematch the challenge leads, after
 *  the unlock banner when there is one. */
function placeLadderStepFirst(
  box: HTMLElement,
  next: HTMLElement,
  rematch: Element | null,
  banner: Element | null,
): void {
  next.classList.add('postgame-actions__next-bot--primary');
  if (rematch && rematch.parentElement === box) {
    rematch.classList.add('postgame-actions__rematch--secondary');
    rematch.before(next);
  } else if (banner && banner.parentElement === box) {
    banner.after(next);
  } else {
    box.prepend(next);
  }
}

/**
 * The one action after a bot game aborted before its first move: New game, the
 * same link the finished-game panel offers. Nothing to rematch or review, and
 * no instant new room (a fresh room would start before anyone chose to play).
 * Null when the variant's setup has no deep link or the game was not a bot game.
 */
export function abortedGameActions(
  variant: string | undefined,
  mode: string,
): HTMLDivElement | null {
  if (mode !== 'pve') return null;
  const href = newOpponentHref(variant, mode);
  if (!href) return null;
  const box = document.createElement('div');
  box.className = 'postgame-actions postgame-actions--solo';
  box.append(
    actionLink(t('live.newGame'), href, () =>
      track('postgame_action', {
        action: 'new_opponent',
        variant: variant ?? null,
        mode,
        aborted: true,
      }),
    ),
  );
  return box;
}

function newOpponentHref(variant: string | undefined, mode: string): string | null {
  if (mode !== 'pve' && mode !== 'pvp') return null;
  if (!variant || !landingPlayDeepLinkAccepts(variant, mode)) return null;
  const play = mode === 'pve' ? 'computer' : 'lobby';
  return localizedHref(`/?play=${play}&variant=${encodeURIComponent(variant)}`);
}

function actionLink(label: string, href: string, onClick: () => void): HTMLAnchorElement {
  const link = document.createElement('a');
  link.className = 'postgame-actions__link';
  link.href = href;
  link.textContent = label;
  link.addEventListener('click', onClick);
  return link;
}
