import './friend-link-block.css';
import { track } from './analytics.js';
import { t } from './i18n/catalog.js';
import { pageNotificationsSupported } from './live-tab-alerts.js';
import { tagShareUrl } from './share-link-tags.js';

// The creator's waiting state in a live friend room (#1436), on phone and
// desktop, in the tenant rooms and the Fog Chess shell: one instruction line,
// the link itself as text (selectable, so a browser with no clipboard still
// gets it), Copy link, and Share only where the browser has a share sheet
// (as on the challenge card, challenge-accept.ts), and the link as a QR code
// for a friend in the same room (#1462). Under them, "Notify me when
// they join" while the browser has not been asked yet: pressing it is the only
// thing that asks for notification permission (live-tab-alerts.ts sends them).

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

// Where the QR shows in the block itself: a screen wide enough for the rail
// and tall enough that the rail still fits beside the board with the code in
// it (measured: 1440x900 fits with 18px to spare, 1280x800 runs 74px over,
// so 1280x800 and 1366x768 laptops get the button). Anywhere
// else (every phone) a QR code button opens it over the page, so the block
// never pushes the board. friend-link-block.css uses the same query.
export const FRIEND_QR_INLINE_QUERY = '(min-width: 601px) and (min-height: 880px)';

// The encoder (about 6 KB) loads with the first block, not with the room.
let qrModule: Promise<typeof import('./qr-code.js')> | null = null;
const loadQr = () => {
  qrModule ??= import('./qr-code.js');
  return qrModule;
};

function qrInline(win: Window = window): boolean {
  return typeof win.matchMedia === 'function' && win.matchMedia(FRIEND_QR_INLINE_QUERY).matches;
}

function buildQrFigure(qrUrl: string, className: string): HTMLElement {
  const figure = document.createElement('figure');
  figure.className = className;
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

/** The QR over the page, from the QR code button. Escape, Close or a tap
 *  outside the card closes it and gives focus back to the button. */
export function openFriendQrOverlay(qrUrl: string, opener?: HTMLElement): HTMLElement {
  document.querySelector('.friend-qr-overlay')?.remove();
  const overlay = document.createElement('div');
  overlay.className = 'friend-qr-overlay';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', t('live.friendQrShow'));
  const card = document.createElement('div');
  card.className = 'friend-qr-card';
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'friend-qr-close';
  close.textContent = t('live.friendQrClose');
  card.append(buildQrFigure(qrUrl, 'friend-qr-figure'), close);
  overlay.append(card);

  const onKey = (event: KeyboardEvent) => {
    if (event.key === 'Escape') dismiss();
  };
  const dismiss = () => {
    document.removeEventListener('keydown', onKey);
    overlay.remove();
    opener?.focus();
  };
  close.addEventListener('click', dismiss);
  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) dismiss();
  });
  document.addEventListener('keydown', onKey);
  document.body.append(overlay);
  close.focus();
  track('friend_invite_qr_shown', { surface: 'overlay' });
  return overlay;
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
 * The waiting block. `instruction: false` leaves the instruction line to a
 * notice that already shows it (the tenant room's status notice).
 */
export function buildFriendLinkBlock(
  url: string = friendInviteLink(),
  options: { instruction?: boolean } = {},
): HTMLElement {
  const block = document.createElement('div');
  block.className = 'friend-link-block';
  block.setAttribute('data-friend-link', '');

  const instruction = document.createElement('p');
  instruction.className = 'friend-link-instruction';
  instruction.textContent = t('live.friendLinkInstruction');

  const link = document.createElement('input');
  link.type = 'text';
  link.readOnly = true;
  link.className = 'friend-link-url';
  link.value = url;
  link.setAttribute('aria-label', t('live.copyLink'));
  link.addEventListener('focus', () => link.select());

  const buttons = document.createElement('div');
  // Not a .room-actions-row: the phone room reads a row of buttons there as
  // its one-button waiting band (title, button beside it, body hidden), which
  // left the link 165px wide and hid the instruction.
  buttons.className = 'friend-link-buttons';
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.className = 'primary';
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

  // The QR code (#1462): in the block on a large screen, behind this button
  // everywhere else (CSS shows one or the other by FRIEND_QR_INLINE_QUERY).
  const qrUrl = friendInviteQrLink(url);
  const qrButton = document.createElement('button');
  qrButton.type = 'button';
  qrButton.className = 'friend-link-qr-toggle';
  qrButton.textContent = t('live.friendQrButton');
  qrButton.setAttribute('aria-label', t('live.friendQrShow'));
  qrButton.setAttribute('aria-haspopup', 'dialog');
  qrButton.addEventListener('click', () => {
    openFriendQrOverlay(qrUrl, qrButton);
  });
  buttons.append(qrButton);
  const inlineQr = buildQrFigure(qrUrl, 'friend-link-qr');

  // Reported once per block when the inline code is on screen; the overlay
  // reports each opening itself.
  let inlineReported = false;
  const reportInline = () => {
    if (inlineReported || !qrInline()) return;
    inlineReported = true;
    void loadQr().then(() => track('friend_invite_qr_shown', { surface: 'inline' }));
  };
  reportInline();
  if (!inlineReported && typeof window.matchMedia === 'function') {
    const query = window.matchMedia(FRIEND_QR_INLINE_QUERY);
    const onChange = () => {
      reportInline();
      if (inlineReported) query.removeEventListener?.('change', onChange);
    };
    query.addEventListener?.('change', onChange);
  }

  if (options.instruction !== false) block.append(instruction);
  block.append(link, buttons, inlineQr);
  const notify = buildFriendNotifyButton();
  if (notify) block.append(notify);
  return block;
}
