import './friend-link-block.css';
import { track } from './analytics.js';
import { t } from './i18n/catalog.js';
import { pageNotificationsSupported } from './live-tab-alerts.js';
import { tagShareUrl } from './share-link-tags.js';

// The creator's waiting state in a live friend room (#1436, #1462), in the
// tenant rooms and the Fog Chess shell: one card over the board with a short
// heading, the instruction, the link itself as text (selectable, so a browser
// with no clipboard still gets it), Copy link, Share only where the browser
// has a share sheet (as on the challenge card, challenge-accept.ts), and the
// link as a QR code for a friend in the same room. Under them, "Notify me when
// they join" while the browser has not been asked yet: pressing it is the only
// thing that asks for notification permission (live-tab-alerts.ts sends them).
//
// Decided 2026-12-21: the invite sits over the board, not in the side column,
// so the column keeps one height from the room's first frame to its last. The
// card opens by itself once per room, can be closed (Close, Escape, a click
// outside it), and "Show invite" in the room's waiting notice brings it back.
// Nothing but the open card sits over the board: the reopen control lives in
// the notice (where the card's instruction would otherwise be repeated), and
// stays there the whole time the seat is open, so closing the card moves
// nothing.
//
// Decided 2026-12-21: the QR code is for a friend's phone held up to another
// phone. On a touch device the card shows it at once; with a mouse the card
// opens without it and "Show QR code" generates and shows it on demand. Each
// showing of the card starts with the code hidden again on a mouse.

export function friendInviteLink(href: string = window.location.href): string {
  return tagShareUrl(href, 'invite');
}

// The QR code (#1462) carries the same room link with its own campaign tags,
// so a join from a scanned code counts apart from a sent link.
export const FRIEND_QR_UTM = {
  utm_source: 'qr',
  utm_medium: 'qr',
  utm_campaign: 'friend-invite',
} as const;

export function friendInviteQrLink(href: string): string {
  let parsed: URL;
  try {
    parsed = new URL(href, window.location.origin);
  } catch {
    return href;
  }
  for (const key of [...parsed.searchParams.keys()]) {
    if (key.startsWith('utm_')) parsed.searchParams.delete(key);
  }
  for (const [key, value] of Object.entries(FRIEND_QR_UTM)) parsed.searchParams.set(key, value);
  return parsed.href;
}

// The encoder (about 6 KB) loads with the first code shown, not with the room.
let qrModule: Promise<typeof import('./qr-code.js')> | null = null;
const loadQr = () => {
  qrModule ??= import('./qr-code.js');
  return qrModule;
};

function buildQrFigure(qrUrl: string): HTMLElement {
  const figure = document.createElement('figure');
  figure.className = 'friend-invite-qr';
  figure.setAttribute('data-friend-qr', '');
  const frame = document.createElement('div');
  frame.className = 'friend-qr-frame';
  const caption = document.createElement('figcaption');
  caption.className = 'friend-qr-caption';
  caption.textContent = t('live.friendQrCaption');
  figure.append(frame, caption);
  void loadQr().then(({ encodeQr, qrSvg }) => {
    frame.append(qrSvg(encodeQr(qrUrl, 'M'), t('live.friendQrLabel')));
  });
  return figure;
}

/**
 * A mouse (a pointer that hovers and is fine): the QR code waits for "Show QR
 * code". A browser with no media queries keeps the code in view, as on touch.
 */
export function friendQrOnDemand(win: Window = window): boolean {
  if (typeof win.matchMedia !== 'function') return false;
  return win.matchMedia('(hover: hover) and (pointer: fine)').matches;
}

/** How the code came into view: with the card (touch) or on the button (mouse). */
export type FriendInviteQrTrigger = 'auto' | 'button';

function trackQrShown(trigger: FriendInviteQrTrigger): void {
  track('friend_invite_qr_shown', { surface: 'card', trigger });
}

