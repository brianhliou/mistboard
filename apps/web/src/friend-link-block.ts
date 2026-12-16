import './friend-link-block.css';
import { track } from './analytics.js';
import { t } from './i18n/catalog.js';
import { pageNotificationsSupported } from './live-tab-alerts.js';
import { tagShareUrl } from './share-link-tags.js';

// The creator's waiting state in a live friend room (#1436), on phone and
// desktop, in the tenant rooms and the Fog Chess shell: one instruction line,
// the link itself as text (selectable, so a browser with no clipboard still
// gets it), Copy link, and Share only where the browser has a share sheet
// (as on the challenge card, challenge-accept.ts). Under them, "Notify me when
// they join" while the browser has not been asked yet: pressing it is the only
// thing that asks for notification permission (live-tab-alerts.ts sends them).

export function friendInviteLink(href: string = window.location.href): string {
  return tagShareUrl(href, 'invite');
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

  if (options.instruction !== false) block.append(instruction);
  block.append(link, buttons);
  const notify = buildFriendNotifyButton();
  if (notify) block.append(notify);
  return block;
}