function copyText(url: string, done: (copied: boolean) => void): Promise<void> {
  if (!navigator.clipboard?.writeText) {
    done(false);
    return Promise.resolve();
  }
  return navigator.clipboard.writeText(url).then(
    () => done(true),
    () => done(false),
  );
}

/**
 * The notification-permission button, or null when there is nothing to ask:
 * no page notifications here, or permission already granted (notifications
 * just come) or denied (asking again does nothing).
 */
export function buildFriendNotifyButton(win: Window = window): HTMLButtonElement | null {
  if (!pageNotificationsSupported(win)) return null;
  const api = (win as Window & { Notification: typeof Notification }).Notification;
  if (api.permission !== 'default') return null;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'friend-link-notify';
  button.setAttribute('data-friend-link-notify', '');
  button.textContent = t('live.friendNotifyButton');
  button.addEventListener('click', () => {
    button.disabled = true;
    // One event per press with the browser's answer, so the button's use can
    // be read against friend rooms opened (granted, denied, or default when
    // the prompt was dismissed). Older Safari answers twice: count it once.
    let reported = false;
    const done = () => {
      if (!reported) {
        reported = true;
        track('friend_notify_asked', { result: api.permission });
      }
      // Granted, denied or dismissed: the question has been asked.
      if (api.permission !== 'default') button.hidden = true;
      else button.disabled = false;
    };
    try {
      // Older Safari takes a callback and returns undefined.
      const asked = api.requestPermission(done) as Promise<NotificationPermission> | undefined;
      void asked?.then(done, done);
    } catch {
      done();
    }
  });
  return button;
}

/**
 * The link, Copy link and Share: the part of the card a test can build alone.
 */
export function buildFriendLinkBlock(url: string = friendInviteLink()): HTMLElement {
  const block = document.createElement('div');
  block.className = 'friend-link-block';
  block.setAttribute('data-friend-link', '');

  const link = document.createElement('input');
  link.type = 'text';
  link.readOnly = true;
  link.className = 'friend-link-url';
  link.value = url;
  link.setAttribute('aria-label', t('live.copyLink'));
  link.addEventListener('focus', () => link.select());

  const buttons = document.createElement('div');
  buttons.className = 'friend-link-buttons';
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.className = 'primary';
  copy.setAttribute('data-friend-link-copy', '');
  copy.textContent = t('live.copyLink');
  const doCopy = () =>
    copyText(url, (copied) => {
      if (!copied) {
        // No clipboard: select the link so the player can copy it by hand.
        link.focus();
        link.select();
        return;
      }
      copy.textContent = t('live.linkCopied');
      setTimeout(() => {
        copy.textContent = t('live.copyLink');
      }, 2000);
    });
  copy.addEventListener('click', () => void doCopy());
  buttons.append(copy);

  if (typeof navigator.share === 'function') {
    const share = document.createElement('button');
    share.type = 'button';
    share.textContent = t('live.shareLink');
    share.addEventListener('click', () => {
      void navigator.share({ url }).catch((error: unknown) => {
        if (error instanceof DOMException && error.name === 'AbortError') return;
        return doCopy();
      });
    });
    buttons.append(share);
  }

  block.append(link, buttons);
  return block;
}

const DISMISSED_KEY_PREFIX = 'mistboard:friend-invite-dismissed:';

function dismissedHere(room: string): boolean {
  try {
    return window.sessionStorage.getItem(DISMISSED_KEY_PREFIX + room) === '1';
  } catch {
    return false;
  }
}

function rememberDismissed(room: string): void {
  try {
    window.sessionStorage.setItem(DISMISSED_KEY_PREFIX + room, '1');
  } catch {
    // Private mode without storage: the card pops again on a reload, no more.
  }
}

export type FriendInviteCardState = {
  /** The creator of a live friend room is waiting for the friend. */
  open: boolean;
  room: string;
  /** The board's stage, positioned, which the card and its button sit over. */
  host: HTMLElement | null;
  url?: string;
};

export type FriendInviteCard = {
  sync(state: FriendInviteCardState): void;
  /** For tests and the shells: whether the card itself is on screen. */
  shown(): boolean;
  /**
   * "Show invite", for the shell's waiting notice while the invite is open:
   * one element per shell, kept across renders, wrapped in a span so it takes
   * the notice body's place (and its phone band).
   */
  reopenControl(): HTMLElement;
  /**
   * Call before the notice is rebuilt: the returned function puts focus back
   * on "Show invite" if it had it, once the rebuilt notice holds it again.
   */
  keepReopenFocus(): () => void;
};

let cardIds = 0;

/**
 * One per room shell. `sync` runs on every render: it builds the card the
 * first time the invite opens, moves it if the board's stage was rebuilt, and
 * removes it the moment the invite closes, which is the friend sitting down.
 */
type QrOnDemand = {
  toggle: HTMLButtonElement;
  /** Holds the code once generated; hidden until "Show QR code". */
  region: HTMLElement;
  url: string;
};

export function createFriendInviteCard(win: Window = window): FriendInviteCard {
  let current: {
    room: string;
    layer: HTMLElement;
    card: HTMLElement;
    copy: HTMLButtonElement | null;
    /** Null on touch, where the code is in the card from the start. */
    qr: QrOnDemand | null;
  } | null = null;
  // Built on first use and kept: the shells re-append it on every notice.
  let reopenRow: HTMLElement | null = null;
  let reopen: HTMLButtonElement | null = null;
  // Rooms whose card already opened by itself: a friend whose tab drops
  // before the first move brings back "Show invite", not the card.
  const autoOpened = new Set<string>();

  const onKey = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && current && !current.layer.hidden) {
      event.preventDefault();
      dismiss(true);
    }
  };
  // A click anywhere outside the card closes it, the board and the side
  // column included; the column's own controls (abort, leave) still act.
  const onPointer = (event: Event) => {
    if (!current || current.layer.hidden) return;
    const target = event.target as Node | null;
    if (target && (current.card.contains(target) || reopen?.contains(target))) return;
    dismiss(false);
  };

  function listen(on: boolean): void {
    if (on) {
      document.addEventListener('keydown', onKey);
      document.addEventListener('pointerdown', onPointer, true);
    } else {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointer, true);
    }
  }

  function show(focus: boolean): void {
    if (!current) return;
    const wasShown = !current.layer.hidden;
    current.layer.hidden = false;
    reopen?.setAttribute('aria-expanded', 'true');
    listen(true);
    if (focus) current.copy?.focus({ preventScroll: true });
    // On touch the code comes with each showing of the card; with a mouse it
    // counts only when "Show QR code" puts it in view.
    if (!wasShown && !current.qr) trackQrShown('auto');
  }

  function setQrVisible(qr: QrOnDemand, visible: boolean): void {
    qr.region.hidden = !visible;
    qr.toggle.setAttribute('aria-expanded', String(visible));
    qr.toggle.textContent = t(visible ? 'live.friendQrHide' : 'live.friendQrShow');
  }

  function toggleQr(qr: QrOnDemand): void {
    if (!qr.region.hidden) {
      setQrVisible(qr, false);
      return;
    }
    // Generated on the first press, never before it.
    if (!qr.region.firstChild) qr.region.append(buildQrFigure(qr.url));
    setQrVisible(qr, true);
    trackQrShown('button');
  }

  function dismiss(returnFocus: boolean): void {
    if (!current) return;
    current.layer.hidden = true;
    // The next showing starts with the code hidden again.
    if (current.qr) setQrVisible(current.qr, false);
    reopen?.setAttribute('aria-expanded', 'false');
    listen(false);
    rememberDismissed(current.room);
    if (returnFocus && reopen?.isConnected) reopen.focus({ preventScroll: true });
  }

  function teardown(): void {
    if (!current) return;
    listen(false);
    current.layer.remove();
    reopen?.setAttribute('aria-expanded', 'false');
    current = null;
  }

  function reopenButton(): HTMLButtonElement {
    if (reopen) return reopen;
    reopenRow = document.createElement('span');
    reopenRow.className = 'friend-invite-reopen-row';
    reopen = document.createElement('button');
    reopen.type = 'button';
    reopen.className = 'friend-invite-reopen';
    reopen.setAttribute('data-friend-invite-reopen', '');
    reopen.setAttribute('aria-haspopup', 'dialog');
    reopen.setAttribute('aria-expanded', String(current !== null && !current.layer.hidden));
    reopen.setAttribute('aria-label', t('live.friendInviteReopenLabel'));
    reopen.textContent = t('live.friendInviteReopen');
    reopen.addEventListener('click', () => show(true));
    reopenRow.append(reopen);
    return reopen;
  }

  function build(room: string, url: string): NonNullable<typeof current> {
    const titleId = `friend-invite-title-${++cardIds}`;
    const layer = document.createElement('div');
    layer.className = 'friend-invite-layer';
    layer.hidden = true;

    const card = document.createElement('section');
    card.className = 'friend-invite-card';
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-labelledby', titleId);
    card.setAttribute('data-friend-invite-card', '');

    const head = document.createElement('div');
    head.className = 'friend-invite-head';
    const title = document.createElement('h2');
    title.className = 'friend-invite-title';
    title.id = titleId;
    title.textContent = t('live.friendInviteTitle');
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'friend-invite-close';
    close.setAttribute('aria-label', t('live.friendQrClose'));
    close.textContent = '\u00d7';
    close.addEventListener('click', () => dismiss(true));
    head.append(title, close);

    const instruction = document.createElement('p');
    instruction.className = 'friend-link-instruction';
    instruction.textContent = t('live.friendLinkInstruction');

    const block = buildFriendLinkBlock(url);
    card.append(head, instruction, block);
    const qrUrl = friendInviteQrLink(url);
    let qr: QrOnDemand | null = null;
    if (friendQrOnDemand(win)) {
      const region = document.createElement('div');
      region.className = 'friend-invite-qr-region';
      region.id = `friend-invite-qr-${cardIds}`;
      region.hidden = true;
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'friend-invite-qr-toggle';
      toggle.setAttribute('data-friend-qr-toggle', '');
      toggle.setAttribute('aria-controls', region.id);
      qr = { toggle, region, url: qrUrl };
      const onDemand = qr;
      toggle.addEventListener('click', () => toggleQr(onDemand));
      setQrVisible(qr, false);
      card.setAttribute('data-qr-on-demand', '');
      card.append(toggle, region);
    } else {
      card.append(buildQrFigure(qrUrl));
    }
    const notify = buildFriendNotifyButton();
    if (notify) card.append(notify);
    layer.append(card);

    return {
      room,
      layer,
      card,
      copy: block.querySelector<HTMLButtonElement>('[data-friend-link-copy]'),
      qr,
    };
  }

  return {
    sync({ open, room, host, url }) {
      if (!open || !host) {
        teardown();
        return;
      }
      if (current && current.room !== room) teardown();
      if (!current) {
        current = build(room, url ?? friendInviteLink());
        host.append(current.layer);
        if (!autoOpened.has(room) && !dismissedHere(room)) {
          autoOpened.add(room);
          show(true);
        }
        return;
      }
      // The stage was rebuilt under us (a shell re-render): follow it.
      if (current.layer.parentElement !== host) host.append(current.layer);
    },
    shown() {
      return current !== null && !current.layer.hidden;
    },
    reopenControl() {
      reopenButton();
      return reopenRow as HTMLElement;
    },
    keepReopenFocus() {
      const button = reopen;
      if (!button || button.ownerDocument.activeElement !== button) return () => {};
      return () => {
        if (button.isConnected && button.ownerDocument.activeElement !== button) {
          button.focus({ preventScroll: true });
        }
      };
    },
  };
}
